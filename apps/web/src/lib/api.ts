/**
 * Fetch wrapper:
 * - Access token chỉ giữ trong bộ nhớ (không localStorage → giảm rủi ro XSS đánh cắp token).
 * - Refresh token nằm trong cookie httpOnly; 401 → gọi /auth/refresh một lần (single-flight) rồi thử lại.
 * - Mỗi tab có X-Client-Id riêng để bỏ qua sự kiện real-time do chính tab gây ra.
 */
export class ApiError extends Error {
  constructor(public status: number, message: string, public body?: { code?: string; [k: string]: unknown }) {
    super(message);
  }
  get code() {
    return this.body?.code;
  }
}

let accessToken: string | null = null;
let refreshing: Promise<boolean> | null = null;
let onUnauthorized: (() => void) | null = null;
const tokenListeners = new Set<(t: string | null) => void>();

export const clientId = crypto.randomUUID().replace(/-/g, '');

export const getAccessToken = () => accessToken;
export const setAccessToken = (t: string | null) => {
  accessToken = t;
  tokenListeners.forEach((fn) => fn(t));
};
export const onAccessToken = (fn: (t: string | null) => void) => {
  tokenListeners.add(fn);
  return () => { tokenListeners.delete(fn); };
};
export const setOnUnauthorized = (fn: () => void) => { onUnauthorized = fn; };

export async function refreshSession(): Promise<{ accessToken: string; user: import('./types').User } | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await fetch('/api/auth/refresh', { method: 'POST', credentials: 'same-origin' });
    if (res.ok) {
      const body = await res.json();
      setAccessToken(body.accessToken);
      return body;
    }
    // 409: tab khác vừa xoay token, cookie mới đã có → thử lại.
    if (res.status !== 409) break;
  }
  setAccessToken(null);
  return null;
}

export function refreshOnce() {
  refreshing ??= refreshSession().then((r) => !!r).finally(() => { refreshing = null; });
  return refreshing;
}

const isAuthEntry = (p: string) => ['/auth/login', '/auth/register', '/auth/forgot-password', '/auth/reset-password', '/auth/verify-email'].some((x) => p.startsWith(x));

async function request(path: string, init: RequestInit & { retry?: boolean }): Promise<Response> {
  const res = await fetch(`/api${path}`, {
    ...init,
    credentials: 'same-origin',
    headers: {
      ...(init.headers as Record<string, string>),
      'X-Client-Id': clientId,
      ...(accessToken && { Authorization: `Bearer ${accessToken}` }),
    },
  });
  if (res.status === 401 && init.retry !== false && !isAuthEntry(path)) {
    if (await refreshOnce()) return request(path, { ...init, retry: false });
    onUnauthorized?.();
  }
  return res;
}

async function parse<T>(res: Response): Promise<T> {
  if (res.status === 204 || res.status === 202 && res.headers.get('content-length') === '0') return undefined as T;
  const text = await res.text();
  let body: any;
  try { body = text ? JSON.parse(text) : undefined; } catch { body = undefined; }
  if (!res.ok) {
    const msg = Array.isArray(body?.message) ? body.message.join('\n') : body?.message ?? res.statusText;
    throw new ApiError(res.status, msg, body);
  }
  return body as T;
}

export async function api<T = unknown>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await request(path, {
    method: opts.method ?? 'GET',
    headers: opts.body !== undefined ? { 'Content-Type': 'application/json' } : {},
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  return parse<T>(res);
}

export const get = <T>(p: string) => api<T>(p);
export const post = <T>(p: string, body?: unknown) => api<T>(p, { method: 'POST', body: body ?? {} });
export const patch = <T>(p: string, body: unknown) => api<T>(p, { method: 'PATCH', body });
export const del = <T>(p: string, body?: unknown) => api<T>(p, { method: 'DELETE', body });

/** Tải tệp lên (multipart, field `files`). */
export async function uploadFiles<T>(path: string, files: File[]): Promise<T> {
  const fd = new FormData();
  files.forEach((f) => fd.append('files', f, f.name));
  return parse<T>(await request(path, { method: 'POST', body: fd }));
}

/**
 * Tải nội dung tệp kèm header Authorization (không đưa token vào URL).
 * `type` là MIME đã được server kiểm tra; với tệp chỉ để tải về dùng application/octet-stream
 * để trình duyệt không bao giờ hiển thị nội dung trong origin của app.
 */
export async function fetchBlob(path: string, type: string): Promise<Blob> {
  const res = await request(path, { method: 'GET' });
  if (!res.ok) await parse(res);
  return new Blob([await res.arrayBuffer()], { type });
}

export async function downloadFile(path: string, filename: string) {
  const blob = await fetchBlob(path, 'application/octet-stream');
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
