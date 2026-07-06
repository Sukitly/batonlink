import {
  DeviceAccessDeniedError,
  DeviceFlowHttpError,
  DeviceLoginExpiredError,
} from "@batonlink/core";
import type { ApiKeySource } from "./credentials.js";

/**
 * User-facing strings for the device-flow login, shared by every harness so
 * the login experience reads identically everywhere. Only the "how do I
 * retry" hints are harness-specific (the phrasing for logging in again) and
 * are passed in by the adapter.
 */

export const LOGIN_COMPLETE_MESSAGE =
  "Batonlink login complete: API key saved.";
export const LOGIN_CANCELLED_MESSAGE = "Batonlink login cancelled.";

export const LOGOUT_DONE_MESSAGE = "Logged out: Batonlink API key removed.";
export const LOGOUT_NOOP_MESSAGE = "No saved Batonlink API key.";

/** A failed credential delete must surface as a failure, never as "was not logged in". */
export function logoutFailedMessage(cause: string): string {
  return `Could not remove the Batonlink API key: ${cause}`;
}

/**
 * The `MissingApiKeyError` message shown when publishing without a key.
 * `loginHint` names the harness's login action, e.g. `"Log in to Batonlink"`.
 */
export function missingApiKeyMessage(loginHint: string): string {
  return `No Batonlink API key. ${loginHint} or set BATONLINK_API_KEY.`;
}

/**
 * The publish refusal shown when the loaded session carries no real creation
 * time. `createdAt` is part of the session's stable identity (repeated
 * publishes must correlate) and the client never fabricates one, so publish is
 * refused — but navigation (`list_messages`) is unaffected. Harness-agnostic
 * and path-free (the single cross-harness home for this message).
 */
export function noCreationTimeMessage(): string {
  return (
    "Cannot publish: this session has no recorded creation time, and " +
    "Batonlink does not fabricate one (it is part of the session's stable " +
    "identity). This session may be ephemeral or in an unrecognized format."
  );
}

/**
 * The actionable message for a service 401 on publish: the key exists
 * locally but the service rejected it (revoked / invalid). The remedy
 * depends on where the key came from ({@link ApiKeySource}): a credential
 * key points at re-login, but an env key **shadows** the credential file, so
 * re-login alone would be silently overridden — that path must point at the
 * env var instead. Same home as {@link missingApiKeyMessage} (both describe
 * the credential resolution this package owns); `loginHint` is the harness's
 * re-login phrasing, e.g. `"log in to Batonlink again"`.
 */
export function invalidApiKeyMessage(
  source: ApiKeySource,
  loginHint: string,
): string {
  const lead = "Batonlink rejected the API key — it is invalid or was revoked.";
  return source === "env"
    ? `${lead} The key comes from BATONLINK_API_KEY, which overrides the stored login — update or unset it (re-login alone will not take effect while it is set).`
    : `${lead} ${loginHint} or set a fresh BATONLINK_API_KEY.`;
}

/**
 * The actionable message for a service 429 on publish: a rate limit is a
 * transient failure that self-describes how to recover (the service returns
 * `Retry-After`, parsed into `retryAfterSeconds`), so surface the wait time
 * rather than a bare "HTTP 429". Mirrors the device-flow 429 branch in
 * {@link loginErrorMessage}; the same-key idempotent replay makes a later
 * retry safe.
 */
export function publishRateLimitedMessage(retryAfterSeconds?: number): string {
  return `Batonlink is rate-limited — try publishing again in ${retryAfterSeconds ?? 60}s.`;
}

/**
 * Map device-flow terminal errors onto actionable user-facing messages.
 * `retryHint` says how to start a fresh login in this harness, e.g.
 * `"log in to Batonlink again"`.
 */
export function loginErrorMessage(err: unknown, retryHint: string): string {
  if (err instanceof DeviceAccessDeniedError) {
    return "Batonlink login was denied in the dashboard.";
  }
  if (err instanceof DeviceLoginExpiredError) {
    return `Batonlink login code expired or is no longer valid — ${retryHint}.`;
  }
  if (err instanceof DeviceFlowHttpError && err.status === 429) {
    return `Batonlink login is rate-limited — try again in ${err.retryAfterSeconds ?? 60}s.`;
  }
  return `Batonlink login failed: ${errorMessage(err)}`;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
