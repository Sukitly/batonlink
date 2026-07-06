import {
  chmodSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { resolveApiKey } from "@batonlink/core";

/**
 * The user-level credential file, shared across every Batonlink client on
 * the machine (pi / codex / claude-code extensions, future CLIs): one login
 * works everywhere. Lives under XDG config — `$XDG_CONFIG_HOME` when it is
 * set to an absolute path (relative values are ignored per the XDG spec),
 * else `~/.config`.
 */
export function defaultCredentialPath(
  env: Record<string, string | undefined>,
  home: string = homedir(),
): string {
  const xdg = env.XDG_CONFIG_HOME?.trim();
  const base = xdg && isAbsolute(xdg) ? xdg : join(home, ".config");
  return join(base, "batonlink", "credentials.json");
}

interface CredentialFile {
  apiKey: string;
  createdAt: string;
}

/**
 * Persist the API key to a user-level credential file with 0600 permissions.
 * `chmod` runs after write so re-login also tightens an existing file.
 */
export function writeCredential(path: string, apiKey: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const data: CredentialFile = { apiKey, createdAt: new Date().toISOString() };
  writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  chmodSync(path, 0o600);
}

/**
 * Read the stored API key. Only two degradations mean "not logged in":
 * a missing file (ENOENT) and a corrupt/incomplete file. Any other
 * I/O failure (permissions, EISDIR, …) is a real error and propagates — it
 * must not masquerade as an absent login.
 */
export function readCredential(path: string): string | undefined {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (err) {
    if (isErrnoCode(err, "ENOENT")) return undefined;
    throw err;
  }
  try {
    const data = JSON.parse(raw) as Partial<CredentialFile>;
    const key = typeof data.apiKey === "string" ? data.apiKey.trim() : "";
    return key ? key : undefined;
  } catch {
    return undefined; // corrupt file = treated as logged out
  }
}

/**
 * Delete the credential file. Returns whether it existed; a missing file is
 * the idempotent no-op. Any other failure propagates: a logout that
 * could not delete the key must not report "was not logged in".
 */
export function deleteCredential(path: string): boolean {
  try {
    rmSync(path);
    return true;
  } catch (err) {
    if (isErrnoCode(err, "ENOENT")) return false;
    throw err;
  }
}

function isErrnoCode(err: unknown, code: string): boolean {
  return err instanceof Error && (err as NodeJS.ErrnoException).code === code;
}

/** Where a resolved API key came from — shapes actionable 401 guidance. */
export type ApiKeySource = "env" | "credentials";

/**
 * Resolve the API key with its provenance: `BATONLINK_API_KEY` env wins
 * (`source: "env"`), else the stored credential (`source: "credentials"`).
 * The source is carried out because it changes the remedy when the service
 * rejects the key: an env key shadows the credential file, so re-login alone
 * would not take effect — the caller must be told to fix the env var instead.
 * `env` and `credentialPath` are injected so this stays testable.
 */
export function getApiKey(
  env: Record<string, string | undefined>,
  credentialPath: string,
): { key: string; source: ApiKeySource } | undefined {
  const fromEnv = resolveApiKey(env);
  if (fromEnv) return { key: fromEnv, source: "env" };
  const fromFile = readCredential(credentialPath);
  if (fromFile) return { key: fromFile, source: "credentials" };
  return undefined;
}
