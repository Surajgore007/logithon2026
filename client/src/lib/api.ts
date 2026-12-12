const TOKEN_KEY = 'logiconnect.token';

export const tokenStore = {
  get: () => localStorage.getItem(TOKEN_KEY),
  set: (t: string) => localStorage.setItem(TOKEN_KEY, t),
  clear: () => localStorage.removeItem(TOKEN_KEY),
};

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public details?: { path?: string; message: string }[] | unknown,
  ) {
    super(message);
  }
}

type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

interface Options {
  method?: Method;
  body?: unknown;
  form?: FormData;
  /** Do not attach the session token (guest links). */
  anonymous?: boolean;
}

let onUnauthorized: (() => void) | null = null;
export const setUnauthorizedHandler = (fn: () => void) => {
  onUnauthorized = fn;
};

export async function api<T = unknown>(path: string, opts: Options = {}): Promise<T> {
  const headers: Record<string, string> = {};
  const token = tokenStore.get();
  if (token && !opts.anonymous) headers.authorization = `Bearer ${token}`;
  let body: BodyInit | undefined;
  if (opts.form) body = opts.form;
  else if (opts.body !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(opts.body);
  }
  const res = await fetch(`/api${path}`, { method: opts.method ?? (body ? 'POST' : 'GET'), headers, body });
  const isJson = res.headers.get('content-type')?.includes('application/json');
  const payload = isJson ? await res.json() : await res.text();
  if (!res.ok) {
    if (res.status === 401 && !opts.anonymous && token) onUnauthorized?.();
    const msg = isJson ? (payload as { error?: string }).error : undefined;
    const details = isJson ? (payload as { details?: unknown }).details : undefined;
    const detailText = Array.isArray(details)
      ? details.map((d: { path?: string; message: string }) => (d.path ? `${d.path}: ${d.message}` : d.message)).join('; ')
      : '';
    throw new ApiError(res.status, [msg ?? res.statusText, detailText].filter(Boolean).join(' - '), details);
  }
  return payload as T;
}

/** Download a protected file using the session token, then hand it to the browser. */
export async function download(path: string, fileName: string) {
  const res = await fetch(`/api${path}`, { headers: { authorization: `Bearer ${tokenStore.get()}` } });
  if (!res.ok) throw new ApiError(res.status, 'Download failed');
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export const errorMessage = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong');
