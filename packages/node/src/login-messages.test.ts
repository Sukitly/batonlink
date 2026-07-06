import {
  DeviceAccessDeniedError,
  DeviceFlowHttpError,
  DeviceLoginExpiredError,
} from "@batonlink/core";
import {
  invalidApiKeyMessage,
  loginErrorMessage,
  missingApiKeyMessage,
  publishRateLimitedMessage,
} from "./login-messages.js";

const RETRY = "log in to Batonlink again";

describe("publishRateLimitedMessage", () => {
  it("surfaces the server retry-after, with a 60s default", () => {
    expect(publishRateLimitedMessage(30)).toContain("30s");
    expect(publishRateLimitedMessage()).toContain("60s");
    expect(publishRateLimitedMessage(30).toLowerCase()).toContain(
      "rate-limited",
    );
  });
});

describe("loginErrorMessage", () => {
  it("maps a dashboard denial", () => {
    expect(loginErrorMessage(new DeviceAccessDeniedError(), RETRY)).toContain(
      "denied",
    );
  });

  it("maps an expired code onto the harness retry hint", () => {
    const msg = loginErrorMessage(
      new DeviceLoginExpiredError("expired_token"),
      RETRY,
    );
    expect(msg).toContain("expired");
    expect(msg).toContain("log in to Batonlink again");
  });

  it("maps 429 rate limiting with the server retry-after", () => {
    expect(
      loginErrorMessage(
        new DeviceFlowHttpError(429, "slow down", { retryAfterSeconds: 45 }),
        RETRY,
      ),
    ).toContain("45");
    expect(
      loginErrorMessage(new DeviceFlowHttpError(429, "slow down"), RETRY),
    ).toContain("60"); // default when the header is absent
  });

  it("falls back to the underlying message for other failures", () => {
    expect(loginErrorMessage(new Error("boom"), RETRY)).toContain("boom");
    expect(loginErrorMessage("weird", RETRY)).toContain("weird");
  });

  it("never puts non-429 HTTP bodies through the rate-limit branch", () => {
    const msg = loginErrorMessage(new DeviceFlowHttpError(500, "oops"), RETRY);
    expect(msg).toContain("failed");
  });
});

describe("missingApiKeyMessage", () => {
  it("interpolates the harness login hint before the env fallback", () => {
    expect(missingApiKeyMessage("Log in to Batonlink")).toBe(
      "No Batonlink API key. Log in to Batonlink or set BATONLINK_API_KEY.",
    );
  });
});

describe("invalidApiKeyMessage", () => {
  it("points a rejected stored key at re-login", () => {
    const msg = invalidApiKeyMessage(
      "credentials",
      "log in to Batonlink again",
    );
    expect(msg).toContain("rejected");
    expect(msg).toContain("log in to Batonlink again");
  });

  it("points a rejected env key at the env var, warning re-login is shadowed", () => {
    // The env key wins over the credential file, so re-login alone would be
    // shadowed by the stale env value — the hint must say so.
    const msg = invalidApiKeyMessage("env", "log in to Batonlink again");
    expect(msg).toContain("BATONLINK_API_KEY");
    expect(msg.toLowerCase()).toMatch(/unset|update|overrides/);
    // Must NOT lead the user to a re-login that the env var would shadow.
    expect(msg).not.toContain("log in to Batonlink again");
  });
});
