/**
 * Client for the Batonlink device-authorization flow (RFC 8628 style):
 * `POST /v1/device/code` + `POST /v1/device/token`. The flow is only a
 * delivery mechanism for a regular API key — the token that comes back is
 * used exactly like `BATONLINK_API_KEY`.
 *
 * Pure protocol: transport (`fetch`) and time (`sleep`) are injected, no
 * environment or filesystem access. Persistence and UI live with the caller
 * (`@batonlink/node` orchestrates, harness extensions present).
 */

import type { FetchLike, FetchResponseLike, SleepFn } from "./client.js";
import {
  DEFAULT_REQUEST_TIMEOUT_MS,
  defaultSleep,
  parseRetryAfter,
  requestSignal,
  userAgentFor,
} from "./client.js";
import {
  DeviceAccessDeniedError,
  DeviceFlowHttpError,
  DeviceFlowNetworkError,
  DeviceLoginExpiredError,
} from "./errors.js";
import type { ClientInfo } from "./wire.js";

const DEVICE_GRANT_TYPE = "urn:ietf:params:oauth:grant-type:device_code";

/** `POST /v1/device/code` result, normalized from the snake_case wire. */
export interface DeviceAuthorization {
  /** Polling secret; never displayed, never placed in error surfaces. */
  deviceCode: string;
  /** Human-facing pairing code (`ABCD-EFGH`); meant to be displayed. */
  userCode: string;
  /** Guaranteed http(s) by the parse boundary (displayed to the user). */
  verificationUri: string;
  /**
   * `verificationUri` with the user code prefilled; browser target.
   * Guaranteed http(s) by the parse boundary — this value is handed to the
   * OS browser opener and must never smuggle a non-web scheme.
   */
  verificationUriComplete: string;
  /** Seconds until the pairing expires server-side. */
  expiresIn: number;
  /** Seconds to wait between token polls. */
  interval: number;
}

const defaultFetch: FetchLike = (url, init) =>
  globalThis.fetch(url, {
    method: init.method,
    headers: init.headers,
    body: init.body,
    signal: init.signal,
  });

/**
 * Start a device authorization: `POST {baseUrl}/v1/device/code`. Returns the
 * pairing to display ({@link DeviceAuthorization}). Unauthenticated by
 * design — this call is how the key gets minted in the first place.
 *
 * Errors: contract violations (429 rate limit with `retryAfterSeconds`,
 * other statuses, malformed 200 body) → {@link DeviceFlowHttpError}; fetch
 * rejection → {@link DeviceFlowNetworkError}; aborts propagate unchanged.
 *
 * Secret handling: a 2xx body carries `device_code` (the polling secret), so
 * — like the token endpoint — it is never copied into an error surface; only
 * non-2xx bodies travel as diagnostics.
 */
export async function requestDeviceCode(opts: {
  baseUrl: string;
  deviceName?: string;
  fetch?: FetchLike;
  signal?: AbortSignal;
  /** Per-request timeout; defaults to {@link DEFAULT_REQUEST_TIMEOUT_MS}. */
  timeoutMs?: number;
  /** Client provenance; stamped as `User-Agent` (see `userAgentFor`). */
  client?: ClientInfo;
}): Promise<DeviceAuthorization> {
  const url = `${opts.baseUrl}/v1/device/code`;
  const body =
    opts.deviceName === undefined ? {} : { device_name: opts.deviceName };
  const { status, text, retryAfterSeconds } = await postJson(url, body, {
    fetch: opts.fetch ?? defaultFetch,
    signal: opts.signal,
    timeoutMs: opts.timeoutMs,
    userAgent: opts.client ? userAgentFor(opts.client) : undefined,
  });

  if (status !== 200) {
    throw new DeviceFlowHttpError(status, text, { retryAfterSeconds });
  }
  const auth = parseDeviceAuthorization(text);
  // Do not attach the 2xx body: even a malformed one may carry device_code.
  if (!auth) throw new DeviceFlowHttpError(status, "");
  return auth;
}

/**
 * Poll `POST {baseUrl}/v1/device/token` until the user decides (the poll state
 * machine): `authorization_pending` keeps polling, `slow_down` permanently
 * adds 5s to the interval, a 429 waits out `Retry-After` (falling back to
 * the current interval) without changing it, and the terminal codes map to
 * {@link DeviceAccessDeniedError} / {@link DeviceLoginExpiredError}. There is
 * deliberately no client-side `expires_in` timer — the server's
 * `expired_token` is the single source of truth, and the caller's abort
 * signal covers user cancellation.
 *
 * Secret handling: a 2xx body may contain the access token, so it is never
 * copied into an error surface; only non-2xx bodies travel as diagnostics.
 */
export async function pollDeviceToken(opts: {
  baseUrl: string;
  deviceCode: string;
  intervalSeconds: number;
  fetch?: FetchLike;
  sleep?: SleepFn;
  signal?: AbortSignal;
  /** Per-request timeout (each poll gets a fresh budget); defaults to {@link DEFAULT_REQUEST_TIMEOUT_MS}. */
  timeoutMs?: number;
  /** Client provenance; stamped as `User-Agent` (see `userAgentFor`). */
  client?: ClientInfo;
}): Promise<{ accessToken: string }> {
  const url = `${opts.baseUrl}/v1/device/token`;
  const fetchLike = opts.fetch ?? defaultFetch;
  const sleep = opts.sleep ?? defaultSleep;
  const body = {
    grant_type: DEVICE_GRANT_TYPE,
    device_code: opts.deviceCode,
  };
  const userAgent = opts.client ? userAgentFor(opts.client) : undefined;

  let interval = opts.intervalSeconds;
  let nextWait = interval;
  for (;;) {
    await sleep(nextWait * 1000, opts.signal);
    const { status, text, retryAfterSeconds } = await postJson(url, body, {
      fetch: fetchLike,
      signal: opts.signal,
      timeoutMs: opts.timeoutMs,
      userAgent,
    });

    if (status === 200) {
      const accessToken = parseAccessToken(text);
      // Do not attach the 2xx body: it may carry the token.
      if (accessToken === undefined) throw new DeviceFlowHttpError(status, "");
      return { accessToken };
    }

    if (status === 429) {
      nextWait = retryAfterSeconds ?? interval;
      continue;
    }

    if (status === 400) {
      const code = parseErrorCode(text);
      switch (code) {
        case "authorization_pending":
          nextWait = interval;
          continue;
        case "slow_down":
          interval += 5;
          nextWait = interval;
          continue;
        case "access_denied":
          throw new DeviceAccessDeniedError();
        case "expired_token":
        case "invalid_grant":
          throw new DeviceLoginExpiredError(code);
        default:
          throw new DeviceFlowHttpError(status, text);
      }
    }

    throw new DeviceFlowHttpError(status, text, { retryAfterSeconds });
  }
}

/**
 * POST a JSON body and read the response. Transport failures split by
 * whether a response was received: fetch rejection (including the
 * per-request timeout) → {@link DeviceFlowNetworkError} (safe to restart the
 * login); a body-read failure after a status arrived →
 * {@link DeviceFlowHttpError} keeping the status. Caller aborts propagate
 * unchanged in both places.
 */
async function postJson(
  url: string,
  body: unknown,
  opts: {
    fetch: FetchLike;
    signal?: AbortSignal;
    timeoutMs?: number;
    userAgent?: string;
  },
): Promise<{ status: number; text: string; retryAfterSeconds?: number }> {
  let response: FetchResponseLike;
  try {
    response = await opts.fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(opts.userAgent ? { "User-Agent": opts.userAgent } : {}),
      },
      body: JSON.stringify(body),
      signal: requestSignal(
        opts.signal,
        opts.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS,
      ),
    });
  } catch (err) {
    if (isAbortError(err)) throw err;
    throw new DeviceFlowNetworkError(url, err);
  }

  const retryAfterSeconds = parseRetryAfter(response);
  let text: string;
  try {
    text = await response.text();
  } catch (err) {
    if (isAbortError(err)) throw err;
    throw new DeviceFlowHttpError(
      response.status,
      `<response body unreadable: ${err instanceof Error ? err.message : String(err)}>`,
      { retryAfterSeconds, cause: err },
    );
  }
  return { status: response.status, text, retryAfterSeconds };
}

/**
 * Whether a server-supplied verification URI is a real web URL. Parsed here
 * (contract boundary), not at the opener: a pairing whose URI the user
 * cannot visit is a malformed authorization, and downstream consumers (UI
 * display, browser opener) must be able to trust the scheme.
 */
function isHttpUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return url.protocol === "http:" || url.protocol === "https:";
}

function parseDeviceAuthorization(
  text: string,
): DeviceAuthorization | undefined {
  const value = parseJson(text);
  if (typeof value !== "object" || value === null) return undefined;
  const v = value as Record<string, unknown>;
  if (
    typeof v.device_code !== "string" ||
    typeof v.user_code !== "string" ||
    typeof v.verification_uri !== "string" ||
    typeof v.verification_uri_complete !== "string" ||
    typeof v.expires_in !== "number" ||
    typeof v.interval !== "number" ||
    !isHttpUrl(v.verification_uri) ||
    !isHttpUrl(v.verification_uri_complete)
  ) {
    return undefined;
  }
  return {
    deviceCode: v.device_code,
    userCode: v.user_code,
    verificationUri: v.verification_uri,
    verificationUriComplete: v.verification_uri_complete,
    expiresIn: v.expires_in,
    interval: v.interval,
  };
}

function parseAccessToken(text: string): string | undefined {
  const value = parseJson(text);
  if (typeof value !== "object" || value === null) return undefined;
  const token = (value as Record<string, unknown>).access_token;
  return typeof token === "string" && token !== "" ? token : undefined;
}

function parseErrorCode(text: string): string | undefined {
  const value = parseJson(text);
  if (typeof value !== "object" || value === null) return undefined;
  const code = (value as Record<string, unknown>).error;
  return typeof code === "string" ? code : undefined;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === "AbortError";
}
