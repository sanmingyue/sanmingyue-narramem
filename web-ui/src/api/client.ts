/**
 * 叙忆前端统一 API 客户端：
 * - 自动从 SillyTavern `/csrf-token` 获取并缓存 `X-CSRF-TOKEN`；
 * - 遇到 403 CSRF 失效自动刷新令牌并重试一次；
 * - 支持 NDJSON 流式事件消费与断线 `/follow` 续流。
 */

const API_PREFIX = '/api/plugins/narramem';
let cachedCsrfToken = '';

async function fetchCsrfToken(force = false): Promise<string> {
  if (cachedCsrfToken && !force) return cachedCsrfToken;
  try {
    const res = await fetch('/csrf-token', { credentials: 'same-origin' });
    const data = (await res.json()) as { token?: string };
    cachedCsrfToken = data.token && data.token !== 'disabled' ? data.token : '';
  } catch {
    cachedCsrfToken = '';
  }
  return cachedCsrfToken;
}

export async function apiRequest<T = any>(
  endpoint: string,
  init: { method?: string; body?: unknown; signal?: AbortSignal } = {},
): Promise<T> {
  const method = (init.method || 'GET').toUpperCase();
  const url = endpoint.startsWith('/') ? `${API_PREFIX}${endpoint}` : `${API_PREFIX}/${endpoint}`;

  const doFetch = async (forceCsrf = false) => {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (init.body !== undefined) headers['Content-Type'] = 'application/json';
    if (method !== 'GET' && method !== 'HEAD') {
      const token = await fetchCsrfToken(forceCsrf);
      if (token) headers['X-CSRF-TOKEN'] = token;
    }
    return fetch(url, {
      method,
      headers,
      credentials: 'same-origin',
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      signal: init.signal,
    });
  };

  let res = await doFetch(false);
  if (res.status === 403 && method !== 'GET') {
    res = await doFetch(true);
  }
  const data = (await res.json().catch(() => ({}))) as T & { ok?: boolean; message?: string };
  if (!res.ok) {
    throw new Error(data?.message || `HTTP ${res.status}`);
  }
  return data;
}

export async function* streamNdjson<T = any>(
  endpoint: string,
  body?: unknown,
  signal?: AbortSignal,
): AsyncGenerator<T> {
  const url = endpoint.startsWith('/') ? `${API_PREFIX}${endpoint}` : `${API_PREFIX}/${endpoint}`;
  const doStreamFetch = async (forceCsrf = false) => {
    const headers: Record<string, string> = { Accept: 'application/x-ndjson' };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      const token = await fetchCsrfToken(forceCsrf);
      if (token) headers['X-CSRF-TOKEN'] = token;
    }
    return fetch(url, {
      method: body !== undefined ? 'POST' : 'GET',
      headers,
      credentials: 'same-origin',
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal,
    });
  };

  let res = await doStreamFetch(false);
  if (res.status === 403 && body !== undefined) {
    res = await doStreamFetch(true);
  }

  if (!res.ok || !res.body) {
    const errText = await res.text().catch(() => '');
    throw new Error(errText || `流式请求失败（HTTP ${res.status}）`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buf = '';

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() ?? '';
      for (const ln of lines) {
        const t = ln.trim();
        if (!t) continue;
        try {
          yield JSON.parse(t) as T;
        } catch {
          // skip malformed line
        }
      }
    }
    buf += decoder.decode();
    if (buf.trim()) {
      yield JSON.parse(buf.trim()) as T;
    }
  } finally {
    reader.releaseLock();
  }
}
