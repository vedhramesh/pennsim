export const USER_AGENT =
  'pennsim-data-fetch/0.1 (personal non-commercial campus model; one-off fetch)';

/** An HTTP error that retrying won't fix (4xx other than 429). */
export class FatalHttpError extends Error {}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface RetryOpts {
  retries?: number;
  timeoutMs?: number;
  label?: string;
}

/** fetch() with a timeout and exponential backoff on network errors, 429 and 5xx. */
export async function fetchWithRetry(
  url: string,
  init: RequestInit = {},
  { retries = 4, timeoutMs = 120_000, label = url }: RetryOpts = {},
): Promise<Response> {
  let lastErr: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, {
        ...init,
        headers: { 'User-Agent': USER_AGENT, ...(init.headers ?? {}) },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.ok) return res;
      const body = await res.text().catch(() => '');
      const msg = `${label}: HTTP ${res.status} ${body.slice(0, 300)}`;
      if (res.status !== 429 && res.status < 500) throw new FatalHttpError(msg);
      lastErr = new Error(msg);
    } catch (e) {
      if (e instanceof FatalHttpError) throw e;
      lastErr = e;
    }
    if (attempt < retries) {
      const wait = Math.min(60_000, 2_000 * 2 ** attempt);
      console.warn(`  ${label}: attempt ${attempt + 1} failed (${describe(lastErr)}); retrying in ${wait / 1000}s`);
      await sleep(wait);
    }
  }
  throw lastErr;
}

export function describe(e: unknown): string {
  if (e instanceof Error) {
    const cause = (e as Error & { cause?: unknown }).cause;
    return cause ? `${e.message} (cause: ${describe(cause)})` : e.message;
  }
  return String(e);
}
