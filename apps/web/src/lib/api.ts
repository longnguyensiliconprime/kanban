/**
 * Fetch wrapper:
 * - Access token chỉ giữ trong bộ nhớ (không localStorage → giảm rủi ro XSS đánh cắp token).
 * - Refresh token nằm trong cookie httpOnly; 401 → gọi /auth/refresh một lần (single-flight) rồi thử lại.
 */
export class ApiError extends Error {
  constructor(public status: number, message: string, public body?: unknown) {
    super(message);
  }
}

let accessToken: string | null = null;
let refreshing: Promise<boolean> | null = null;
let onUnauthorized: (() => void) | null = null;

export const setAccessToken = (t: string | null) => { accessToken = t; };
export const setOnUnauthorized = (fn: () => void) => { onUnauthorized = fn; };

export async function refreshSession(): Promise<{ accessToken: string; user: import('./types').User } | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await fetch('/api/auth/refresh', { method: 'POST', credentials: 'same-origin' });
    if (res.ok) {
      const body = await res.json();
      accessToken = body.accessToken;
      return body;
    }
    // 409: tab khác vừa xoay token, cookie mới đã có → thử lại.
    if (res.status !== 409) break;
  }
  accessToken = null;
  return null;
}

function refreshOnce() {
  refreshing ??= refreshSession().then((r) => !!r).finally(() => { refreshing = null; });
  return refreshing;
}

export async function api<T = unknown>(path: string, opts: { method?: string; body?: unknown; retry?: boolean } = {}): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method: opts.method ?? 'GET',
    credentials: 'same-origin',
    headers: {
      ...(opts.body !== undefined && { 'Content-Type': 'application/json' }),
      ...(accessToken && { Authorization: `Bearer ${accessToken}` }),
    },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  if (res.status === 401 && opts.retry !== false && !path.startsWith('/auth/login') && !path.startsWith('/auth/register')) {
    if (await refreshOnce()) return api<T>(path, { ...opts, retry: false });
    onUnauthorized?.();
  }
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  const body = text ? JSON.parse(text) : undefined;
  if (!res.ok) {
    const msg = Array.isArray(body?.message) ? body.message.join('\n') : body?.message ?? res.statusText;
    throw new ApiError(res.status, msg, body);
  }
  return body as T;
}

export const get = <T>(p: string) => api<T>(p);
export const post = <T>(p: string, body?: unknown) => api<T>(p, { method: 'POST', body: body ?? {} });
export const patch = <T>(p: string, body: unknown) => api<T>(p, { method: 'PATCH', body });
export const del = <T>(p: string, body?: unknown) => api<T>(p, { method: 'DELETE', body });
