/** Diagnostic response bodies are truncated to this length before they travel
 * into error surfaces (proxy/gateway error pages can be arbitrarily large). */
const DIAGNOSTIC_BODY_LIMIT = 500;

/** No API key configured locally; the publish is refused before any request. */
export class MissingApiKeyError extends Error {
  constructor(message = "BATONLINK_API_KEY is not configured") {
    super(message);
    this.name = "MissingApiKeyError";
  }
}

/** Nothing publishable remains after range selection + MVP filtering. */
export class EmptyContentError extends Error {
  constructor(
    message = "no publishable user/assistant text in the selected range",
  ) {
    super(message);
    this.name = "EmptyContentError";
  }
}

/**
 * A caller-supplied {@link PublishReference} is not attachable: its `url` is
 * missing, unparseable, or not `https:`. Thrown at the adapter boundary
 * (before any pairing side effect) so a bad link never costs a browser round;
 * the URL itself is never echoed, since references may point at private
 * resources.
 */
export class InvalidReferenceError extends Error {
  constructor(message = "each reference needs an https url") {
    super(message);
    this.name = "InvalidReferenceError";
  }
}

/**
 * Strip a URL's userinfo (`user:password@`) before it travels into an error
 * surface. The very reason credentials are rejected in a base URL is that
 * they are sensitive — and error messages reach the agent transcript, so the
 * rejection must not echo them back (same red line as API keys).
 */
function redactUserinfo(raw: string): string {
  return raw.replace(/\/\/[^/@]*@/, "//<redacted>@");
}

/**
 * `BATONLINK_BASE_URL` is set but is not a usable base URL. A base URL is an
 * http(s) **origin plus an optional path** — credentials, query strings, and
 * fragments are rejected because the endpoint path is appended to it and a
 * query/fragment would swallow the path. Thrown at the env boundary (parse,
 * don't validate) so a config typo surfaces as an actionable message instead
 * of a raw fetch failure or a silently wrong endpoint. Any embedded
 * credentials are redacted from the echoed value ({@link redactUserinfo}).
 */
export class InvalidBaseUrlError extends Error {
  constructor(raw: string) {
    super(
      `BATONLINK_BASE_URL must be an http(s) origin with an optional path (no credentials, query, or fragment): ${JSON.stringify(redactUserinfo(raw))}`,
    );
    this.name = "InvalidBaseUrlError";
  }
}

/**
 * The service (or an intermediary proxy) answered `201` but the response body
 * could not be turned into the expected `{ id, url, code }` result — either
 * the body is not that JSON shape, or reading the body itself failed (`cause`
 * carries the read failure). Distinct from {@link PublishHttpError} so
 * callers can tell "service refused" from "success response unreadable".
 *
 * A `201` status was received, so the baton likely exists server-side. The
 * transport already retried with the same `Idempotency-Key` — a replay
 * cannot duplicate the baton and would have returned a fresh usable result —
 * so this error means the result stayed unreadable even after the bounded
 * retry budget was exhausted.
 */
export class MalformedResponseError extends Error {
  /**
   * Response body, truncated to {@link DIAGNOSTIC_BODY_LIMIT} chars; empty
   * when the body could not be read at all (see `cause`).
   */
  readonly body: string;

  constructor(body: string, options?: { cause?: unknown }) {
    super(
      "baton publish returned 201 but the response body is unreadable",
      options,
    );
    this.name = "MalformedResponseError";
    this.body = body.slice(0, DIAGNOSTIC_BODY_LIMIT);
  }
}

/**
 * The Batonlink service answered with a non-201 status. `body` carries the
 * (truncated) response body for diagnosis; when the body could not be read,
 * it carries a placeholder note and `cause` holds the read failure.
 * `retryAfterSeconds` is set when the response carried a parseable
 * `Retry-After` header (rate limits). `message` can be overridden at the
 * harness boundary to attach an actionable hint (e.g. a 401 → re-login
 * pointer) while keeping the structured shape intact.
 */
export class PublishHttpError extends Error {
  readonly status: number;
  /** Response body, truncated to {@link DIAGNOSTIC_BODY_LIMIT} chars. */
  readonly body: string;
  readonly retryAfterSeconds?: number;

  constructor(
    status: number,
    body: string,
    options?: { cause?: unknown; retryAfterSeconds?: number; message?: string },
  ) {
    super(options?.message ?? `baton publish failed: HTTP ${status}`, {
      cause: options?.cause,
    });
    this.name = "PublishHttpError";
    this.status = status;
    this.body = body.slice(0, DIAGNOSTIC_BODY_LIMIT);
    this.retryAfterSeconds = options?.retryAfterSeconds;
  }
}

/** The dashboard user rejected the device authorization (`access_denied`). */
export class DeviceAccessDeniedError extends Error {
  constructor(message = "device login was denied in the dashboard") {
    super(message);
    this.name = "DeviceAccessDeniedError";
  }
}

/**
 * The device code can no longer be exchanged: `expired_token` (the 15-minute
 * window elapsed) or `invalid_grant` (unknown / already consumed / swept
 * expired row — the service deliberately blurs these into one terminal
 * state). Both demand the same user action — start the login again — so they
 * share one type; `code` preserves the wire distinction for diagnostics.
 */
export class DeviceLoginExpiredError extends Error {
  readonly code: "expired_token" | "invalid_grant";

  constructor(code: "expired_token" | "invalid_grant") {
    super(
      code === "expired_token"
        ? "device login code expired — start the login again"
        : "device login code is no longer valid — start the login again",
    );
    this.name = "DeviceLoginExpiredError";
    this.code = code;
  }
}

/**
 * The device-flow endpoints answered outside their contract: an unexpected
 * status (429 rate limit, 5xx, …), an unknown 400 error code, or a 2xx body
 * that does not parse into the expected shape. `body` carries the truncated
 * response body for diagnosis — except for 2xx token-endpoint responses,
 * which may contain the access token and are never copied into an error
 * surface. `retryAfterSeconds` is set when the response carried a parseable
 * `Retry-After` header (rate limits).
 */
export class DeviceFlowHttpError extends Error {
  readonly status: number;
  /** Response body, truncated to {@link DIAGNOSTIC_BODY_LIMIT} chars. */
  readonly body: string;
  readonly retryAfterSeconds?: number;

  constructor(
    status: number,
    body: string,
    options?: { retryAfterSeconds?: number; cause?: unknown },
  ) {
    super(`device login failed: HTTP ${status}`, { cause: options?.cause });
    this.name = "DeviceFlowHttpError";
    this.status = status;
    this.body = body.slice(0, DIAGNOSTIC_BODY_LIMIT);
    this.retryAfterSeconds = options?.retryAfterSeconds;
  }
}

/**
 * A device-flow request received no response before a status arrived: the
 * fetch itself rejected (DNS failure, refused connection, TLS error, or a
 * pre-status timeout — see the `TimeoutError` cause). A timeout *after* the
 * status header arrived is NOT this error — it maps to
 * {@link DeviceFlowHttpError} keeping the status, because the service had
 * already acted. Restarting the login is safe — not because the request
 * provably never arrived, but because requesting a fresh device code has no
 * side effects worth protecting. Aborts (user cancellation) are never
 * wrapped — an AbortError propagates unchanged.
 */
export class DeviceFlowNetworkError extends Error {
  constructor(url: string, cause: unknown) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    super(`device login could not reach ${url}: ${detail}`, { cause });
    this.name = "DeviceFlowNetworkError";
  }
}

/**
 * The request received no response: the fetch itself rejected (DNS failure,
 * refused connection, TLS error, or the per-request timeout — see the
 * `TimeoutError` cause). Distinct from {@link PublishHttpError} ("the
 * service answered and refused") and {@link MalformedResponseError} ("the
 * service answered 201 but the result is unreadable").
 *
 * This covers only failures *before a status arrived* (including a pre-status
 * timeout — see the `TimeoutError` cause). Failures while reading an
 * already-received response — including a post-status body-read timeout — are
 * NOT this error: they map to the two status-bearing errors above, because
 * the server has already acted.
 *
 * Retry note: "no response received" is NOT proof the request never
 * arrived — DNS/refused/TLS failures certainly never reached the service,
 * but a connection dropped after the request body was sent also lands here,
 * and the service may (rarely) have processed it. Retrying is nevertheless
 * strictly safe: the service dedupes replays of the same `Idempotency-Key`
 * onto the same baton, and the transport already used that — this error
 * means the bounded same-key retry budget was exhausted without ever
 * receiving a response. Wraps the underlying failure as `cause`. Aborts
 * (user cancellation) are never wrapped — an AbortError propagates
 * unchanged.
 */
export class PublishNetworkError extends Error {
  constructor(url: string, cause: unknown) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    super(`baton publish could not reach ${url}: ${detail}`, { cause });
    this.name = "PublishNetworkError";
  }
}
