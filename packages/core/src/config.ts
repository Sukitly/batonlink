import { InvalidBaseUrlError } from "./errors.js";

/** Hosted Batonlink client API endpoint. Change here when the service moves. */
export const DEFAULT_BASE_URL = "https://api.batonlink.com";

type Env = Record<string, string | undefined>;

/** Read the API key from `BATONLINK_API_KEY`; blank/missing yields `undefined`. */
export function resolveApiKey(env: Env): string | undefined {
  const raw = env.BATONLINK_API_KEY?.trim();
  return raw ? raw : undefined;
}

/**
 * Resolve the base URL: `BATONLINK_BASE_URL` override, else
 * {@link DEFAULT_BASE_URL}. A base URL is an http(s) **origin plus an
 * optional path** — the endpoint path (`/v1/batons`) is appended to it, so
 * credentials, query strings, and fragments are rejected at this boundary
 * ({@link InvalidBaseUrlError}) instead of silently corrupting the endpoint
 * (e.g. `https://x?q` + `/v1/batons` would land in the query, not the path).
 * Returns the normalized `origin + pathname` without a trailing slash.
 */
export function resolveBaseUrl(env: Env): string {
  const raw = env.BATONLINK_BASE_URL?.trim();
  if (!raw) return DEFAULT_BASE_URL;

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new InvalidBaseUrlError(raw);
  }
  if (
    (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.search !== "" ||
    parsed.hash !== ""
  ) {
    throw new InvalidBaseUrlError(raw);
  }
  return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`;
}
