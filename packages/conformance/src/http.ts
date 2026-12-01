/**
 * Every protocol version these probes can speak. A host that negotiates
 * versions refuses a write that does not name one it serves, so each live
 * probe sends this list and lets the host choose.
 */
export const GRP_ACCEPT_PROTOCOL = "0.1, 0.2, 1.0";
export const GRP_ACCEPT_PROTOCOL_HEADER = "x-grp-accept-protocol";

/** Add the version list to a probe's request headers; a caller's own value wins. */
export function withAcceptProtocol(headers?: RequestInit["headers"]): Headers {
  const merged = new Headers(headers);
  if (!merged.has(GRP_ACCEPT_PROTOCOL_HEADER)) {
    merged.set(GRP_ACCEPT_PROTOCOL_HEADER, GRP_ACCEPT_PROTOCOL);
  }
  return merged;
}

export interface RateLimitRetryOptions {
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  maxRetries?: number;
  /** Per-attempt timeout; `null` keeps the caller's own signal instead. */
  requestTimeoutMs?: number | null;
  maxRetryAfterMs?: number;
}

const DEFAULT_MAX_RETRIES = 2;
const DEFAULT_REQUEST_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_RETRY_AFTER_MS = 120_000;

/**
 * Fetch a conformance probe while respecting a target's standard 429 response.
 *
 * A 429 response means the probe was rejected before its operation ran, so it
 * is safe to retry after the server's Retry-After interval. Each attempt gets
 * a fresh timeout signal; otherwise the original signal would expire while the
 * client was deliberately waiting for the rate-limit window to reset.
 */
export async function fetchWithRateLimitRetry(
  input: Parameters<typeof fetch>[0],
  init: RequestInit = {},
  options: RateLimitRetryOptions = {},
): Promise<Response> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
  const requestTimeoutMs =
    options.requestTimeoutMs === undefined ? DEFAULT_REQUEST_TIMEOUT_MS : options.requestTimeoutMs;
  const maxRetryAfterMs = options.maxRetryAfterMs ?? DEFAULT_MAX_RETRY_AFTER_MS;

  for (let attempt = 0; ; attempt += 1) {
    const response = await fetchImpl(input, {
      ...init,
      headers: withAcceptProtocol(init.headers),
      ...(requestTimeoutMs === null ? {} : { signal: AbortSignal.timeout(requestTimeoutMs) }),
    });
    if (response.status !== 429 || attempt >= maxRetries) return response;

    const retryAfterMs = parseRetryAfterMs(response.headers.get("retry-after"));
    if (retryAfterMs === null) return response;

    await response.body?.cancel().catch(() => undefined);
    await sleep(Math.min(retryAfterMs, maxRetryAfterMs));
  }
}

/** Statuses that prove a protocol endpoint exists, even when a bare probe is invalid. */
export function isReachableHttpStatus(status: number): boolean {
  return (
    (status >= 200 && status < 300) ||
    status === 400 ||
    status === 405 ||
    status === 406 ||
    status === 415
  );
}

function parseRetryAfterMs(value: string | null): number | null {
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds * 1000);

  const at = Date.parse(value);
  if (!Number.isFinite(at)) return null;
  return Math.max(0, at - Date.now());
}
