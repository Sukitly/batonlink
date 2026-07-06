/**
 * Full-link integration over the SDK's in-memory transport: registration,
 * happy paths, session
 * location failures with zero network, login terminal states, and the
 * key-non-leakage guardrail over every MCP-visible surface.
 */
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FetchLike } from "@batonlink/core";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { KICKOFF_SENTINEL } from "./kickoff.js";
import { createBatonlinkServer } from "./server.js";

const API_KEY = "blk_secret_key_do_not_leak";
const SESSION_ID = "019f261a-c9e9-7ce1-bad7-43e143cd1403";
// Primary channel: unconditional `threadId`; the turn-metadata blob is the
// fallback (see server.ts). Tests exercise both.
const META = { threadId: SESSION_ID };
const META_TURN_ONLY = { "x-codex-turn-metadata": { session_id: SESSION_ID } };

let home: string;
let env: Record<string, string | undefined>;

function plantRollout(lines: unknown[], id = SESSION_ID): string {
  const dir = join(home, "codex-home", "sessions", "2026", "07", "03");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `rollout-2026-07-03T11-51-57-${id}.jsonl`);
  writeFileSync(file, lines.map((l) => JSON.stringify(l)).join("\n"));
  return file;
}

const defaultRollout = [
  {
    type: "session_meta",
    payload: { id: SESSION_ID, timestamp: "2026-07-03T03:51:57.000Z" },
  },
  {
    type: "response_item",
    payload: {
      type: "message",
      role: "user",
      content: [{ type: "input_text", text: "ship the fix" }],
    },
  },
  {
    type: "event_msg",
    payload: { type: "user_message", message: "ship the fix" },
  },
  {
    type: "response_item",
    payload: {
      type: "message",
      role: "assistant",
      content: [{ type: "output_text", text: "done, tests green" }],
    },
  },
  {
    type: "response_item",
    payload: {
      type: "message",
      role: "user",
      content: [
        { type: "input_text", text: `<skill>${KICKOFF_SENTINEL}</skill>` },
      ],
    },
  },
];

interface FetchCall {
  url: string;
  init: { method?: string; headers?: Record<string, string>; body?: string };
}

function fakeFetch(
  handler: (
    url: string,
    init: FetchCall["init"],
  ) => {
    status: number;
    body: unknown;
  },
): { fetch: FetchLike; calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  const fetch = (async (url: string, init: FetchCall["init"] = {}) => {
    calls.push({ url, init });
    const { status, body } = handler(url, init);
    return {
      status,
      ok: status >= 200 && status < 300,
      headers: { get: () => null },
      text: async () => JSON.stringify(body),
    };
  }) as unknown as FetchLike;
  return { fetch, calls };
}

async function connect(deps: Parameters<typeof createBatonlinkServer>[0]) {
  const server = createBatonlinkServer(deps);
  const client = new Client({ name: "test-client", version: "0.0.0" });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);
  return client;
}

function callTool(
  client: Client,
  name: string,
  args: Record<string, unknown> = {},
  meta: Record<string, unknown> | null = META,
) {
  return client.request(
    {
      method: "tools/call",
      params: { name, arguments: args, ...(meta ? { _meta: meta } : {}) },
    },
    CallToolResultSchema,
  );
}

function resultText(result: { content: unknown }): string {
  return (result.content as { type: string; text: string }[])
    .map((c) => c.text)
    .join("\n");
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "blk-server-"));
  env = {
    CODEX_HOME: join(home, "codex-home"),
    XDG_CONFIG_HOME: join(home, "config"),
    BATONLINK_BASE_URL: "https://svc.test",
  };
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

describe("registration", () => {
  it("lists the four tools", async () => {
    const client = await connect({ env });
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "list_messages",
      "login",
      "logout",
      "publish_baton",
    ]);
  });
});

describe("list_messages", () => {
  it("lists the calling session's rollout with anchor and noise semantics", async () => {
    plantRollout(defaultRollout);
    const client = await connect({ env });
    const result = await callTool(client, "list_messages");
    expect(result.isError).toBeFalsy();
    const parsed = JSON.parse(resultText(result));
    expect(parsed.total).toBe(2);
    // The kickoff is the trigger: both prior messages stay publishable.
    expect(parsed.publishableEnd).toBe(2);
    expect(parsed.messages.map((m: { index: number }) => m.index)).toEqual([
      1, 2,
    ]);
  });

  it("accepts the turn-metadata fallback when threadId is absent", async () => {
    plantRollout(defaultRollout);
    const client = await connect({ env });
    const result = await callTool(client, "list_messages", {}, META_TURN_ONLY);
    expect(result.isError).toBeFalsy();
    expect(JSON.parse(resultText(result)).total).toBe(2);
  });

  it("fails with zero requests when _meta is missing", async () => {
    plantRollout(defaultRollout);
    const { fetch, calls } = fakeFetch(() => ({ status: 500, body: {} }));
    const client = await connect({ env, fetch });
    const result = await callTool(client, "list_messages", {}, null);
    expect(result.isError).toBe(true);
    expect(resultText(result)).toContain("incompatible");
    expect(calls).toHaveLength(0);
  });

  it("fails with the searched root when the rollout file is missing", async () => {
    const client = await connect({ env });
    const result = await callTool(client, "list_messages");
    expect(result.isError).toBe(true);
    expect(resultText(result)).toContain(SESSION_ID);
    expect(resultText(result)).toContain("CODEX_HOME");
  });

  it("surfaces the real read failure without degradation", async () => {
    if (typeof process.getuid === "function" && process.getuid() === 0) {
      return; // chmod 000 does not block root; skip under root runners
    }
    const file = plantRollout(defaultRollout);
    chmodSync(file, 0o000);
    const client = await connect({ env });
    const result = await callTool(client, "list_messages");
    expect(result.isError).toBe(true);
    expect(resultText(result)).toContain("permission denied");
  });
});

describe("publish_baton", () => {
  it("publishes the session and returns the baton URL", async () => {
    plantRollout(defaultRollout);
    const { fetch, calls } = fakeFetch(() => ({
      status: 201,
      body: { id: "b1", url: "https://batonlink.com/b/b1?code=c", code: "c" },
    }));
    const client = await connect({
      env: { ...env, BATONLINK_API_KEY: API_KEY },
      fetch,
    });
    const result = await callTool(client, "publish_baton", {
      title: "t",
      body: "b",
    });
    expect(result.isError).toBeFalsy();
    expect(resultText(result)).toBe(
      "Published baton: https://batonlink.com/b/b1?code=c",
    );
    expect(calls).toHaveLength(1);
    const payload = JSON.parse(calls[0].init.body ?? "{}");
    expect(payload.sessions[0].harness).toBe("codex");
    expect(payload.sessions[0].id).toBe(SESSION_ID);
    expect(payload.sessions[0].createdAt).toBe("2026-07-03T03:51:57.000Z");
    expect(payload.sessions[0].entries).toHaveLength(2);
  });

  it("lazily pairs on a missing key and publishes in the same call", async () => {
    plantRollout(defaultRollout);
    const opened: string[] = [];
    const { fetch, calls } = fakeFetch((url) => {
      if (url.endsWith("/v1/device/code")) {
        return {
          status: 200,
          body: {
            device_code: "dev_secret",
            user_code: "ABCD-1234",
            verification_uri: "https://svc.test/device",
            verification_uri_complete:
              "https://svc.test/device?user_code=ABCD-1234",
            expires_in: 900,
            interval: 0,
          },
        };
      }
      if (url.endsWith("/v1/device/token")) {
        return {
          status: 200,
          body: { access_token: API_KEY, token_type: "bearer" },
        };
      }
      return {
        status: 201,
        body: { id: "b1", url: "https://batonlink.com/b/b1?code=c", code: "c" },
      };
    });
    const client = await connect({
      env,
      fetch,
      sleep: async () => {},
      openBrowser: (url) => opened.push(url),
    });
    const result = await callTool(client, "publish_baton", {
      title: "t",
      body: "b",
    });
    expect(result.isError).toBeFalsy();
    expect(resultText(result)).toBe(
      "Published baton: https://batonlink.com/b/b1?code=c",
    );
    // Device flow ran in place: browser prefill + key persisted + publish.
    expect(opened).toEqual(["https://svc.test/device?user_code=ABCD-1234"]);
    const credentials = readFileSync(
      join(env.XDG_CONFIG_HOME as string, "batonlink", "credentials.json"),
      "utf8",
    );
    expect(credentials).toContain(API_KEY);
    // The publish request itself went out exactly once, authorized.
    const publishCalls = calls.filter((c) => c.url.endsWith("/v1/batons"));
    expect(publishCalls).toHaveLength(1);
    // Red line: no secret on the tool surface.
    expect(resultText(result)).not.toContain(API_KEY);
    expect(resultText(result)).not.toContain("dev_secret");
  });

  it("reports a denied pairing without publishing (failure path)", async () => {
    plantRollout(defaultRollout);
    const { fetch, calls } = fakeFetch((url) => {
      if (url.endsWith("/v1/device/code")) {
        return {
          status: 200,
          body: {
            device_code: "dev_secret",
            user_code: "ABCD-1234",
            verification_uri: "https://svc.test/device",
            verification_uri_complete:
              "https://svc.test/device?user_code=ABCD-1234",
            expires_in: 900,
            interval: 0,
          },
        };
      }
      if (url.endsWith("/v1/device/token")) {
        return { status: 400, body: { error: "access_denied" } };
      }
      return { status: 201, body: {} };
    });
    const client = await connect({
      env,
      fetch,
      sleep: async () => {},
      openBrowser: () => {},
    });
    const result = await callTool(client, "publish_baton", {
      title: "t",
      body: "b",
    });
    expect(result.isError).toBe(true);
    expect(calls.filter((c) => c.url.endsWith("/v1/batons"))).toHaveLength(0);
  });

  it("runs no pairing side effect when local validation fails first", async () => {
    // No rollout planted: session location fails before any device request.
    const opened: string[] = [];
    const { fetch, calls } = fakeFetch(() => ({ status: 200, body: {} }));
    const client = await connect({
      env,
      fetch,
      openBrowser: (url) => opened.push(url),
    });
    const result = await callTool(client, "publish_baton", {
      title: "t",
      body: "b",
    });
    expect(result.isError).toBe(true);
    expect(opened).toHaveLength(0);
    expect(calls).toHaveLength(0);
  });

  it("maps a 401 to the key-source-specific re-login remedy", async () => {
    plantRollout(defaultRollout);
    const { fetch } = fakeFetch(() => ({ status: 401, body: {} }));
    const client = await connect({
      env: { ...env, BATONLINK_API_KEY: API_KEY },
      fetch: fetch,
    });
    const result = await callTool(client, "publish_baton", {
      title: "t",
      body: "b",
    });
    expect(result.isError).toBe(true);
    expect(resultText(result)).toContain("BATONLINK_API_KEY");
    expect(resultText(result)).not.toContain(API_KEY);
  });

  it("surfaces EmptyContentError when the selection filters to nothing", async () => {
    plantRollout([
      {
        type: "session_meta",
        payload: { id: SESSION_ID, timestamp: "2026-07-03T03:51:57.000Z" },
      },
      {
        type: "response_item",
        payload: {
          type: "message",
          role: "user",
          content: [
            { type: "input_text", text: `<skill>${KICKOFF_SENTINEL}</skill>` },
          ],
        },
      },
    ]);
    const { fetch, calls } = fakeFetch(() => ({ status: 201, body: {} }));
    const client = await connect({
      env: { ...env, BATONLINK_API_KEY: API_KEY },
      fetch,
    });
    const result = await callTool(client, "publish_baton", {
      title: "t",
      body: "b",
    });
    expect(result.isError).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it("refuses to publish when the rollout carries no creation time (never fabricates)", async () => {
    // No session_meta → no createdAt. The client must not invent "now".
    plantRollout([
      {
        type: "response_item",
        payload: {
          type: "message",
          role: "user",
          content: [{ type: "input_text", text: "ship it" }],
        },
      },
    ]);
    const { fetch, calls } = fakeFetch(() => ({ status: 201, body: {} }));
    const client = await connect({
      env: { ...env, BATONLINK_API_KEY: API_KEY },
      fetch,
    });
    const result = await callTool(client, "publish_baton", {
      title: "t",
      body: "b",
    });
    expect(result.isError).toBe(true);
    expect(resultText(result).toLowerCase()).toContain("creation time");
    expect(calls).toHaveLength(0);
  });

  it("still lists a rollout with no creation time: navigation is not blocked by the publish precondition", async () => {
    plantRollout([
      {
        type: "response_item",
        payload: {
          type: "message",
          role: "user",
          content: [{ type: "input_text", text: "ship it" }],
        },
      },
    ]);
    const client = await connect({
      env: { ...env, BATONLINK_API_KEY: API_KEY },
    });
    const result = await callTool(client, "list_messages");
    expect(result.isError ?? false).toBe(false);
  });

  it("validates arguments at the boundary", async () => {
    plantRollout(defaultRollout);
    const client = await connect({
      env: { ...env, BATONLINK_API_KEY: API_KEY },
    });
    const result = await callTool(client, "publish_baton", {
      title: "t",
      body: "b",
      ranges: [{ start: 1 }],
    });
    expect(result.isError).toBe(true);
    expect(resultText(result)).toContain("start");
  });
});

describe("login / logout", () => {
  const deviceHandler = (url: string) => {
    if (url.endsWith("/v1/device/code")) {
      return {
        status: 200,
        body: {
          device_code: "dev_secret",
          user_code: "ABCD-1234",
          verification_uri: "https://svc.test/device",
          verification_uri_complete:
            "https://svc.test/device?user_code=ABCD-1234",
          expires_in: 900,
          interval: 0,
        },
      };
    }
    if (url.endsWith("/v1/device/token")) {
      return {
        status: 200,
        body: { access_token: API_KEY, token_type: "bearer" },
      };
    }
    return { status: 404, body: {} };
  };

  it("runs the device flow in-process: browser prefill, key to disk, no echo", async () => {
    const opened: string[] = [];
    const { fetch } = fakeFetch(deviceHandler);
    const client = await connect({
      env,
      fetch,
      sleep: async () => {},
      openBrowser: (url) => opened.push(url),
    });
    const result = await callTool(client, "login");
    expect(result.isError).toBeFalsy();
    expect(resultText(result)).toBe("Batonlink login complete: API key saved.");
    expect(opened).toEqual(["https://svc.test/device?user_code=ABCD-1234"]);
    const credentials = readFileSync(
      join(env.XDG_CONFIG_HOME as string, "batonlink", "credentials.json"),
      "utf8",
    );
    expect(credentials).toContain(API_KEY);
    // Red line: neither the key nor the polling secret reach the surface.
    expect(resultText(result)).not.toContain(API_KEY);
    expect(resultText(result)).not.toContain("dev_secret");
  });

  it("reports login failure with the retry hint and the pairing fallback", async () => {
    const { fetch } = fakeFetch((url) =>
      url.endsWith("/v1/device/code")
        ? deviceHandler(url)
        : { status: 400, body: { error: "expired_token" } },
    );
    const client = await connect({
      env,
      fetch,
      sleep: async () => {},
      openBrowser: () => {},
    });
    const result = await callTool(client, "login");
    expect(result.isError).toBe(true);
    expect(resultText(result)).toContain("login tool again");
    expect(resultText(result)).toContain("ABCD-1234");
    expect(resultText(result)).not.toContain("dev_secret");
  });

  it("logout removes the credential once, then reports the no-op", async () => {
    const configDir = join(env.XDG_CONFIG_HOME as string, "batonlink");
    mkdirSync(configDir, { recursive: true });
    writeFileSync(
      join(configDir, "credentials.json"),
      `{"apiKey":"${API_KEY}"}`,
    );
    const client = await connect({ env });
    const first = await callTool(client, "logout");
    expect(resultText(first)).toBe("Logged out: Batonlink API key removed.");
    const second = await callTool(client, "logout");
    expect(resultText(second)).toBe("No saved Batonlink API key.");
  });
});
