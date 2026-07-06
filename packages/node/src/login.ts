import { hostname } from "node:os";
import {
  type ClientInfo,
  type DeviceAuthorization,
  type FetchLike,
  pollDeviceToken,
  requestDeviceCode,
  type SleepFn,
} from "@batonlink/core";
import { openInBrowser } from "./browser.js";
import { writeCredential } from "./credentials.js";

/** Dashboard-visible key label, e.g. `pi @ my-laptop` (server truncates >64). */
export function defaultDeviceName(prefix: string): string {
  return `${prefix} @ ${hostname()}`;
}

/**
 * Display-safe pairing info for the harness UI. Deliberately excludes
 * `deviceCode`: the polling secret stays inside {@link loginWithDeviceFlow}
 * and never crosses the harness boundary (invariant — device_code must
 * not reach notify / transcript / error surfaces).
 */
export type DeviceVerification = Omit<DeviceAuthorization, "deviceCode">;

export interface DeviceLoginOptions {
  baseUrl: string;
  /** Where the minted key lands (see `defaultCredentialPath`). */
  credentialPath: string;
  /** Key name in the dashboard; omit for the server default ("CLI"). */
  deviceName?: string;
  /**
   * The harness client's identity, stamped as `User-Agent` on both device
   * endpoints (same provenance the publish path sends).
   */
  client?: ClientInfo;
  /**
   * Present the pairing to the user (user code + verification URI). Called
   * exactly once, before the browser opens and before polling starts.
   */
  onVerification: (verification: DeviceVerification) => void;
  /** Replace the default platform opener (failures are always non-fatal). */
  openBrowser?: (url: string) => void;
  fetch?: FetchLike;
  sleep?: SleepFn;
  /** Harness-side cancellation; an abort propagates as AbortError. */
  signal?: AbortSignal;
}

/**
 * The whole device-flow login, shared by every harness extension: request a
 * device code → present it (`onVerification`) → best-effort browser open →
 * poll until approved → persist the key (0600). Resolves to `void` on
 * purpose: the key never travels back to the caller, so it cannot be echoed
 * into a transcript by accident (invariant).
 */
export async function loginWithDeviceFlow(
  opts: DeviceLoginOptions,
): Promise<void> {
  const auth = await requestDeviceCode({
    baseUrl: opts.baseUrl,
    deviceName: opts.deviceName,
    fetch: opts.fetch,
    signal: opts.signal,
    client: opts.client,
  });

  // Strip the polling secret at runtime, not just in the type: the harness
  // must never be handed an object that could echo device_code into its UI.
  const { deviceCode, ...verification } = auth;
  opts.onVerification(verification);
  const open = opts.openBrowser ?? openInBrowser;
  try {
    open(auth.verificationUriComplete);
  } catch {
    // An opener failure is a normal headless path, never a login failure.
  }

  const { accessToken } = await pollDeviceToken({
    baseUrl: opts.baseUrl,
    deviceCode,
    intervalSeconds: auth.interval,
    fetch: opts.fetch,
    sleep: opts.sleep,
    signal: opts.signal,
    client: opts.client,
  });
  writeCredential(opts.credentialPath, accessToken);
}
