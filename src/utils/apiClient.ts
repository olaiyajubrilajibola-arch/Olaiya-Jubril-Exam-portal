export type ApiTokenGetter = (forceRefresh?: boolean) => Promise<string | null>;

function decodeBase64UrlPayload(segment: string): string {
  const base64 = segment.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
  const binary = atob(padded);
  if (typeof TextDecoder !== 'undefined') {
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder('utf-8').decode(bytes);
  }
  return binary;
}

export function isSessionTokenExpiringSoon(
  token: string | null | undefined,
  leewayMs = 120_000
): boolean {
  if (!token || typeof token !== 'string') return true;
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[1]) return true;
  try {
    const decoded = JSON.parse(decodeBase64UrlPayload(parts[1])) as { exp?: unknown };
    if (typeof decoded.exp !== 'number') return true;
    return decoded.exp - Date.now() <= leewayMs;
  } catch {
    return true;
  }
}

export function isTransientUpstreamResponse(res: Response): boolean {
  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  if (res.status === 502 || res.status === 503 || res.status === 504 || res.status === 429) {
    return true;
  }
  // Proxy cold-starts, container wake-ups, or static fallbacks emit non-JSON 404 before Express is ready
  if (res.status === 404 && !contentType.includes('application/json')) {
    return true;
  }
  return false;
}

function isRetryableNetworkError(err: unknown): boolean {
  if (err instanceof DOMException && err.name === 'AbortError') {
    return false;
  }
  if (err instanceof TypeError) {
    return true;
  }
  const msg = err instanceof Error ? err.message.toLowerCase() : '';
  return (
    msg.includes('failed to fetch') ||
    msg.includes('networkerror') ||
    msg.includes('load failed') ||
    msg.includes('network request failed') ||
    msg.includes('err_connection')
  );
}

export type BackendHealthState = 'ready' | 'no_backend' | 'unreachable';

export async function waitForApiBackend(maxWaitMs = 12_000): Promise<BackendHealthState> {
  const deadline = Date.now() + maxWaitMs;
  const delays = [350, 700, 1100, 1500, 2000, 2500];
  let nonJson404Count = 0;
  let attempt = 0;

  while (Date.now() < deadline) {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 5_000);
    try {
      const res = await fetch('/api/health', {
        method: 'GET',
        cache: 'no-store',
        signal: controller.signal,
      });
      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      if (res.ok && contentType.includes('application/json')) {
        const body = (await res.json().catch(() => null)) as { status?: string } | null;
        if (body?.status === 'ok') {
          return 'ready';
        }
      }
      if (res.status === 404 && !contentType.includes('application/json')) {
        nonJson404Count++;
        if (nonJson404Count >= 3 && attempt >= 2) {
          return 'no_backend';
        }
      } else {
        nonJson404Count = 0;
      }
    } catch {
      nonJson404Count = 0;
    } finally {
      window.clearTimeout(timer);
    }

    const waitMs = delays[Math.min(attempt, delays.length - 1)];
    attempt++;
    if (Date.now() + waitMs >= deadline) break;
    await new Promise((r) => setTimeout(r, waitMs));
  }

  return nonJson404Count >= 2 ? 'no_backend' : 'unreachable';
}

export async function fetchNameSessionTokenResult(identity: {
  uid: string;
  displayName: string;
  role: 'student' | 'teacher';
}): Promise<{ token: string | null; error?: string; backendState?: BackendHealthState }> {
  let lastError = 'Unable to reach the session verification server.';
  let lastBackendState: BackendHealthState | undefined;

  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), 15_000);
      try {
        const res = await fetch('/api/auth/name-session', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            uid: identity.uid,
            displayName: identity.displayName,
            role: identity.role,
          }),
          signal: controller.signal,
        });
        const transient = isTransientUpstreamResponse(res);
        const retryable = transient || res.status >= 500;
        const data = await readApiJson<{ token?: string }>(res);
        if (!res.ok) {
          lastError = data.error || `Session endpoint returned status ${res.status}.`;
          if (attempt < 4 && retryable) {
            if (transient) {
              const health = await waitForApiBackend(8_000);
              lastBackendState = health;
              if (health === 'no_backend') {
                return {
                  token: null,
                  backendState: 'no_backend',
                  error:
                    'Backend API server is not running on this URL (HTTP 404). Refresh or use the live server preview for AI features.',
                };
              }
            } else {
              await new Promise((r) => setTimeout(r, 400 * attempt));
            }
            continue;
          }
          return { token: null, error: lastError, backendState: lastBackendState };
        }
        if (typeof data.token === 'string' && data.token.length > 0) {
          return { token: data.token, backendState: 'ready' };
        }
        lastError = data.error || 'Server did not return a session token.';
        if (attempt < 4) {
          await new Promise((r) => setTimeout(r, 400 * attempt));
          continue;
        }
        return { token: null, error: lastError };
      } finally {
        window.clearTimeout(timer);
      }
    } catch (err) {
      lastError =
        err instanceof DOMException && err.name === 'AbortError'
          ? 'Session verification request timed out.'
          : err instanceof Error
            ? err.message
            : 'Network error while verifying session.';
      if (attempt < 4) {
        await waitForApiBackend(6_000).catch(() => undefined);
        continue;
      }
      return { token: null, error: lastError };
    }
  }
  return { token: null, error: lastError, backendState: lastBackendState };
}

export async function fetchNameSessionToken(identity: {
  uid: string;
  displayName: string;
  role: 'student' | 'teacher';
}): Promise<string | null> {
  const result = await fetchNameSessionTokenResult(identity);
  return result.token;
}

export async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs = 125_000
): Promise<Response> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error('The request timed out while waiting for the server. Please try again.');
    }
    throw err;
  } finally {
    window.clearTimeout(timer);
  }
}

export async function apiFetchWithAuth(
  url: string,
  init: RequestInit,
  getApiToken: ApiTokenGetter,
  timeoutMs = 125_000
): Promise<Response> {
  let activeToken = await getApiToken(false);
  if (!activeToken) {
    throw new Error('Your portal session is not active. Please sign in again to continue.');
  }

  const doRequest = (authToken: string) => {
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${authToken}`);
    return fetchWithTimeout(url, { ...init, headers }, timeoutMs);
  };

  let res: Response | null = null;
  let lastErr: unknown = null;

  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      res = await doRequest(activeToken);
      if (res.status === 401) {
        const refreshed = await getApiToken(true);
        if (refreshed) {
          activeToken = refreshed;
          res = await doRequest(refreshed);
        }
        return res;
      }

      if (!isTransientUpstreamResponse(res) || attempt === 4) {
        return res;
      }

      const health = await waitForApiBackend(10_000);
      if (health === 'no_backend') {
        return res;
      }
    } catch (err) {
      lastErr = err;
      if (!isRetryableNetworkError(err) || attempt === 4) {
        throw err;
      }
      await waitForApiBackend(8_000).catch(() => undefined);
    }
  }

  if (res) return res;
  throw lastErr instanceof Error ? lastErr : new Error('Request failed while contacting server.');
}

export async function readApiJson<T>(res: Response): Promise<T & { error?: string }> {
  const rawText = await res.text();
  if (!rawText) {
    if (!res.ok) {
      return {
        error:
          res.status === 404
            ? 'Upload service endpoint returned HTTP 404. Wait a moment or refresh the page, then click Retry Conversion.'
            : `Server returned status ${res.status}. Please try again.`,
      } as T & { error?: string };
    }
    return {} as T & { error?: string };
  }
  try {
    return JSON.parse(rawText) as T & { error?: string };
  } catch {
    return {
      error: res.ok
        ? 'Unexpected response format from server.'
        : res.status === 404
          ? 'Upload service returned HTTP 404 (the server may be restarting or this preview URL is static-only). Refresh the page or click Retry Conversion; for Word/TXT/CSV/JSON or pasted questions, paste directly below.'
          : `Server returned status ${res.status}. Please try again.`,
    } as T & { error?: string };
  }
}
