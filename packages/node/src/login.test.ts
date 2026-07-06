import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import type { FetchLike, FetchResponseLike } from "@batonlink/core";
import { afterEach, beforeEach } from "vitest";
import { readCredential } from "./credentials.js";
import { defaultDeviceName, loginWithDeviceFlow } from "./login.js";

const wireAuthorization = {
  device_code: "dc-secret",
  user_code: "ABCD-EFGH",
  verification_uri: "https://app.batonlink.com/device",
  verification_uri_complete:
    "https://app.batonlink.com/device?user_code=ABCD-EFGH",
  expires_in: 900,
  interval: 5,
};

function jsonResponse(status: number, body: unknown): FetchResponseLike {
  return {
    status,
    text: async () => JSON.stringify(body),
    headers: { get: () => null },
  };
}

function scriptedFetch(responses: FetchResponseLike[]) {
  const calls: Array<{ url: string; init: Parameters<FetchLike>[1] }> = [];
  const fetchLike: FetchLike = async (url, init) => {
    calls.push({ url, init });
    const next = responses.shift();
    if (!next) throw new Error("scripted fetch exhausted");
    return next;
  };
  return { fetchLike, calls };
}

const immediateSleep = async () => {};

let dir: string;
let path: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "batonlink-login-"));
  path = join(dir, "batonlink", "credentials.json");
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("loginWithDeviceFlow", () => {
  it("presents, opens the browser, polls, and persists the key 0600", async () => {
    const { fetchLike } = scriptedFetch([
      jsonResponse(200, wireAuthorization),
      jsonResponse(400, { error: "authorization_pending" }),
      jsonResponse(200, { access_token: "key-xyz", token_type: "bearer" }),
    ]);
    const order: string[] = [];
    const opened: string[] = [];

    const result = await loginWithDeviceFlow({
      baseUrl: "https://api.batonlink.com",
      credentialPath: path,
      deviceName: "pi @ host",
      fetch: fetchLike,
      sleep: async () => {
        order.push("poll-wait");
      },
      onVerification: (verification) => {
        order.push("verify");
        expect(verification).toMatchObject({
          userCode: "ABCD-EFGH",
          verificationUri: "https://app.batonlink.com/device",
        });
        // The polling secret never crosses the harness boundary — runtime
        // shape, not just the type (invariant: device_code must not reach the UI surface).
        expect(verification).not.toHaveProperty("deviceCode");
        expect(JSON.stringify(verification)).not.toContain("dc-secret");
      },
      openBrowser: (url) => {
        order.push("browser");
        opened.push(url);
      },
    });

    expect(result).toBeUndefined(); // the key never travels back to the caller
    expect(readCredential(path)).toBe("key-xyz");
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(opened).toEqual([
      "https://app.batonlink.com/device?user_code=ABCD-EFGH",
    ]);
    // The code is visible before the browser can steal focus; polling last.
    expect(order.slice(0, 2)).toEqual(["verify", "browser"]);
  });

  it("stamps the client's User-Agent on both device endpoints when client info is given", async () => {
    const { fetchLike, calls } = scriptedFetch([
      jsonResponse(200, wireAuthorization),
      jsonResponse(200, { access_token: "k", token_type: "bearer" }),
    ]);
    await loginWithDeviceFlow({
      baseUrl: "https://x",
      credentialPath: path,
      client: { name: "@batonlink/pi", version: "0.1.0" },
      fetch: fetchLike,
      sleep: immediateSleep,
      onVerification: () => {},
      openBrowser: () => {},
    });
    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(call.init.headers["User-Agent"]).toBe("batonlink-pi/0.1.0");
    }
  });

  it("keeps going when the browser opener throws", async () => {
    const { fetchLike } = scriptedFetch([
      jsonResponse(200, wireAuthorization),
      jsonResponse(200, { access_token: "k", token_type: "bearer" }),
    ]);
    await loginWithDeviceFlow({
      baseUrl: "https://x",
      credentialPath: path,
      fetch: fetchLike,
      sleep: immediateSleep,
      onVerification: () => {},
      openBrowser: () => {
        throw new Error("no display");
      },
    });
    expect(readCredential(path)).toBe("k");
  });

  it("propagates a denial and writes nothing", async () => {
    const { fetchLike } = scriptedFetch([
      jsonResponse(200, wireAuthorization),
      jsonResponse(400, { error: "access_denied" }),
    ]);
    await expect(
      loginWithDeviceFlow({
        baseUrl: "https://x",
        credentialPath: path,
        fetch: fetchLike,
        sleep: immediateSleep,
        onVerification: () => {},
        openBrowser: () => {},
      }),
    ).rejects.toMatchObject({ name: "DeviceAccessDeniedError" });
    expect(existsSync(path)).toBe(false);
  });

  it("fails fast before presenting anything when the code request is refused", async () => {
    const { fetchLike } = scriptedFetch([
      jsonResponse(429, { error: "rate_limited" }),
    ]);
    const presented: unknown[] = [];
    await expect(
      loginWithDeviceFlow({
        baseUrl: "https://x",
        credentialPath: path,
        fetch: fetchLike,
        sleep: immediateSleep,
        onVerification: (auth) => presented.push(auth),
        openBrowser: (url) => presented.push(url),
      }),
    ).rejects.toMatchObject({ name: "DeviceFlowHttpError", status: 429 });
    expect(presented).toEqual([]);
    expect(existsSync(path)).toBe(false);
  });

  it("aborting during the wait cancels the login without writing", async () => {
    const { fetchLike } = scriptedFetch([jsonResponse(200, wireAuthorization)]);
    const controller = new AbortController();

    await expect(
      loginWithDeviceFlow({
        baseUrl: "https://x",
        credentialPath: path,
        fetch: fetchLike,
        // default abort-aware sleep: 5s wait, aborted from onVerification
        onVerification: () => queueMicrotask(() => controller.abort()),
        openBrowser: () => {},
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(existsSync(path)).toBe(false);
  });
});

describe("defaultDeviceName", () => {
  it("labels the key as `<prefix> @ <hostname>`", () => {
    expect(defaultDeviceName("pi")).toBe(`pi @ ${hostname()}`);
  });
});
