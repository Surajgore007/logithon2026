/**
 * API client. The exporter's access token is kept in memory only (not localStorage), so a script
 * injected into the page cannot read a long-lived credential. On page load and whenever the access
 * token expires, a new one is obtained from the HttpOnly refresh cookie via /api/auth/refresh.
 * The Customs Broker workspace uses its own HttpOnly cookie and never sees a token.
 */
let accessToken: string | null = null;
export const tokenStore = {
  get: () => accessToken,
  set: (t: string | null) => {
    accessToken = t;
  },
};

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
interface Options {
  method?: Method;
  body?: unknown;
  form?: FormData;
  /** Do not attach or refresh the exporter token (broker workspace, public pages). */
  anonymous?: boolean;
}

let onSessionLost: (() => void) | null = null;
export const setSessionLostHandler = (fn: () => void) => {
  onSessionLost = fn;
};

let refreshing: Promise<boolean> | null = null;
export function refreshSession(): Promise<boolean> {
  refreshing ??= (async () => {
    try {
      const res = await fetch('/api/auth/refresh', { method: 'POST', headers: { 'x-requested-with': 'softlink' }, credentials: 'same-origin' });
      if (!res.ok) {
        accessToken = null;
        return false;
      }
      const body = (await res.json()) as { accessToken?: string; user?: unknown };
      accessToken = body.accessToken ?? null;
      lastRefreshUser = body.user ?? null;
      return !!accessToken;
    } catch {
      return false;
    } finally {
      setTimeout(() => (refreshing = null), 0);
    }
  })();
  return refreshing;
}
export let lastRefreshUser: unknown = null;

async function raw(path: string, opts: Options) {
  const headers: Record<string, string> = { 'x-requested-with': 'softlink' };
  if (accessToken && !opts.anonymous) headers.authorization = `Bearer ${accessToken}`;
  let body: BodyInit | undefined;
  if (opts.form) body = opts.form;
  else if (opts.body !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(opts.body);
  }
  return fetch(`/api${path}`, { method: opts.method ?? (body ? 'POST' : 'GET'), headers, body, credentials: 'same-origin' });
}

export async function api<T = unknown>(path: string, opts: Options = {}): Promise<T> {
  let res = await raw(path, opts);
  if (res.status === 401 && !opts.anonymous && !path.startsWith('/auth/')) {
    if (await refreshSession()) res = await raw(path, opts);
    else onSessionLost?.();
  }
  const isJson = res.headers.get('content-type')?.includes('application/json');
  const payload = isJson ? await res.json() : await res.text();
  if (!res.ok) {
    const err = isJson ? (payload as { error?: { code?: string; message?: string; details?: unknown } | string }).error : undefined;
    const e = typeof err === 'string' ? { message: err } : (err ?? {});
    const details = (e as { details?: unknown }).details;
    const detailText = Array.isArray(details) ? details.map((d: { path?: string; message: string }) => d.message).join('; ') : '';
    throw new ApiError(res.status, detailText || e.message || res.statusText || 'Request failed', (e as { code?: string }).code, details);
  }
  return payload as T;
}

export const errorMessage = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong. Please try again.');
