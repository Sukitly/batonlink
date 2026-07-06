import {
  type ClientInfo,
  type FetchLike,
  type Message,
  PublishHttpError,
  type PublishReference,
  publishBaton,
  type Range,
  resolveBaseUrl,
  type SleepFn,
} from "@batonlink/core";
import { deleteCredential, getApiKey } from "./credentials.js";
import { loginWithDeviceFlow } from "./login.js";
import {
  invalidApiKeyMessage,
  LOGIN_CANCELLED_MESSAGE,
  LOGIN_COMPLETE_MESSAGE,
  LOGOUT_DONE_MESSAGE,
  LOGOUT_NOOP_MESSAGE,
  loginErrorMessage,
  logoutFailedMessage,
  missingApiKeyMessage,
  publishRateLimitedMessage,
} from "./login-messages.js";

/**
 * Harness-agnostic tool-flow orchestration: the device-flow login (lazy
 * first-use pairing + explicit login), the publish-with-pairing sequence,
 * and logout — the behavior every harness *without a UI command surface*
 * shares (MCP servers via `@batonlink/mcp`, opencode's in-process plugin).
 *
 * It lives in node, not in the MCP skeleton: every primitive it composes is
 * already node's (`getApiKey`, `loginWithDeviceFlow`, `deleteCredential`,
 * the login messages), so this is the tool-facing extension of the login
 * orchestration node already owns, so a non-MCP consumer does not depend on
 * the MCP SDK just to reuse it. Results are plain `{ text, isError }` — no
 * protocol types — so
 * each caller wraps them in its own surface (MCP `CallToolResult`, opencode
 * tool return / throw).
 *
 * `env` is passed in, never read from `process.env` (node layering rule).
 */

/** A harness-agnostic tool outcome: display text + whether it is an error. */
export interface ToolFlowResult {
  text: string;
  isError: boolean;
}

/** Shared side-effect injection for the tool flows. */
export interface ToolFlowDeps {
  env: Record<string, string | undefined>;
  fetch?: FetchLike;
  sleep?: SleepFn;
  openBrowser?: (url: string) => void;
}

export interface DeviceFlowOptions extends ToolFlowDeps {
  /** Where the minted key lands (see `defaultCredentialPath`). */
  credentialPath: string;
  /** Dashboard-visible key label, e.g. `codex @ host`. */
  deviceName: string;
  /** Client provenance stamped on the device endpoints. */
  client: ClientInfo;
  /** Harness phrasing for how to re-login (login error messages). */
  reloginHint: string;
  /**
   * Present the pairing (user code + verification URI) before the browser
   * opens — the pre-approval channel (MCP progress notification, opencode
   * `context.metadata`). Called exactly once.
   */
  notify: (message: string) => void;
  /** Harness cancellation; an abort maps to the cancelled result (not an error). */
  signal: AbortSignal;
}

/**
 * Run the whole device flow (browser prefill primary, pairing via `notify`
 * as the no-browser fallback). Success is `void`; cancel and terminal errors
 * map to a display result. The minted key never appears in any result — it
 * only ever reaches the credential file (invariant).
 */
async function runDeviceFlow(
  opts: DeviceFlowOptions,
): Promise<{ ok: true } | { ok: false; result: ToolFlowResult }> {
  let pairing = "";
  try {
    await loginWithDeviceFlow({
      baseUrl: resolveBaseUrl(opts.env),
      credentialPath: opts.credentialPath,
      deviceName: opts.deviceName,
      client: opts.client,
      openBrowser: opts.openBrowser,
      fetch: opts.fetch,
      sleep: opts.sleep,
      signal: opts.signal,
      onVerification: (verification) => {
        pairing =
          `Pairing code: ${verification.userCode} — approve at ` +
          verification.verificationUri;
        opts.notify(pairing);
      },
    });
    return { ok: true };
  } catch (err) {
    if (isAbortError(err) || opts.signal.aborted) {
      return {
        ok: false,
        result: { text: LOGIN_CANCELLED_MESSAGE, isError: false },
      };
    }
    // Surface the pairing alongside a failure so a headless user who never
    // saw a browser still has the code to finish out-of-band.
    const suffix = pairing ? `\n(${pairing})` : "";
    return {
      ok: false,
      result: {
        text: loginErrorMessage(err, opts.reloginHint) + suffix,
        isError: true,
      },
    };
  }
}

/** The explicit login tool flow: run the device flow, report the terminal state. */
export async function runLoginFlow(
  opts: DeviceFlowOptions,
): Promise<ToolFlowResult> {
  const login = await runDeviceFlow(opts);
  return login.ok
    ? { text: LOGIN_COMPLETE_MESSAGE, isError: false }
    : login.result;
}

export interface PublishFlowOptions extends DeviceFlowOptions {
  /** Harness phrasing for how to log in (missing-key message). */
  loginHint: string;
  messages: readonly Message[];
  title: string;
  body: string;
  ranges: ReadonlyArray<Range>;
  /** External HTTPS URL pointers to attach (parsed at the tool boundary). */
  references?: PublishReference[];
  harness: string;
  sessionId: string;
  sessionCreatedAt: string;
}

/**
 * Publish with lazy first-use pairing: a missing key starts the device flow
 * in place (browser approval is the consent gate) and the publish continues
 * in the same call — "login" stops being a user step. A 401 maps to
 * the where-did-the-key-come-from remedy (an env key shadows re-login).
 *
 * The caller is expected to have done every local validation (session load,
 * selection resolution) already, so a bad session never costs a browser
 * round. AbortError and non-401 publish errors propagate to the caller.
 */
export async function publishWithLazyPairing(
  opts: PublishFlowOptions,
): Promise<ToolFlowResult> {
  let credential = getApiKey(opts.env, opts.credentialPath);
  if (!credential) {
    const login = await runDeviceFlow(opts);
    if (!login.ok) return login.result;
    credential = getApiKey(opts.env, opts.credentialPath);
    if (!credential) {
      return { text: missingApiKeyMessage(opts.loginHint), isError: true };
    }
  }
  try {
    const result = await publishBaton({
      messages: opts.messages,
      title: opts.title,
      body: opts.body,
      ranges: opts.ranges,
      references: opts.references,
      harness: opts.harness,
      sessionId: opts.sessionId,
      sessionCreatedAt: opts.sessionCreatedAt,
      client: opts.client,
      apiKey: credential.key,
      baseUrl: resolveBaseUrl(opts.env),
      signal: opts.signal,
      fetch: opts.fetch,
      sleep: opts.sleep,
    });
    return { text: `Published baton: ${result.url}`, isError: false };
  } catch (err) {
    // 401 = the key exists locally but the service rejected it; the remedy
    // depends on where the key came from.
    if (err instanceof PublishHttpError && err.status === 401) {
      return {
        text: invalidApiKeyMessage(credential.source, opts.reloginHint),
        isError: true,
      };
    }
    // 429 = transient rate limit; surface the service's Retry-After instead of
    // a bare "HTTP 429" (the captured wait time would otherwise be lost).
    if (err instanceof PublishHttpError && err.status === 429) {
      return {
        text: publishRateLimitedMessage(err.retryAfterSeconds),
        isError: true,
      };
    }
    throw err;
  }
}

/**
 * Remove the local credential. An absent file is the idempotent no-op; a
 * failed delete is framed as a failure here (never "was not logged in" while
 * the file still exists) so every surface reads identically instead of
 * leaking the raw fs error and its credential path.
 */
export function runLogoutFlow(credentialPath: string): ToolFlowResult {
  let existed: boolean;
  try {
    existed = deleteCredential(credentialPath);
  } catch (err) {
    return {
      text: logoutFailedMessage(deleteFailureCause(err)),
      isError: true,
    };
  }
  return {
    text: existed ? LOGOUT_DONE_MESSAGE : LOGOUT_NOOP_MESSAGE,
    isError: false,
  };
}

/**
 * A path-free reason for a failed credential delete: the errno (EACCES,
 * EISDIR…) is stable and carries no path, whereas the raw fs message embeds
 * the credential file path.
 */
function deleteFailureCause(err: unknown): string {
  const code = (err as { code?: unknown })?.code;
  if (typeof code === "string" && code.length > 0) return code;
  return err instanceof Error ? err.message : String(err);
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === "AbortError";
}
