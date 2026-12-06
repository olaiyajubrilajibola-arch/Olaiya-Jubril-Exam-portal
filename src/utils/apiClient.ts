export type ApiTokenGetter = (forceRefresh?: boolean) => Promise<string | null>;

export function isSessionTokenExpiringSoon(
  token: string | null | undefined,
  leewayMs = 120_000
): boolean {
  if (!token || typeof token !== 'string') return true;
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[1]) return true;
  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    const decoded = JSON.parse(atob(padded)) as { exp?: unknown };
    if (typeof decoded.exp !== 'number') return true;
    return decoded.exp - Date.now() <= leewayMs;
  } catch {
    return true;
  }
}

export async function fetchNameSessionToken(identity: {
  uid: string;
  displayName: string;
  role: 'student' | 'teacher';
}): Promise<string | null> {
  for (let attempt = 1; attempt <= 2; attempt++) {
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
        if (!res.ok) {
          if (attempt === 1 && res.status >= 500) {
            await new Promise((r) => setTimeout(r, 400));
            continue;
          }
          return null;
        }
        const data = (await res.json()) as { token?: string };
        return typeof data.token === 'string' ? data.token : null;
      } finally {
        window.clearTimeout(timer);
      }
    } catch {
      if (attempt === 1) {
        await new Promise((r) => setTimeout(r, 400));
        continue;
      }
      return null;
    }
  }
  return null;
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
  let token = await getApiToken(false);
  if (!token) {
    token = await getApiToken(true);
  }
  if (!token) {
    throw new Error('Session could not be verified. Please re-enter your credentials to continue.');
  }

  const doRequest = (authToken: string) => {
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${authToken}`);
    return fetchWithTimeout(url, { ...init, headers }, timeoutMs);
  };

  let res = await doRequest(token);
  if (res.status === 401) {
    const refreshed = await getApiToken(true);
    if (refreshed) {
      res = await doRequest(refreshed);
    }
  }
  return res;
}

export async function readApiJson<T>(res: Response): Promise<T & { error?: string }> {
  const rawText = await res.text();
  if (!rawText) return {} as T & { error?: string };
  try {
    return JSON.parse(rawText) as T & { error?: string };
  } catch {
    return {
      error: res.ok
        ? 'Unexpected response format from server.'
        : `Server returned status ${res.status}. Please try again.`,
    } as T & { error?: string };
  }
}
