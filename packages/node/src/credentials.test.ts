import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach } from "vitest";
import {
  defaultCredentialPath,
  deleteCredential,
  getApiKey,
  readCredential,
  writeCredential,
} from "./credentials.js";

let dir: string;
let path: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "batonlink-cred-"));
  path = join(dir, "batonlink", "credentials.json");
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("credential storage", () => {
  it("writes and reads back the api key", () => {
    writeCredential(path, "key-123");
    expect(readCredential(path)).toBe("key-123");
  });

  it("creates the file with 0600 permissions", () => {
    writeCredential(path, "key-123");
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it("overwrites on re-login, keeping 0600", () => {
    writeCredential(path, "old");
    writeCredential(path, "new");
    expect(readCredential(path)).toBe("new");
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it("returns undefined when the file is missing", () => {
    expect(readCredential(path)).toBeUndefined();
  });

  it("returns undefined on a corrupt file", () => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "not json");
    expect(readCredential(path)).toBeUndefined();
  });

  it("deletes and reports prior existence; idempotent for a missing file", () => {
    writeCredential(path, "k");
    expect(deleteCredential(path)).toBe(true);
    expect(existsSync(path)).toBe(false);
    expect(deleteCredential(path)).toBe(false);
  });

  it('rethrows a delete failure instead of reporting "did not exist" (only ENOENT degrades)', () => {
    // A directory at the credential path cannot be rmSync'd without
    // `recursive`; the failure must surface, not masquerade as "not logged in".
    mkdirSync(path, { recursive: true });
    expect(() => deleteCredential(path)).toThrow();
    expect(existsSync(path)).toBe(true);
  });

  it('rethrows a read failure instead of reporting "not logged in" (only ENOENT degrades)', () => {
    mkdirSync(path, { recursive: true }); // readFileSync(dir) fails with EISDIR
    expect(() => readCredential(path)).toThrow();
  });
});

describe("defaultCredentialPath (XDG)", () => {
  it("uses an absolute XDG_CONFIG_HOME when set", () => {
    expect(defaultCredentialPath({ XDG_CONFIG_HOME: "/xdg" }, "/home/u")).toBe(
      join("/xdg", "batonlink", "credentials.json"),
    );
  });

  it("falls back to ~/.config when XDG_CONFIG_HOME is unset or blank", () => {
    const expected = join(
      "/home/u",
      ".config",
      "batonlink",
      "credentials.json",
    );
    expect(defaultCredentialPath({}, "/home/u")).toBe(expected);
    expect(defaultCredentialPath({ XDG_CONFIG_HOME: "  " }, "/home/u")).toBe(
      expected,
    );
  });

  it("ignores a relative XDG_CONFIG_HOME (XDG spec)", () => {
    expect(
      defaultCredentialPath({ XDG_CONFIG_HOME: "rel/path" }, "/home/u"),
    ).toBe(join("/home/u", ".config", "batonlink", "credentials.json"));
  });

  it("defaults homedir to the OS home", () => {
    expect(defaultCredentialPath({})).toBe(
      join(homedir(), ".config", "batonlink", "credentials.json"),
    );
  });
});

describe("getApiKey resolution order", () => {
  it("prefers env over the stored file and reports the env source", () => {
    writeCredential(path, "from-file");
    expect(getApiKey({ BATONLINK_API_KEY: "from-env" }, path)).toEqual({
      key: "from-env",
      source: "env",
    });
  });

  it("falls back to the stored file and reports the credentials source", () => {
    writeCredential(path, "from-file");
    expect(getApiKey({}, path)).toEqual({
      key: "from-file",
      source: "credentials",
    });
  });

  it("returns undefined when neither is present", () => {
    expect(getApiKey({}, path)).toBeUndefined();
  });
});
