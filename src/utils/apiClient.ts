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

function isTransientUpstreamResponse(res: Response): boolean {
  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  if (res.status === 502 || res.status === 503 || res.status === 504 || res.status === 429) {
    return true;
  }
  // Proxy cold-starts or dev server restarts occasionally emit an HTML 404 before routing to Express
  if (res.status === 404 && !contentType.includes('application/json')) {
    return true;
  }
  return false;
}

export async function fetchNameSessionTokenResult(identity: {
  uid: string;
  displayName: string;
  role: 'student' | 'teacher';
}): Promise<{ token: string | null; error?: string }> {
  let lastError = 'Unable to reach the session verification server.';

  for (let attempt = 1; attempt <= 3; attempt++) {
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
        const retryable = isTransientUpstreamResponse(res) || res.status >= 500;
        const data = await readApiJson<{ token?: string }>(res);
        if (!res.ok) {
          lastError = data.error || `Session endpoint returned status ${res.status}.`;
          if (attempt < 3 && retryable) {
            await new Promise((r) => setTimeout(r, attempt === 1 ? 400 : 1000));
            continue;
          }
          return { token: null, error: lastError };
        }
        if (typeof data.token === 'string' && data.token.length > 0) {
          return { token: data.token };
        }
        lastError = data.error || 'Server did not return a session token.';
        if (attempt < 3) {
          await new Promise((r) => setTimeout(r, attempt === 1 ? 400 : 1000));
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
      if (attempt < 3) {
        await new Promise((r) => setTimeout(r, attempt === 1 ? 400 : 1000));
        continue;
      }
      return { token: null, error: lastError };
    }
  }
  return { token: null, error: lastError };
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

  let res = await doRequest(activeToken);
  if (res.status === 401) {
    const refreshed = await getApiToken(true);
    if (refreshed) {
      activeToken = refreshed;
      res = await doRequest(refreshed);
    }
  }

  for (let retry = 1; retry <= 2 && isTransientUpstreamResponse(res); retry++) {
    await new Promise((r) => setTimeout(r, retry === 1 ? 500 : 1200));
    try {
      await fetch('/api/health', { method: 'GET' }).catch(() => undefined);
    } catch {
      // Ignore preflight health ping failure
    }
    res = await doRequest(activeToken);
    if (res.status === 401) {
      const refreshed = await getApiToken(true);
      if (refreshed) {
        activeToken = refreshed;
        res = await doRequest(refreshed);
      }
      break;
    }
  }

  return res;
}

export async function readApiJson<T>(res: Response): Promise<T & { error?: string }> {
  const rawText = await res.text();
  if (!rawText) {
    if (!res.ok) {
      return {
        error:
          res.status === 404
            ? 'Upload service is temporarily unreachable (HTTP 404). Wait a moment or refresh the page, then click Retry Conversion.'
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
          ? 'Upload service returned HTTP 404 (server warming up or restarting). Please click Retry Conversion or refresh the page.'
          : `Server returned status ${res.status}. Please try again.`,
    } as T & { error?: string };
  }
}
