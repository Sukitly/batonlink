/**
 * The harness-agnostic tool-flow orchestration in `@batonlink/node`. The MCP
 * assemblies (`packages/mcp/src/server.test.ts` and the two adapter
 * `server.test.ts`) cover it end-to-end through the protocol surface; these
 * tests pin the results directly, including the key-non-leakage guardrail.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FetchLike } from "@batonlink/core";
import { describe, expect, it } from "vitest";
import {
  publishWithLazyPairing,
  runLoginFlow,
  runLogoutFlow,
} from "./toolflow.js";

const CLIENT = { name: "@batonlink/test", version: "0.0.1" };
const MESSAGES = [{ role: "user" as const, content: "hello" }];
const MINTED_KEY = "blk_minted_SECRET_never_display_me";

function tmpCredPath(): string {
  return join(mkdtempSync(join(tmpdir(), "blk-toolflow-")), "credentials.json");
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** Route device + publish endpoints; `token` picks the device outcome. */
function routedFetch(opts: {
  token?: "approve" | "deny";
  publishStatus?: number;
  counters?: { device: number; publish: number };
}): FetchLike {
  return async (url, init) => {
    // A real fetch rejects immediately on an already-aborted signal; the mock
    // must too, so the cancellation path is exercised realistically.
    if (init?.signal?.aborted) {
      throw new DOMException("aborted", "AbortError");
    }
    const u = String(url);
    if (u.endsWith("/v1/device/code")) {
      if (opts.counters) opts.counters.device += 1;
      return json(200, {
        device_code: "dc-secret",
        user_code: "WXYZ-1234",
        verification_uri: "https://batonlink.com/device",
        verification_uri_complete:
          "https://batonlink.com/device?code=WXYZ-1234",
        expires_in: 900,
        interval: 0,
      });
    }
    if (u.endsWith("/v1/device/token")) {
      return opts.token === "approve"
        ? json(200, { access_token: MINTED_KEY, token_type: "bearer" })
        : json(400, { error: "access_denied" });
    }
    if (u.endsWith("/v1/batons")) {
      if (opts.counters) opts.counters.publish += 1;
      const status = opts.publishStatus ?? 201;
      return status === 201
        ? json(201, {
            id: "b1",
            url: "https://batonlink.com/b/b1?code=c1",
            code: "c1",
          })
        : json(status, { error: "nope" });
    }
    throw new Error(`unexpected url ${u}`);
  };
}

function deviceOpts(credentialPath: string, fetch: FetchLike) {
  return {
    env: {} as Record<string, string | undefined>,
    fetch,
    sleep: async () => {},
    openBrowser: () => {},
    credentialPath,
    deviceName: "test @ host",
    client: CLIENT,
    reloginHint: "run the login tool again",
    notify: () => {},
    signal: new AbortController().signal,
  };
}

describe("runLoginFlow", () => {
  it("persists the minted key and reports completion without leaking it", async () => {
    const credentialPath = tmpCredPath();
    const result = await runLoginFlow(
      deviceOpts(credentialPath, routedFetch({ token: "approve" })),
    );
    expect(result.isError).toBe(false);
    expect(result.text).not.toContain(MINTED_KEY);
    expect(readFileSync(credentialPath, "utf8")).toContain(MINTED_KEY);
  });

  it("maps a denied approval to an error and writes no credential", async () => {
    const credentialPath = tmpCredPath();
    const result = await runLoginFlow(
      deviceOpts(credentialPath, routedFetch({ token: "deny" })),
    );
    expect(result.isError).toBe(true);
    expect(result.text.toLowerCase()).toContain("denied");
    expect(existsSync(credentialPath)).toBe(false);
  });

  it("maps a pre-aborted signal to a cancelled (non-error) result", async () => {
    const credentialPath = tmpCredPath();
    const controller = new AbortController();
    controller.abort();
    const result = await runLoginFlow({
      ...deviceOpts(credentialPath, routedFetch({ token: "approve" })),
      signal: controller.signal,
    });
    expect(result.isError).toBe(false);
    expect(result.text.toLowerCase()).toContain("cancel");
    expect(existsSync(credentialPath)).toBe(false);
  });
});

describe("publishWithLazyPairing", () => {
  const publishOpts = (
    credentialPath: string,
    fetch: FetchLike,
    env: Record<string, string | undefined>,
  ) => ({
    ...deviceOpts(credentialPath, fetch),
    env,
    loginHint: "run the login tool,",
    messages: MESSAGES,
    title: "t",
    body: "b",
    ranges: [[1, 1]] as ReadonlyArray<readonly [number, number]>,
    harness: "opencode",
    sessionId: "sess-1",
    sessionCreatedAt: "2026-07-03T00:00:00.000Z",
  });

  it("publishes with an existing env key and never touches the device flow", async () => {
    const counters = { device: 0, publish: 0 };
    const result = await publishWithLazyPairing(
      publishOpts(tmpCredPath(), routedFetch({ counters }), {
        BATONLINK_API_KEY: "env-key",
      }),
    );
    expect(result.isError).toBe(false);
    expect(result.text).toContain("https://batonlink.com/b/b1");
    expect(counters).toEqual({ device: 0, publish: 1 });
  });

  it("lazily pairs when no key exists, then publishes in the same call", async () => {
    const credentialPath = tmpCredPath();
    const counters = { device: 0, publish: 0 };
    const result = await publishWithLazyPairing(
      publishOpts(
        credentialPath,
        routedFetch({ token: "approve", counters }),
        {},
      ),
    );
    expect(result.isError).toBe(false);
    expect(result.text).toContain("https://batonlink.com/b/b1");
    expect(result.text).not.toContain(MINTED_KEY);
    expect(counters).toEqual({ device: 1, publish: 1 });
  });

  it("returns the login error and issues zero publish requests when pairing is denied", async () => {
    const counters = { device: 0, publish: 0 };
    const result = await publishWithLazyPairing(
      publishOpts(tmpCredPath(), routedFetch({ token: "deny", counters }), {}),
    );
    expect(result.isError).toBe(true);
    expect(counters.publish).toBe(0);
  });

  it("maps a 401 to the invalid-key remedy for an env key", async () => {
    const result = await publishWithLazyPairing(
      publishOpts(tmpCredPath(), routedFetch({ publishStatus: 401 }), {
        BATONLINK_API_KEY: "stale-env-key",
      }),
    );
    expect(result.isError).toBe(true);
    expect(result.text).toContain("BATONLINK_API_KEY");
  });

  it("maps a 429 to the rate-limit message, surfacing the Retry-After wait", async () => {
    const counters = { publish: 0 };
    const result = await publishWithLazyPairing(
      publishOpts(
        tmpCredPath(),
        async (url) => {
          if (!String(url).endsWith("/v1/batons")) {
            throw new Error(`unexpected url ${url}`);
          }
          counters.publish += 1;
          return new Response(JSON.stringify({ error: "slow down" }), {
            status: 429,
            headers: { "retry-after": "30" },
          });
        },
        { BATONLINK_API_KEY: "env-key" },
      ),
    );
    expect(result.isError).toBe(true);
    expect(result.text.toLowerCase()).toContain("rate-limited");
    expect(result.text).toContain("30s"); // Retry-After reached the user
    expect(counters.publish).toBe(1); // deterministic, not retried
  });
});

describe("runLogoutFlow", () => {
  it("reports the no-op when no credential exists", () => {
    const result = runLogoutFlow(tmpCredPath());
    expect(result.isError).toBe(false);
    expect(result.text.toLowerCase()).toContain("no saved");
  });

  it("removes an existing credential and reports it", async () => {
    const credentialPath = tmpCredPath();
    await runLoginFlow(
      deviceOpts(credentialPath, routedFetch({ token: "approve" })),
    );
    expect(existsSync(credentialPath)).toBe(true);
    const result = runLogoutFlow(credentialPath);
    expect(result.isError).toBe(false);
    expect(result.text.toLowerCase()).toContain("removed");
    expect(existsSync(credentialPath)).toBe(false);
  });

  it("frames a failed delete as an error without leaking the fs path", () => {
    const credentialPath = tmpCredPath();
    // A directory at the credential path makes unlink fail (non-ENOENT).
    mkdirSync(credentialPath, { recursive: true });
    const result = runLogoutFlow(credentialPath);
    expect(result.isError).toBe(true);
    expect(result.text).toContain("Could not remove");
    expect(result.text.toLowerCase()).not.toContain("no saved");
    expect(result.text).not.toContain(credentialPath); // errno only, path-free
    expect(existsSync(credentialPath)).toBe(true); // never a silent no-op
  });
});
