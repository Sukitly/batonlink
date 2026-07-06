import type { FetchLike, SleepFn } from "./client.js";
import { postBaton, userAgentFor } from "./client.js";
import {
  MalformedResponseError,
  PublishHttpError,
  PublishNetworkError,
} from "./errors.js";
import type { CreateBatonPayload } from "./wire.js";

const payload: CreateBatonPayload = {
  title: "t",
  body: "b",
  sessions: [
    {
      id: "s1",
      harness: "pi",
      createdAt: "2026-06-30T00:00:00.000Z",
      entries: [
        { id: "e0", parentId: null, message: { role: "user", content: "hi" } },
      ],
    },
  ],
};

/** Collapses the retry backoff so exhaustion paths stay instant in tests. */
const instantSleep: SleepFn = async () => {};

describe("postBaton", () => {
  it("POSTs to {baseUrl}/v1/batons with bearer auth and parses 201", async () => {
    const calls: Array<{ url: string; init: Parameters<FetchLike>[1] }> = [];
    const fetchLike: FetchLike = async (url, init) => {
      calls.push({ url, init });
      return {
        status: 201,
        text: async () =>
          JSON.stringify({
            id: "abc",
            url: "https://batonlink.com/b/abc?code=xyz",
            code: "xyz",
          }),
      };
    };

    const result = await postBaton(payload, {
      apiKey: "key-123",
      baseUrl: "https://api.batonlink.com",
      fetch: fetchLike,
    });

    expect(result).toEqual({
      id: "abc",
      url: "https://batonlink.com/b/abc?code=xyz",
      code: "xyz",
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://api.batonlink.com/v1/batons");
    expect(calls[0].init.method).toBe("POST");
    expect(calls[0].init.headers.Authorization).toBe("Bearer key-123");
    expect(calls[0].init.headers["Content-Type"]).toBe("application/json");
    expect(JSON.parse(calls[0].init.body)).toEqual(payload);
  });

  it("accepts a public baton 201 response with no grant code", async () => {
    const fetchLike: FetchLike = async () => ({
      status: 201,
      text: async () =>
        JSON.stringify({
          id: "public-1",
          url: "https://batonlink.com/b/public-1",
          code: null,
        }),
    });

    const result = await postBaton(payload, {
      apiKey: "key-123",
      baseUrl: "https://api.batonlink.com",
      fetch: fetchLike,
    });

    expect(result).toEqual({
      id: "public-1",
      url: "https://batonlink.com/b/public-1",
      code: null,
    });
  });

  it("throws PublishHttpError on 401", async () => {
    const fetchLike: FetchLike = async () => ({
      status: 401,
      text: async () => "unauthorized",
    });

    await expect(
      postBaton(payload, {
        apiKey: "bad",
        baseUrl: "https://x",
        fetch: fetchLike,
      }),
    ).rejects.toMatchObject({ name: "PublishHttpError", status: 401 });
  });

  it("omits the User-Agent header for an anonymous payload (no client)", async () => {
    const inits: Array<Parameters<FetchLike>[1]> = [];
    const fetchLike: FetchLike = async (_url, init) => {
      inits.push(init);
      return {
        status: 201,
        text: async () => JSON.stringify({ id: "a", url: "u", code: "c" }),
      };
    };
    await postBaton(payload, {
      apiKey: "k",
      baseUrl: "https://x",
      fetch: fetchLike,
    });
    expect("User-Agent" in inits[0].headers).toBe(false);
  });

  it("derives the User-Agent from the payload's client (single provenance source)", async () => {
    const inits: Array<Parameters<FetchLike>[1]> = [];
    const fetchLike: FetchLike = async (_url, init) => {
      inits.push(init);
      return {
        status: 201,
        text: async () => JSON.stringify({ id: "a", url: "u", code: "c" }),
      };
    };
    await postBaton(
      {
        ...payload,
        client: { name: "@batonlink/pi", version: "0.1.0" },
      },
      { apiKey: "k", baseUrl: "https://x", fetch: fetchLike },
    );
    expect(inits[0].headers["User-Agent"]).toBe("batonlink-pi/0.1.0");
  });

  it("carries a parseable Retry-After into PublishHttpError.retryAfterSeconds (rate limit)", async () => {
    const fetchLike: FetchLike = async () => ({
      status: 429,
      text: async () => "rate limited",
      headers: {
        get: (n: string) => (n.toLowerCase() === "retry-after" ? "60" : null),
      },
    });
    await expect(
      postBaton(payload, {
        apiKey: "k",
        baseUrl: "https://x",
        fetch: fetchLike,
      }),
    ).rejects.toMatchObject({
      name: "PublishHttpError",
      status: 429,
      retryAfterSeconds: 60,
    });
  });

  it("leaves retryAfterSeconds undefined when Retry-After is absent or garbage", async () => {
    const garbage: FetchLike = async () => ({
      status: 429,
      text: async () => "rate limited",
      headers: { get: () => "soon" },
    });
    const err = await postBaton(payload, {
      apiKey: "k",
      baseUrl: "https://x",
      fetch: garbage,
    }).catch((e: Error) => e);
    expect(err).toMatchObject({ name: "PublishHttpError", status: 429 });
    expect(
      (err as { retryAfterSeconds?: number }).retryAfterSeconds,
    ).toBeUndefined();
  });

  it("times out a hung request into PublishNetworkError, never a user abort", async () => {
    // Mirrors real fetch: rejects with the signal's reason on abort.
    const fetchLike: FetchLike = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener(
          "abort",
          () => reject(init.signal?.reason),
          {
            once: true,
          },
        );
      });
    const err = await postBaton(payload, {
      apiKey: "k",
      baseUrl: "https://x",
      fetch: fetchLike,
      timeoutMs: 5,
      sleep: instantSleep,
    }).catch((e: Error) => e);
    // A timeout is "no response received" (retry-relevant), NOT a cancellation:
    // it must not propagate bare like a user abort does.
    expect(err).toBeInstanceOf(PublishNetworkError);
    expect(((err as Error).cause as Error).name).toBe("TimeoutError");
  });

  it("maps a post-status timeout on 201 (status arrived, body stalled) to MalformedResponseError, NOT a network error", async () => {
    // The status header arrived, so the service already acted: a body-read
    // timeout is outcome-unknown (the baton may exist), never the
    // "no response received" network error.
    const fetchLike: FetchLike = async (_url, init) => ({
      status: 201,
      text: () =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener(
            "abort",
            () => reject(init.signal?.reason),
            { once: true },
          );
        }),
    });
    const err = await postBaton(payload, {
      apiKey: "k",
      baseUrl: "https://x",
      fetch: fetchLike,
      timeoutMs: 5,
      sleep: instantSleep,
    }).catch((e: Error) => e);
    expect(err).toBeInstanceOf(MalformedResponseError);
    expect(err).not.toBeInstanceOf(PublishNetworkError);
    expect(((err as Error).cause as Error).name).toBe("TimeoutError");
  });

  it("maps a post-status timeout on non-201 to PublishHttpError keeping the status", async () => {
    const fetchLike: FetchLike = async (_url, init) => ({
      status: 502,
      text: () =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener(
            "abort",
            () => reject(init.signal?.reason),
            { once: true },
          );
        }),
    });
    const err = await postBaton(payload, {
      apiKey: "k",
      baseUrl: "https://x",
      fetch: fetchLike,
      timeoutMs: 5,
      sleep: instantSleep,
    }).catch((e: Error) => e);
    expect(err).toBeInstanceOf(PublishHttpError);
    expect((err as PublishHttpError).status).toBe(502);
    expect(((err as Error).cause as Error).name).toBe("TimeoutError");
  });

  it("still propagates a caller abort through the combined signal as AbortError", async () => {
    const controller = new AbortController();
    const fetchLike: FetchLike = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener(
          "abort",
          () => reject(init.signal?.reason),
          {
            once: true,
          },
        );
      });
    const pending = postBaton(payload, {
      apiKey: "k",
      baseUrl: "https://x",
      fetch: fetchLike,
      signal: controller.signal,
    });
    controller.abort();
    const err = await pending.catch((e: Error) => e);
    expect((err as Error).name).toBe("AbortError");
  });

  it("throws PublishHttpError on 413", async () => {
    const fetchLike: FetchLike = async () => ({
      status: 413,
      text: async () => "payload too large",
    });

    await expect(
      postBaton(payload, {
        apiKey: "k",
        baseUrl: "https://x",
        fetch: fetchLike,
      }),
    ).rejects.toBeInstanceOf(PublishHttpError);
  });

  it("truncates an oversized error body on non-201 (PublishHttpError)", async () => {
    const fetchLike: FetchLike = async () => ({
      status: 502,
      text: async () => "x".repeat(5000),
    });

    const err = await postBaton(payload, {
      apiKey: "k",
      baseUrl: "https://x",
      fetch: fetchLike,
      sleep: instantSleep,
    }).catch((e: PublishHttpError) => e);
    expect(err).toBeInstanceOf(PublishHttpError);
    expect((err as PublishHttpError).body.length).toBeLessThanOrEqual(500);
  });

  it("wraps a rejected fetch in PublishNetworkError with the target URL and cause", async () => {
    const cause = new TypeError("fetch failed");
    const fetchLike: FetchLike = async () => {
      throw cause;
    };

    const err = await postBaton(payload, {
      apiKey: "k",
      baseUrl: "https://api.batonlink.com",
      fetch: fetchLike,
      sleep: instantSleep,
    }).catch((e: Error) => e);

    expect(err).toBeInstanceOf(PublishNetworkError);
    expect((err as Error).message).toContain(
      "https://api.batonlink.com/v1/batons",
    );
    expect((err as Error).cause).toBe(cause);
  });

  it("rethrows an abort unchanged (cancellation is not a network failure)", async () => {
    const abort = new DOMException("The operation was aborted", "AbortError");
    const fetchLike: FetchLike = async () => {
      throw abort;
    };

    await expect(
      postBaton(payload, {
        apiKey: "k",
        baseUrl: "https://x",
        fetch: fetchLike,
      }),
    ).rejects.toBe(abort);
  });

  it("maps a failing body read on 201 to MalformedResponseError with cause (publish outcome unknown, not a safe retry)", async () => {
    const cause = new Error("socket hang up");
    const fetchLike: FetchLike = async () => ({
      status: 201,
      text: async () => {
        throw cause;
      },
    });

    const err = await postBaton(payload, {
      apiKey: "k",
      baseUrl: "https://x",
      fetch: fetchLike,
      sleep: instantSleep,
    }).catch((e: Error) => e);

    // The service answered 201: the baton may already exist. This must NOT
    // surface as PublishNetworkError, whose contract is "no response received".
    expect(err).toBeInstanceOf(MalformedResponseError);
    expect((err as Error).cause).toBe(cause);
  });

  it("maps a failing body read on non-201 to PublishHttpError keeping the status", async () => {
    const cause = new Error("aborted mid-body");
    const fetchLike: FetchLike = async () => ({
      status: 502,
      text: async () => {
        throw cause;
      },
    });

    const err = await postBaton(payload, {
      apiKey: "k",
      baseUrl: "https://x",
      fetch: fetchLike,
      sleep: instantSleep,
    }).catch((e: Error) => e);

    expect(err).toBeInstanceOf(PublishHttpError);
    expect((err as PublishHttpError).status).toBe(502);
    expect((err as Error).cause).toBe(cause);
  });

  it("rethrows an abort during the body read unchanged", async () => {
    const abort = new DOMException("The operation was aborted", "AbortError");
    const fetchLike: FetchLike = async () => ({
      status: 201,
      text: async () => {
        throw abort;
      },
    });

    await expect(
      postBaton(payload, {
        apiKey: "k",
        baseUrl: "https://x",
        fetch: fetchLike,
      }),
    ).rejects.toBe(abort);
  });

  it("throws MalformedResponseError on 201 with a non-JSON body", async () => {
    const fetchLike: FetchLike = async () => ({
      status: 201,
      text: async () => "<html>gateway error</html>",
    });

    await expect(
      postBaton(payload, {
        apiKey: "k",
        baseUrl: "https://x",
        fetch: fetchLike,
        sleep: instantSleep,
      }),
    ).rejects.toMatchObject({
      name: "MalformedResponseError",
      body: "<html>gateway error</html>",
    });
  });

  it("throws MalformedResponseError on 201 JSON missing required fields", async () => {
    const fetchLike: FetchLike = async () => ({
      status: 201,
      text: async () => JSON.stringify({ id: "h", code: "c" }), // no url
    });

    await expect(
      postBaton(payload, {
        apiKey: "k",
        baseUrl: "https://x",
        fetch: fetchLike,
        sleep: instantSleep,
      }),
    ).rejects.toBeInstanceOf(MalformedResponseError);
  });

  it("truncates an oversized malformed body in the error", async () => {
    const fetchLike: FetchLike = async () => ({
      status: 201,
      text: async () => "x".repeat(5000),
    });

    const err = await postBaton(payload, {
      apiKey: "k",
      baseUrl: "https://x",
      fetch: fetchLike,
      sleep: instantSleep,
    }).catch((e: MalformedResponseError) => e);
    expect(err).toBeInstanceOf(MalformedResponseError);
    expect((err as MalformedResponseError).body.length).toBeLessThanOrEqual(
      500,
    );
  });

  it("never embeds the API key in thrown error text (key-leak guard)", async () => {
    const key = "sk-batonlink-SECRET-123";
    const failingFetches: FetchLike[] = [
      async () => ({ status: 401, text: async () => "unauthorized" }),
      async () => ({ status: 201, text: async () => "not json" }),
      async () => {
        throw new TypeError("fetch failed");
      },
    ];
    for (const fetch of failingFetches) {
      const err = await postBaton(payload, {
        apiKey: key,
        baseUrl: "https://x",
        fetch,
        sleep: instantSleep,
      }).catch((e: Error) => e);
      expect(err).toBeInstanceOf(Error);
      const surface = JSON.stringify({
        message: (err as Error).message,
        ...(err as object),
      });
      expect(surface).not.toContain(key);
    }
  });
});

describe("postBaton — Idempotency-Key + bounded retry", () => {
  const ok201 = (id = "abc", code = "xyz") => ({
    status: 201,
    text: async () =>
      JSON.stringify({
        id,
        url: `https://batonlink.com/b/${id}?code=${code}`,
        code,
      }),
  });

  function recordingSleep(): { sleep: SleepFn; waits: number[] } {
    const waits: number[] = [];
    const sleep: SleepFn = async (ms) => {
      waits.push(ms);
    };
    return { sleep, waits };
  }

  it("sends the injected per-call key on the Idempotency-Key header", async () => {
    const keys: Array<string | undefined> = [];
    const fetchLike: FetchLike = async (_url, init) => {
      keys.push(init.headers["Idempotency-Key"]);
      return ok201();
    };
    await postBaton(payload, {
      apiKey: "k",
      baseUrl: "https://x",
      fetch: fetchLike,
      newIdempotencyKey: () => "key-abc",
    });
    expect(keys).toEqual(["key-abc"]);
  });

  it("mints a fresh key per postBaton call — keys are never reused across operations", async () => {
    const keys: string[] = [];
    const fetchLike: FetchLike = async (_url, init) => {
      keys.push(init.headers["Idempotency-Key"] ?? "");
      return ok201();
    };
    const opts = { apiKey: "k", baseUrl: "https://x", fetch: fetchLike };
    await postBaton(payload, opts);
    await postBaton(payload, opts);
    expect(keys).toHaveLength(2);
    expect(keys[0].length).toBeGreaterThan(0);
    expect(keys[0]).not.toBe(keys[1]);
  });

  it("retries a rejected fetch with the same key and identical body bytes, backing off first", async () => {
    // Snapshot primitives at call time: the transport reuses one headers
    // object across attempts, so retained references compared afterwards
    // could not catch a key rewritten between attempts.
    const seen: Array<{ key: string | undefined; body: string }> = [];
    const fetchLike: FetchLike = async (_url, init) => {
      seen.push({ key: init.headers["Idempotency-Key"], body: init.body });
      if (seen.length === 1) throw new TypeError("fetch failed");
      return ok201();
    };
    const { sleep, waits } = recordingSleep();
    const result = await postBaton(payload, {
      apiKey: "k",
      baseUrl: "https://x",
      fetch: fetchLike,
      sleep,
    });
    expect(result.id).toBe("abc");
    expect(seen).toHaveLength(2);
    expect(seen[0].key).toBeTruthy();
    expect(seen[1].key).toBe(seen[0].key);
    // the replay resends the exact same serialized bytes.
    expect(seen[1].body).toBe(seen[0].body);
    expect(waits).toEqual([1000]);
  });

  it("recovers a 201 with an unreadable body via a same-key replay", async () => {
    let calls = 0;
    const fetchLike: FetchLike = async () => {
      calls++;
      if (calls === 1) {
        return { status: 201, text: async () => "<html>proxy garbage</html>" };
      }
      return ok201("abc", "fresh");
    };
    const result = await postBaton(payload, {
      apiKey: "k",
      baseUrl: "https://x",
      fetch: fetchLike,
      sleep: instantSleep,
    });
    // The replay returns a fresh result; the client uses whatever it received.
    expect(result).toMatchObject({ id: "abc", code: "fresh" });
    expect(calls).toBe(2);
  });

  it("retries a 5xx then succeeds", async () => {
    let calls = 0;
    const fetchLike: FetchLike = async () => {
      calls++;
      return calls === 1
        ? { status: 502, text: async () => "bad gateway" }
        : ok201();
    };
    const result = await postBaton(payload, {
      apiKey: "k",
      baseUrl: "https://x",
      fetch: fetchLike,
      sleep: instantSleep,
    });
    expect(result.code).toBe("xyz");
    expect(calls).toBe(2);
  });

  it("never retries a 4xx: one attempt, status kept, no backoff", async () => {
    for (const status of [400, 401, 409, 429]) {
      let calls = 0;
      const fetchLike: FetchLike = async () => {
        calls++;
        return { status, text: async () => "refused" };
      };
      const { sleep, waits } = recordingSleep();
      const err = await postBaton(payload, {
        apiKey: "k",
        baseUrl: "https://x",
        fetch: fetchLike,
        sleep,
      }).catch((e: Error) => e);
      expect(err).toBeInstanceOf(PublishHttpError);
      expect((err as PublishHttpError).status).toBe(status);
      expect(calls).toBe(1);
      expect(waits).toEqual([]);
    }
  });

  it("gives up after three attempts and rethrows the last failure", async () => {
    const causes: Error[] = [];
    const fetchLike: FetchLike = async () => {
      const cause = new TypeError(`fail ${causes.length + 1}`);
      causes.push(cause);
      throw cause;
    };
    const { sleep, waits } = recordingSleep();
    const err = await postBaton(payload, {
      apiKey: "k",
      baseUrl: "https://x",
      fetch: fetchLike,
      sleep,
    }).catch((e: Error) => e);
    expect(err).toBeInstanceOf(PublishNetworkError);
    expect((err as Error).cause).toBe(causes[2]);
    expect(causes).toHaveLength(3);
    expect(waits).toEqual([1000, 2000]);
  });

  it("an abort during the backoff propagates immediately, no further attempts", async () => {
    const controller = new AbortController();
    let calls = 0;
    const fetchLike: FetchLike = async () => {
      calls++;
      throw new TypeError("fetch failed");
    };
    // Abort-aware backoff: cancelling mid-sleep rejects with the abort reason.
    const sleep: SleepFn = async (_ms, signal) => {
      controller.abort();
      throw (
        signal?.reason ??
        new DOMException("The operation was aborted", "AbortError")
      );
    };
    const err = await postBaton(payload, {
      apiKey: "k",
      baseUrl: "https://x",
      fetch: fetchLike,
      signal: controller.signal,
      sleep,
    }).catch((e: Error) => e);
    expect((err as Error).name).toBe("AbortError");
    expect(calls).toBe(1);
  });

  it("an abort during a request never enters the retry loop", async () => {
    let calls = 0;
    const fetchLike: FetchLike = async () => {
      calls++;
      throw new DOMException("The operation was aborted", "AbortError");
    };
    const { sleep, waits } = recordingSleep();
    const err = await postBaton(payload, {
      apiKey: "k",
      baseUrl: "https://x",
      fetch: fetchLike,
      sleep,
    }).catch((e: Error) => e);
    expect((err as Error).name).toBe("AbortError");
    expect(calls).toBe(1);
    expect(waits).toEqual([]);
  });

  it("every attempt gets a fresh timeout budget; a per-attempt timeout is retryable", async () => {
    let calls = 0;
    const fetchLike: FetchLike = (_url, init) => {
      calls++;
      return new Promise((_resolve, reject) => {
        init.signal?.addEventListener(
          "abort",
          () => reject(init.signal?.reason),
          { once: true },
        );
      });
    };
    const err = await postBaton(payload, {
      apiKey: "k",
      baseUrl: "https://x",
      fetch: fetchLike,
      timeoutMs: 5,
      sleep: instantSleep,
    }).catch((e: Error) => e);
    expect(err).toBeInstanceOf(PublishNetworkError);
    expect(((err as Error).cause as Error).name).toBe("TimeoutError");
    // Three attempts each timed out on their own budget — none blocked the next.
    expect(calls).toBe(3);
  });

  it("mixed recoverable failures share one retry budget", async () => {
    let calls = 0;
    const fetchLike: FetchLike = async () => {
      calls++;
      if (calls === 1) throw new TypeError("fetch failed");
      if (calls === 2) return { status: 503, text: async () => "unavailable" };
      return ok201();
    };
    const result = await postBaton(payload, {
      apiKey: "k",
      baseUrl: "https://x",
      fetch: fetchLike,
      sleep: instantSleep,
    });
    expect(result.id).toBe("abc");
    expect(calls).toBe(3);
  });
});

describe("userAgentFor", () => {
  it("formats a scoped package into a single product token", () => {
    expect(userAgentFor({ name: "@batonlink/pi", version: "0.1.0" })).toBe(
      "batonlink-pi/0.1.0",
    );
  });

  it("omits the version segment when absent", () => {
    expect(userAgentFor({ name: "cli" })).toBe("cli");
    expect(userAgentFor({ name: "cli", version: null })).toBe("cli");
  });
});
