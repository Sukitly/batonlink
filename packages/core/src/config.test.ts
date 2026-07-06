import { DEFAULT_BASE_URL, resolveApiKey, resolveBaseUrl } from "./config.js";
import { InvalidBaseUrlError } from "./errors.js";

describe("resolveApiKey", () => {
  it("reads BATONLINK_API_KEY", () => {
    expect(resolveApiKey({ BATONLINK_API_KEY: "key-123" })).toBe("key-123");
  });

  it("returns undefined when missing or blank", () => {
    expect(resolveApiKey({})).toBeUndefined();
    expect(resolveApiKey({ BATONLINK_API_KEY: "   " })).toBeUndefined();
  });

  it("trims surrounding whitespace", () => {
    expect(resolveApiKey({ BATONLINK_API_KEY: "  key  " })).toBe("key");
  });
});

describe("resolveBaseUrl", () => {
  it("defaults to the hosted endpoint", () => {
    expect(resolveBaseUrl({})).toBe(DEFAULT_BASE_URL);
    expect(DEFAULT_BASE_URL).toBe("https://api.batonlink.com");
  });

  it("honors BATONLINK_BASE_URL override and strips a trailing slash", () => {
    expect(
      resolveBaseUrl({ BATONLINK_BASE_URL: "http://localhost:8787/" }),
    ).toBe("http://localhost:8787");
  });

  it("rejects a malformed override with InvalidBaseUrlError (validate at the boundary)", () => {
    expect(() => resolveBaseUrl({ BATONLINK_BASE_URL: "not a url" })).toThrow(
      InvalidBaseUrlError,
    );
  });

  it("rejects a scheme-less override that URL would misparse (localhost:8787)", () => {
    expect(() =>
      resolveBaseUrl({ BATONLINK_BASE_URL: "localhost:8787" }),
    ).toThrow(InvalidBaseUrlError);
  });

  it("rejects a non-http(s) scheme", () => {
    expect(() =>
      resolveBaseUrl({ BATONLINK_BASE_URL: "ftp://example.com" }),
    ).toThrow(InvalidBaseUrlError);
  });

  it("rejects a query string (would corrupt the appended endpoint path)", () => {
    expect(() =>
      resolveBaseUrl({ BATONLINK_BASE_URL: "https://example.test?x" }),
    ).toThrow(InvalidBaseUrlError);
  });

  it("rejects a fragment", () => {
    expect(() =>
      resolveBaseUrl({ BATONLINK_BASE_URL: "https://example.test/#frag" }),
    ).toThrow(InvalidBaseUrlError);
  });

  it("rejects embedded credentials", () => {
    expect(() =>
      resolveBaseUrl({ BATONLINK_BASE_URL: "https://user:pw@example.test" }),
    ).toThrow(InvalidBaseUrlError);
  });

  it("never echoes embedded credentials into the error surface (secret guard)", () => {
    // The rejection reason is that credentials are sensitive; the error
    // message reaches the agent transcript, so it must not carry them.
    const err = (() => {
      try {
        resolveBaseUrl({
          BATONLINK_BASE_URL: "https://admin:hunter2@internal.corp/api",
        });
      } catch (e) {
        return e as Error;
      }
      throw new Error("expected InvalidBaseUrlError");
    })();
    expect(err).toBeInstanceOf(InvalidBaseUrlError);
    expect(err.message).not.toContain("hunter2");
    expect(err.message).not.toContain("admin");
    expect(err.message).toContain("internal.corp"); // host stays diagnosable
  });

  it("normalizes to origin + path without the trailing slash", () => {
    expect(
      resolveBaseUrl({ BATONLINK_BASE_URL: "https://Example.test/api/" }),
    ).toBe("https://example.test/api");
  });
});
