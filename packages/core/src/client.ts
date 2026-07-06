import {
  MalformedResponseError,
  PublishHttpError,
  PublishNetworkError,
} from "./errors.js";
import type {
  ClientInfo,
  CreateBatonPayload,
  CreateBatonResult,
} from "./wire.js";

export interface FetchResponseLike {
  status: number;
  text(): Promise<string>;
  /**
   * Optional header access (the native `Response` conforms structurally).
   * Only consulted for `Retry-After` on rate-limited responses (publish and
   * device flow); fakes may omit it entirely.
   */
  headers?: { get(name: string): string | null };
}

/**
 * Per-request timeout applied to every Batonlink HTTP call. Generous on
 * purpose: publish payloads can be large and a slow upload is not an error.
 * A timeout rejection is "no response received" and surfaces as the
 * network-error type of its pipeline, never as a user abort.
 */
export const DEFAULT_REQUEST_TIMEOUT_MS = 60_000;

/** Injectable timer; the default is an abort-aware `setTimeout`. */
export type SleepFn = (ms: number, signal?: AbortSignal) => Promise<void>;

export const defaultSleep: SleepFn = (ms, signal) =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortReason(signal));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortReason(signal));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });

function abortReason(signal?: AbortSignal): unknown {
  return (
    signal?.reason ??
    new DOMException("The operation was aborted", "AbortError")
  );
}

/**
 * Default `Idempotency-Key` source: the WebCrypto global (same purity rule
 * as the rest of this package — no Node builtins). Deliberately separate
 * from the chain's entry-id source: entry ids only need payload-internal
 * uniqueness (deterministic fakes are fine), while the dedup token must
 * never repeat across logical operations (server contract) — one test
 * hook must not silently control the other.
 */
const defaultIdempotencyKey = (): string => globalThis.crypto.randomUUID();

/**
 * Backoff before each publish retry: total attempts = length + 1.
 * Fixed and unjittered on purpose — a single client's bounded retry has no
 * herd to spread, and the idempotency key makes replays side-effect free;
 * the pauses only give transient faults (connection resets, momentary 5xx)
 * a recovery window.
 */
const PUBLISH_RETRY_BACKOFF_MS = [1_000, 2_000] as const;

/**
 * Combine the caller's cancellation signal with a fresh per-request timeout.
 * Built right before each request so the clock starts at the request, not at
 * the operation (a token poll loop gets a fresh budget per poll).
 */
export function requestSignal(
  signal: AbortSignal | undefined,
  timeoutMs: number,
): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

/** Parse a `Retry-After` seconds header; absent/garbage yields undefined. */
export function parseRetryAfter(
  response: FetchResponseLike,
): number | undefined {
  const raw = response.headers?.get("Retry-After");
  if (!raw) return undefined;
  const seconds = Number(raw);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : undefined;
}

/**
 * Format {@link ClientInfo} as a `User-Agent` product token, e.g.
 * `@batonlink/pi` 0.1.0 → `batonlink-pi/0.1.0` (a scoped
 * npm name contains `/`, which would read as a token separator).
 */
export function userAgentFor(client: ClientInfo): string {
  const name = client.name.replace(/^@/, "").replace(/\//g, "-");
  return client.version ? `${name}/${client.version}` : name;
}

export interface FetchInit {
  method: string;
  headers: Record<string, string>;
  body: string;
  signal?: AbortSignal;
}

/**
 * Minimal injectable transport. Decouples the client from the global `fetch`
 * type so tests can supply a fake and the wire surface stays explicit.
 */
export type FetchLike = (
  url: string,
  init: FetchInit,
) => Promise<FetchResponseLike>;

const defaultFetch: FetchLike = (url, init) =>
  globalThis.fetch(url, {
    method: init.method,
    headers: init.headers,
    body: init.body,
    signal: init.signal,
  });

/**
 * POST a payload to `{baseUrl}/v1/batons` with bearer auth. Parses a `201`
 * response into {@link CreateBatonResult}; any other status throws
 * {@link PublishHttpError} carrying the status and response body. A `201`
 * whose body is not the expected JSON shape (e.g. proxy garbage) throws
 * {@link MalformedResponseError} instead of leaking a raw parse error.
 *
 * One call = one logical publish operation: a fresh random
 * `Idempotency-Key` is minted per call and sent on every attempt, and the
 * payload is serialized exactly once so every attempt resends the identical
 * bytes — the service dedupes replays onto the same baton (returning a fresh
 * usable result), which is what makes the retry below strictly safe.
 *
 * Recoverable failures — no response received ({@link PublishNetworkError}),
 * an unusable `201` result ({@link MalformedResponseError}), and 5xx — are
 * retried with the same key up to {@link PUBLISH_RETRY_BACKOFF_MS} extra
 * attempts, backing off between attempts (abort-aware). Every attempt gets
 * its own timeout budget. Non-5xx {@link PublishHttpError}s (400/401/409/429
 * …) throw immediately — they are deterministic refusals. When the budget is
 * exhausted the last attempt's error is rethrown unchanged.
 *
 * Within one attempt, error responsibility is split by whether a response
 * was received:
 * - fetch rejected (DNS/refused/TLS, or the per-request timeout) →
 *   {@link PublishNetworkError}: no response was received;
 * - a status arrived but the body read failed → the service already acted:
 *   `201` maps to {@link MalformedResponseError}, non-201 maps to
 *   {@link PublishHttpError} keeping the status;
 * - a caller abort propagates unchanged (from the request, the body read, or
 *   the backoff sleep) so cancellation stays distinguishable. A timeout is
 *   not an abort; where it lands depends on whether a status arrived: a
 *   pre-status timeout (no response yet) maps to {@link PublishNetworkError}
 *   with a `TimeoutError` cause, while a post-status timeout (status
 *   arrived, body stalled) follows the body-read split above.
 */
export async function postBaton(
  payload: CreateBatonPayload,
  opts: {
    apiKey: string;
    baseUrl: string;
    fetch?: FetchLike;
    signal?: AbortSignal;
    /** Per-request timeout; defaults to {@link DEFAULT_REQUEST_TIMEOUT_MS}. */
    timeoutMs?: number;
    /**
     * Source for the per-call `Idempotency-Key`: a pure random token minted
     * once per logical publish operation and never reused across operations
     * (server contract). Defaults to WebCrypto UUIDs.
     */
    newIdempotencyKey?: () => string;
    /** Backoff timer between retry attempts; defaults to {@link defaultSleep}. */
    sleep?: SleepFn;
  },
): Promise<CreateBatonResult> {
  const fetchLike = opts.fetch ?? defaultFetch;
  const sleep = opts.sleep ?? defaultSleep;
  const url = `${opts.baseUrl}/v1/batons`;
  // Single provenance source: the User-Agent is derived from the same
  // payload.client the body carries, so header and body cannot drift.
  const userAgent = payload.client ? userAgentFor(payload.client) : undefined;
  // Minted and serialized once, outside the attempt loop: the key's
  // granularity is the logical operation (server contract) and every
  // attempt must resend the same bytes (the service hashes the raw body;
  // one reused string makes that structural, not conventional).
  const idempotencyKey = (opts.newIdempotencyKey ?? defaultIdempotencyKey)();
  const body = JSON.stringify(payload);
  const headers = {
    Authorization: `Bearer ${opts.apiKey}`,
    "Content-Type": "application/json",
    "Idempotency-Key": idempotencyKey,
    ...(userAgent ? { "User-Agent": userAgent } : {}),
  };

  for (let attempt = 0; ; attempt++) {
    try {
      return await attemptPostBaton(fetchLike, url, headers, body, opts);
    } catch (err) {
      if (attempt >= PUBLISH_RETRY_BACKOFF_MS.length || !isRecoverable(err)) {
        throw err;
      }
      // Abort-aware backoff: a cancellation here propagates as-is.
      await sleep(PUBLISH_RETRY_BACKOFF_MS[attempt], opts.signal);
    }
  }
}

/**
 * Failures worth a same-key retry: no response received, an unusable `201`
 * result (a replay recovers it with a fresh result), or a 5xx. Everything else
 * — aborts and non-5xx HTTP refusals — is deterministic or a cancellation
 * and must surface immediately.
 */
function isRecoverable(err: unknown): boolean {
  return (
    err instanceof PublishNetworkError ||
    err instanceof MalformedResponseError ||
    (err instanceof PublishHttpError && err.status >= 500)
  );
}

/** A single publish attempt; see {@link postBaton} for the error split. */
async function attemptPostBaton(
  fetchLike: FetchLike,
  url: string,
  headers: Record<string, string>,
  body: string,
  opts: { signal?: AbortSignal; timeoutMs?: number },
): Promise<CreateBatonResult> {
  let response: FetchResponseLike;
  try {
    response = await fetchLike(url, {
      method: "POST",
      headers,
      body,
      signal: requestSignal(
        opts.signal,
        opts.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS,
      ),
    });
  } catch (err) {
    if (isAbortError(err)) throw err;
    throw new PublishNetworkError(url, err);
  }

  const retryAfterSeconds = parseRetryAfter(response);
  let text: string;
  try {
    text = await response.text();
  } catch (err) {
    if (isAbortError(err)) throw err;
    // The service already answered with a status: this is NOT a network
    // failure (a retry may duplicate the baton on 201).
    if (response.status === 201) {
      throw new MalformedResponseError("", { cause: err });
    }
    throw new PublishHttpError(
      response.status,
      `<response body unreadable: ${err instanceof Error ? err.message : String(err)}>`,
      { cause: err, retryAfterSeconds },
    );
  }
  if (response.status !== 201) {
    throw new PublishHttpError(response.status, text, { retryAfterSeconds });
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new MalformedResponseError(text);
  }
  if (!isCreateBatonResult(parsed)) {
    throw new MalformedResponseError(text);
  }
  return { id: parsed.id, url: parsed.url, code: parsed.code };
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === "AbortError";
}

function isCreateBatonResult(value: unknown): value is CreateBatonResult {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.id === "string" &&
    typeof v.url === "string" &&
    (typeof v.code === "string" || v.code === null)
  );
}
