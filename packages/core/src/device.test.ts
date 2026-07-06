import type { FetchLike, FetchResponseLike } from "./client.js";
import { pollDeviceToken, requestDeviceCode } from "./device.js";

const GRANT_TYPE = "urn:ietf:params:oauth:grant-type:device_code";

const wireAuthorization = {
  device_code: "d".repeat(40),
  user_code: "ABCD-EFGH",
  verification_uri: "https://app.batonlink.com/device",
  verification_uri_complete:
    "https://app.batonlink.com/device?user_code=ABCD-EFGH",
  expires_in: 900,
  interval: 5,
};

function jsonResponse(
  status: number,
  body: unknown,
  headers?: Record<string, string>,
): FetchResponseLike {
  return {
    status,
    text: async () => JSON.stringify(body),
    headers: { get: (name) => headers?.[name.toLowerCase()] ?? null },
  };
}

/** Scripted fetch: pops one response per call, records every request. */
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

/** Recording sleep: resolves immediately, captures each requested delay. */
function recordingSleep() {
  const slept: number[] = [];
  return {
    slept,
    sleep: async (ms: number) => {
      slept.push(ms);
    },
  };
}

describe("requestDeviceCode", () => {
  it("POSTs device_name and parses the authorization to camelCase", async () => {
    const { fetchLike, calls } = scriptedFetch([
      jsonResponse(200, wireAuthorization),
    ]);

    const auth = await requestDeviceCode({
      baseUrl: "https://api.batonlink.com",
      deviceName: "pi @ myhost",
      fetch: fetchLike,
    });

    expect(auth).toEqual({
      deviceCode: "d".repeat(40),
      userCode: "ABCD-EFGH",
      verificationUri: "https://app.batonlink.com/device",
      verificationUriComplete:
        "https://app.batonlink.com/device?user_code=ABCD-EFGH",
      expiresIn: 900,
      interval: 5,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://api.batonlink.com/v1/device/code");
    expect(calls[0].init.method).toBe("POST");
    expect(calls[0].init.headers["Content-Type"]).toBe("application/json");
    expect(calls[0].init.headers.Authorization).toBeUndefined();
    expect(JSON.parse(calls[0].init.body)).toEqual({
      device_name: "pi @ myhost",
    });
  });

  it("sends an empty JSON object when deviceName is omitted", async () => {
    const { fetchLike, calls } = scriptedFetch([
      jsonResponse(200, wireAuthorization),
    ]);
    await requestDeviceCode({ baseUrl: "https://x", fetch: fetchLike });
    expect(JSON.parse(calls[0].init.body)).toEqual({});
  });

  it("surfaces 429 as DeviceFlowHttpError carrying Retry-After", async () => {
    const { fetchLike } = scriptedFetch([
      jsonResponse(429, { error: "rate_limited" }, { "retry-after": "60" }),
    ]);
    await expect(
      requestDeviceCode({ baseUrl: "https://x", fetch: fetchLike }),
    ).rejects.toMatchObject({
      name: "DeviceFlowHttpError",
      status: 429,
      retryAfterSeconds: 60,
    });
  });

  it("never leaks a 2xx body into the error surface on a malformed 200 (secret guard)", async () => {
    // A partially-valid 200 body still carries the polling secret; like the
    // token endpoint, a 2xx body must never travel into diagnostics.
    const { fetchLike } = scriptedFetch([
      jsonResponse(200, { device_code: "dc-secret-partial", user_code: "A" }),
    ]);
    const err = await requestDeviceCode({
      baseUrl: "https://x",
      fetch: fetchLike,
    }).catch((e: Error) => e);
    expect(err).toMatchObject({
      name: "DeviceFlowHttpError",
      status: 200,
      body: "",
    });
    const surface = JSON.stringify({
      message: (err as Error).message,
      ...(err as object),
    });
    expect(surface).not.toContain("dc-secret-partial");
  });

  it.each([
    ["verification_uri", { verification_uri: "file:///etc/passwd" }],
    [
      "verification_uri_complete",
      { verification_uri_complete: "javascript:alert(1)" },
    ],
  ])("rejects a 200 authorization whose %s is not http(s) — the pairing must be a real web URL", async (_field, patch) => {
    // These URIs get displayed to the user and handed to the OS browser
    // opener; a non-web scheme is a contract violation, caught at parse.
    const { fetchLike } = scriptedFetch([
      jsonResponse(200, { ...wireAuthorization, ...patch }),
    ]);
    const err = await requestDeviceCode({
      baseUrl: "https://x",
      fetch: fetchLike,
    }).catch((e: Error) => e);
    // Same secret rule as any malformed 2xx: the body carries device_code
    // and never travels into the error surface.
    expect(err).toMatchObject({
      name: "DeviceFlowHttpError",
      status: 200,
      body: "",
    });
  });

  it("throws DeviceFlowHttpError with the truncated body on 500", async () => {
    const { fetchLike } = scriptedFetch([
      { status: 500, text: async () => "x".repeat(2000) },
    ]);
    const err = await requestDeviceCode({
      baseUrl: "https://x",
      fetch: fetchLike,
    }).catch((e: Error) => e);
    expect(err).toMatchObject({ name: "DeviceFlowHttpError", status: 500 });
    expect((err as { body: string }).body).toHaveLength(500);
  });

  it("wraps a fetch rejection in DeviceFlowNetworkError", async () => {
    const fetchLike: FetchLike = async () => {
      throw new Error("ECONNREFUSED");
    };
    await expect(
      requestDeviceCode({ baseUrl: "https://x", fetch: fetchLike }),
    ).rejects.toMatchObject({ name: "DeviceFlowNetworkError" });
  });

  it("times out a hung request (before status) into DeviceFlowNetworkError, never a user abort", async () => {
    const fetchLike: FetchLike = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener(
          "abort",
          () => reject(init.signal?.reason),
          { once: true },
        );
      });
    const err = await requestDeviceCode({
      baseUrl: "https://x",
      fetch: fetchLike,
      timeoutMs: 5,
    }).catch((e: Error) => e);
    expect(err).toMatchObject({ name: "DeviceFlowNetworkError" });
    expect(((err as Error).cause as Error).name).toBe("TimeoutError");
  });

  it("maps a post-status timeout (status arrived, body stalled) to DeviceFlowHttpError, NOT a network error", async () => {
    // Status arrived: the service acted. A body-read timeout is a
    // status-bearing failure, and its diagnostic body must stay the
    // unreadable placeholder (a stalled 200 could still carry a secret).
    const fetchLike: FetchLike = async (_url, init) => ({
      status: 200,
      headers: { get: () => null },
      text: () =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener(
            "abort",
            () => reject(init.signal?.reason),
            { once: true },
          );
        }),
    });
    const err = await requestDeviceCode({
      baseUrl: "https://x",
      fetch: fetchLike,
      timeoutMs: 5,
    }).catch((e: Error) => e);
    expect(err).toMatchObject({ name: "DeviceFlowHttpError", status: 200 });
    expect(((err as Error).cause as Error).name).toBe("TimeoutError");
  });

  it("derives the User-Agent from client info and omits it otherwise", async () => {
    const withUa = scriptedFetch([jsonResponse(200, wireAuthorization)]);
    await requestDeviceCode({
      baseUrl: "https://x",
      fetch: withUa.fetchLike,
      client: { name: "@batonlink/pi", version: "0.1.0" },
    });
    expect(withUa.calls[0].init.headers["User-Agent"]).toBe(
      "batonlink-pi/0.1.0",
    );

    const without = scriptedFetch([jsonResponse(200, wireAuthorization)]);
    await requestDeviceCode({ baseUrl: "https://x", fetch: without.fetchLike });
    expect("User-Agent" in without.calls[0].init.headers).toBe(false);
  });

  it("propagates an abort unchanged", async () => {
    const abort = new DOMException("The operation was aborted", "AbortError");
    const fetchLike: FetchLike = async () => {
      throw abort;
    };
    await expect(
      requestDeviceCode({ baseUrl: "https://x", fetch: fetchLike }),
    ).rejects.toBe(abort);
  });
});

describe("pollDeviceToken", () => {
  it("waits interval, polls with the RFC grant body, returns the token", async () => {
    const { fetchLike, calls } = scriptedFetch([
      jsonResponse(400, { error: "authorization_pending" }),
      jsonResponse(200, { access_token: "key-42", token_type: "bearer" }),
    ]);
    const { sleep, slept } = recordingSleep();

    const result = await pollDeviceToken({
      baseUrl: "https://api.batonlink.com",
      deviceCode: "dev-1",
      intervalSeconds: 5,
      fetch: fetchLike,
      sleep,
    });

    expect(result).toEqual({ accessToken: "key-42" });
    expect(slept).toEqual([5000, 5000]);
    expect(calls).toHaveLength(2);
    expect(calls[0].url).toBe("https://api.batonlink.com/v1/device/token");
    expect(calls[0].init.headers.Authorization).toBeUndefined();
    expect(JSON.parse(calls[0].init.body)).toEqual({
      grant_type: GRANT_TYPE,
      device_code: "dev-1",
    });
  });

  it("adds 5s to the interval on slow_down, permanently", async () => {
    const { fetchLike } = scriptedFetch([
      jsonResponse(400, { error: "slow_down" }),
      jsonResponse(400, { error: "authorization_pending" }),
      jsonResponse(200, { access_token: "k", token_type: "bearer" }),
    ]);
    const { sleep, slept } = recordingSleep();

    await pollDeviceToken({
      baseUrl: "https://x",
      deviceCode: "d",
      intervalSeconds: 5,
      fetch: fetchLike,
      sleep,
    });

    expect(slept).toEqual([5000, 10000, 10000]);
  });

  it("honors Retry-After on 429 without changing the interval", async () => {
    const { fetchLike } = scriptedFetch([
      jsonResponse(429, { error: "rate_limited" }, { "retry-after": "7" }),
      jsonResponse(200, { access_token: "k", token_type: "bearer" }),
    ]);
    const { sleep, slept } = recordingSleep();

    await pollDeviceToken({
      baseUrl: "https://x",
      deviceCode: "d",
      intervalSeconds: 5,
      fetch: fetchLike,
      sleep,
    });

    expect(slept).toEqual([5000, 7000]);
  });

  it("falls back to the current interval when Retry-After is missing or garbage", async () => {
    const { fetchLike } = scriptedFetch([
      jsonResponse(429, { error: "rate_limited" }, { "retry-after": "soon" }),
      jsonResponse(429, { error: "rate_limited" }),
      jsonResponse(200, { access_token: "k", token_type: "bearer" }),
    ]);
    const { sleep, slept } = recordingSleep();

    await pollDeviceToken({
      baseUrl: "https://x",
      deviceCode: "d",
      intervalSeconds: 5,
      fetch: fetchLike,
      sleep,
    });

    expect(slept).toEqual([5000, 5000, 5000]);
  });

  it("throws DeviceAccessDeniedError on access_denied", async () => {
    const { fetchLike } = scriptedFetch([
      jsonResponse(400, { error: "access_denied" }),
    ]);
    await expect(
      pollDeviceToken({
        baseUrl: "https://x",
        deviceCode: "d",
        intervalSeconds: 5,
        fetch: fetchLike,
        sleep: recordingSleep().sleep,
      }),
    ).rejects.toMatchObject({ name: "DeviceAccessDeniedError" });
  });

  it.each([
    "expired_token",
    "invalid_grant",
  ] as const)("throws DeviceLoginExpiredError on %s", async (code) => {
    const { fetchLike } = scriptedFetch([jsonResponse(400, { error: code })]);
    await expect(
      pollDeviceToken({
        baseUrl: "https://x",
        deviceCode: "d",
        intervalSeconds: 5,
        fetch: fetchLike,
        sleep: recordingSleep().sleep,
      }),
    ).rejects.toMatchObject({ name: "DeviceLoginExpiredError", code });
  });

  it("throws DeviceFlowHttpError on an unknown 400 error code", async () => {
    const { fetchLike } = scriptedFetch([
      jsonResponse(400, { error: "invalid_request" }),
    ]);
    await expect(
      pollDeviceToken({
        baseUrl: "https://x",
        deviceCode: "d",
        intervalSeconds: 5,
        fetch: fetchLike,
        sleep: recordingSleep().sleep,
      }),
    ).rejects.toMatchObject({ name: "DeviceFlowHttpError", status: 400 });
  });

  it("throws DeviceFlowHttpError on a 5xx status", async () => {
    const { fetchLike } = scriptedFetch([
      { status: 502, text: async () => "bad gateway" },
    ]);
    await expect(
      pollDeviceToken({
        baseUrl: "https://x",
        deviceCode: "d",
        intervalSeconds: 5,
        fetch: fetchLike,
        sleep: recordingSleep().sleep,
      }),
    ).rejects.toMatchObject({
      name: "DeviceFlowHttpError",
      status: 502,
      body: "bad gateway",
    });
  });

  it("never leaks a 2xx token-endpoint body into the error surface (token-leak guard)", async () => {
    // A malformed success body may still carry secret-ish material; it must
    // not travel into the diagnostic surface the way non-2xx bodies do.
    const { fetchLike } = scriptedFetch([
      jsonResponse(200, { access_token: 12345, oops: "sk-secret-abc" }),
    ]);
    const err = await pollDeviceToken({
      baseUrl: "https://x",
      deviceCode: "d",
      intervalSeconds: 5,
      fetch: fetchLike,
      sleep: recordingSleep().sleep,
    }).catch((e: Error) => e);
    expect(err).toMatchObject({ name: "DeviceFlowHttpError", status: 200 });
    const surface = JSON.stringify({
      message: (err as Error).message,
      ...(err as object),
    });
    expect(surface).not.toContain("sk-secret-abc");
    expect(surface).not.toContain("12345");
  });

  it("wraps a fetch rejection in DeviceFlowNetworkError", async () => {
    const fetchLike: FetchLike = async () => {
      throw new Error("DNS down");
    };
    await expect(
      pollDeviceToken({
        baseUrl: "https://x",
        deviceCode: "d",
        intervalSeconds: 5,
        fetch: fetchLike,
        sleep: recordingSleep().sleep,
      }),
    ).rejects.toMatchObject({ name: "DeviceFlowNetworkError" });
  });

  it("propagates an abort from sleep unchanged and stops polling", async () => {
    const abort = new DOMException("The operation was aborted", "AbortError");
    const calls: unknown[] = [];
    const fetchLike: FetchLike = async (...args) => {
      calls.push(args);
      throw new Error("unreachable");
    };
    await expect(
      pollDeviceToken({
        baseUrl: "https://x",
        deviceCode: "d",
        intervalSeconds: 5,
        fetch: fetchLike,
        sleep: async () => {
          throw abort;
        },
      }),
    ).rejects.toBe(abort);
    expect(calls).toHaveLength(0);
  });

  it("propagates an abort from fetch unchanged", async () => {
    const abort = new DOMException("The operation was aborted", "AbortError");
    const fetchLike: FetchLike = async () => {
      throw abort;
    };
    await expect(
      pollDeviceToken({
        baseUrl: "https://x",
        deviceCode: "d",
        intervalSeconds: 5,
        fetch: fetchLike,
        sleep: recordingSleep().sleep,
      }),
    ).rejects.toBe(abort);
  });

  it("forwards the abort signal to sleep and fetch", async () => {
    const controller = new AbortController();
    const seenBySleep: Array<AbortSignal | undefined> = [];
    const { fetchLike, calls } = scriptedFetch([
      jsonResponse(200, { access_token: "k", token_type: "bearer" }),
    ]);

    await pollDeviceToken({
      baseUrl: "https://x",
      deviceCode: "d",
      intervalSeconds: 5,
      fetch: fetchLike,
      sleep: async (_ms, signal) => {
        seenBySleep.push(signal);
      },
      signal: controller.signal,
    });

    // Sleep gets the caller's signal untouched (the poll cadence has no
    // per-request timeout); fetch gets a combined signal that must still
    // fire when the caller aborts.
    expect(seenBySleep).toEqual([controller.signal]);
    const fetchSignal = calls[0].init.signal;
    expect(fetchSignal?.aborted).toBe(false);
    controller.abort();
    expect(fetchSignal?.aborted).toBe(true);
  });

  it("derives the User-Agent from client info on token polls", async () => {
    const { fetchLike, calls } = scriptedFetch([
      jsonResponse(200, { access_token: "k", token_type: "bearer" }),
    ]);
    await pollDeviceToken({
      baseUrl: "https://x",
      deviceCode: "d",
      intervalSeconds: 5,
      fetch: fetchLike,
      sleep: recordingSleep().sleep,
      client: { name: "@batonlink/pi", version: "0.1.0" },
    });
    expect(calls[0].init.headers["User-Agent"]).toBe("batonlink-pi/0.1.0");
  });
});
