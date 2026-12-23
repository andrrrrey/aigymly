'use client';

// fetch() with a timeout and, for GETs only, automatic retries. A phone that has
// just been unlocked often drops the first request, so a single failure must
// never be treated as a final answer.

const RETRY_DELAYS_MS = [500, 1500, 4000];
const HEADERS_TIMEOUT_MS = 8000;
const BODY_TIMEOUT_MS = 30000;

export interface ApiFetchInit extends RequestInit {
  /** Time allowed until response headers arrive. */
  timeoutMs?: number;
  /** Overrides the default number of retries (3 for GET, 0 otherwise). */
  retries?: number;
}

// Waits, but continues at once when the connection comes back.
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      window.removeEventListener('online', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    window.addEventListener('online', done);
  });
}

async function attempt(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  let timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    clearTimeout(timer);
    // Read the body here so a connection that stalls halfway also times out.
    timer = setTimeout(() => controller.abort(), BODY_TIMEOUT_MS);
    const body = await res.arrayBuffer();
    return new Response(body.byteLength ? body : null, {
      status: res.status,
      statusText: res.statusText,
      headers: res.headers,
    });
  } finally {
    clearTimeout(timer);
  }
}

/** Resolves with any HTTP response; rejects only on network failure/timeout. */
export async function apiFetch(url: string, init: ApiFetchInit = {}): Promise<Response> {
  const { timeoutMs = HEADERS_TIMEOUT_MS, retries, ...rest } = init;
  const isGet = (rest.method ?? 'GET').toUpperCase() === 'GET';
  const maxRetries = Math.min(retries ?? (isGet ? RETRY_DELAYS_MS.length : 0), RETRY_DELAYS_MS.length);
  const options: RequestInit = isGet ? { cache: 'no-store', ...rest } : rest;

  for (let i = 0; ; i++) {
    try {
      const res = await attempt(url, options, timeoutMs);
      if (res.status < 500 || i >= maxRetries) return res;
    } catch (err) {
      if (i >= maxRetries) throw err;
    }
    await sleep(RETRY_DELAYS_MS[i]);
  }
}
