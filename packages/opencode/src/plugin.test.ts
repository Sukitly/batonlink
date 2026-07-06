/**
 * Wire test: the plugin factory against a fake opencode SDK client and a fake
 * tool context. Covers tool registration, config-hook command injection,
 * session loading + projection through the tools, subagent root-walk,
 * lazy pairing, and key non-leakage.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FetchLike } from "@batonlink/core";
import type { Plugin } from "@opencode-ai/plugin";
import { describe, expect, it } from "vitest";
import { createBatonlinkPlugin } from "./plugin.js";
import type { OpencodeMessage, OpencodeSessionInfo } from "./project.js";

const MINTED_KEY = "blk_minted_SECRET_never_display";

function tmpXdg(): string {
  return mkdtempSync(join(tmpdir(), "blk-oc-plugin-"));
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** A fake opencode SDK client over in-memory sessions + messages (`{ data }` style). */
function fakeClient(
  sessions: Record<string, OpencodeSessionInfo>,
  messages: Record<string, OpencodeMessage[]>,
) {
  return {
    session: {
      get: async ({ path }: { path: { id: string } }) => ({
        data: sessions[path.id],
      }),
      messages: async ({ path }: { path: { id: string } }) => ({
        data: messages[path.id] ?? [],
      }),
    },
  };
}

function fakeContext(sessionID: string) {
  return {
    sessionID,
    messageID: "msg_x",
    agent: "build",
    directory: "/x",
    worktree: "/x",
    abort: new AbortController().signal,
    metadata: () => {},
    ask: async () => ({}),
  };
}

/** Build the hooks from the factory with injected side effects. */
async function build(
  overrides: Parameters<typeof createBatonlinkPlugin>[0],
  client: unknown,
) {
  const plugin: Plugin = createBatonlinkPlugin(overrides);
  return plugin({ client } as unknown as Parameters<Plugin>[0]);
}

// biome-ignore lint/suspicious/noExplicitAny: fake tool-context reaches the SDK-typed execute.
type AnyCtx = any;

const CONVERSATION: OpencodeMessage[] = [
  {
    info: { id: "m1", role: "user" },
    parts: [{ type: "text", text: "hello" }],
  },
  {
    info: { id: "m2", role: "assistant" },
    parts: [{ type: "text", text: "hi there" }],
  },
  {
    info: { id: "m3", role: "user" },
    parts: [{ type: "text", text: "please publish" }],
  },
];

describe("createBatonlinkPlugin — registration", () => {
  it("registers the four tools", async () => {
    const hooks = await build({ env: {} }, fakeClient({}, {}));
    expect(Object.keys(hooks.tool ?? {}).sort()).toEqual([
      "batonlink_login",
      "batonlink_logout",
      "list_messages",
      "publish_baton",
    ]);
  });

  it("injects the single publish command, carrying the sentinel", async () => {
    const hooks = await build({ env: {} }, fakeClient({}, {}));
    const config: { command?: Record<string, { template: string }> } = {};
    await hooks.config?.(config as never);
    expect(Object.keys(config.command ?? {}).sort()).toEqual(["batonlink"]);
    expect(config.command?.batonlink.template).toContain(
      "[[batonlink-publish-kickoff]]",
    );
  });

  it("preserves pre-existing commands", async () => {
    const hooks = await build({ env: {} }, fakeClient({}, {}));
    const config = { command: { existing: { template: "x" } } };
    await hooks.config?.(config as never);
    expect(config.command.existing).toEqual({ template: "x" });
  });
});

describe("createBatonlinkPlugin — list_messages", () => {
  it("loads the session and returns the navigation window", async () => {
    const client = fakeClient(
      { s1: { id: "s1", time: { created: 1783000000000 } } },
      { s1: CONVERSATION },
    );
    const hooks = await build({ env: {} }, client);
    const result = await hooks.tool?.list_messages.execute(
      {},
      fakeContext("s1") as AnyCtx,
    );
    const parsed = JSON.parse(result as string);
    expect(parsed.publishableEnd).toBe(2); // anchor excludes the trigger user msg
    expect(parsed.messages.map((m: { role: string }) => m.role)).toEqual([
      "user",
      "assistant",
    ]);
  });

  it("flags a batonlink_login round as publishNoise (auxiliaryNoiseTools wiring)", async () => {
    const loginRound: OpencodeMessage[] = [
      {
        info: { id: "m1", role: "user" },
        parts: [{ type: "text", text: "log me in" }],
      },
      {
        info: { id: "m2", role: "assistant" },
        parts: [
          {
            type: "tool",
            tool: "batonlink_login",
            callID: "c1",
            state: { status: "completed", input: {}, output: "ok" },
          },
        ],
      },
      {
        info: { id: "m3", role: "user" },
        parts: [{ type: "text", text: "publish this" }],
      },
    ];
    const client = fakeClient(
      { s1: { id: "s1", time: { created: 1783000000000 } } },
      { s1: loginRound },
    );
    const hooks = await build({ env: {} }, client);
    const result = await hooks.tool?.list_messages.execute(
      { includeTools: true },
      fakeContext("s1") as AnyCtx,
    );
    const parsed = JSON.parse(result as string);
    const loginRow = parsed.messages.find(
      (m: { gist?: string; publishNoise?: boolean; role: string }) =>
        m.role === "assistant" && m.publishNoise,
    );
    expect(loginRow?.publishNoise).toBe(true);
  });
});

describe("createBatonlinkPlugin — publish_baton", () => {
  function publishFetch(capture: {
    payload?: Record<string, unknown>;
  }): FetchLike {
    return async (url, init) => {
      const u = String(url);
      if (u.endsWith("/v1/batons")) {
        capture.payload = JSON.parse(String(init?.body));
        return json(201, {
          id: "b1",
          url: "https://batonlink.com/b/b1?code=c1",
          code: "c1",
        });
      }
      throw new Error(`unexpected url ${u}`);
    };
  }

  it("publishes with an env key, stamping harness and root session id", async () => {
    const capture: { payload?: Record<string, unknown> } = {};
    const client = fakeClient(
      { s1: { id: "s1", time: { created: 1783000000000 } } },
      { s1: CONVERSATION },
    );
    const hooks = await build(
      { env: { BATONLINK_API_KEY: "env-key" }, fetch: publishFetch(capture) },
      client,
    );
    const result = await hooks.tool?.publish_baton.execute(
      { title: "t", body: "b" },
      fakeContext("s1") as AnyCtx,
    );
    expect(result).toContain("https://batonlink.com/b/b1");
    const sessions = capture.payload?.sessions as Array<
      Record<string, unknown>
    >;
    expect(sessions[0].harness).toBe("opencode");
    expect(sessions[0].id).toBe("s1");
  });

  it("attaches https references to the wire payload and rejects a bad url", async () => {
    const capture: { payload?: Record<string, unknown> } = {};
    const client = fakeClient(
      { s1: { id: "s1", time: { created: 1783000000000 } } },
      { s1: CONVERSATION },
    );
    const hooks = await build(
      { env: { BATONLINK_API_KEY: "env-key" }, fetch: publishFetch(capture) },
      client,
    );
    await hooks.tool?.publish_baton.execute(
      {
        title: "t",
        body: "b",
        references: [
          { url: "https://example.com/pr/1", title: "PR 1" },
          { url: "https://example.com/issue/2" },
        ],
      },
      fakeContext("s1") as AnyCtx,
    );
    expect(capture.payload?.references).toEqual([
      { url: "https://example.com/pr/1", title: "PR 1" },
      { url: "https://example.com/issue/2" },
    ]);

    // A non-https url is rejected at the tool boundary, before any request.
    capture.payload = undefined;
    await expect(
      hooks.tool?.publish_baton.execute(
        { title: "t", body: "b", references: [{ url: "http://insecure" }] },
        fakeContext("s1") as AnyCtx,
      ),
    ).rejects.toThrow(/https/i);
    expect(capture.payload).toBeUndefined();
  });

  it("publishes the root session when a subagent's child session calls it", async () => {
    const capture: { payload?: Record<string, unknown> } = {};
    const client = fakeClient(
      {
        child: {
          id: "child",
          parentID: "root",
          time: { created: 1783000000001 },
        },
        root: { id: "root", time: { created: 1783000000000 } },
      },
      { root: CONVERSATION, child: [] },
    );
    const hooks = await build(
      { env: { BATONLINK_API_KEY: "env-key" }, fetch: publishFetch(capture) },
      client,
    );
    await hooks.tool?.publish_baton.execute(
      { title: "t", body: "b" },
      fakeContext("child") as AnyCtx,
    );
    const sessions = capture.payload?.sessions as Array<
      Record<string, unknown>
    >;
    expect(sessions[0].id).toBe("root");
  });

  it("lazily pairs when no key exists, then publishes without leaking the key", async () => {
    const capture: { payload?: Record<string, unknown> } = {};
    const fetch: FetchLike = async (url, init) => {
      const u = String(url);
      if (u.endsWith("/v1/device/code"))
        return json(200, {
          device_code: "dc",
          user_code: "WXYZ-1",
          verification_uri: "https://batonlink.com/device",
          verification_uri_complete: "https://batonlink.com/device?code=WXYZ-1",
          expires_in: 900,
          interval: 0,
        });
      if (u.endsWith("/v1/device/token"))
        return json(200, { access_token: MINTED_KEY, token_type: "bearer" });
      if (u.endsWith("/v1/batons")) {
        capture.payload = JSON.parse(String(init?.body));
        return json(201, {
          id: "b2",
          url: "https://batonlink.com/b/b2?code=c2",
          code: "c2",
        });
      }
      throw new Error(`unexpected url ${u}`);
    };
    const client = fakeClient(
      { s1: { id: "s1", time: { created: 1783000000000 } } },
      { s1: CONVERSATION },
    );
    const hooks = await build(
      {
        env: { XDG_CONFIG_HOME: tmpXdg() },
        fetch,
        sleep: async () => {},
        openBrowser: () => {},
      },
      client,
    );
    const result = await hooks.tool?.publish_baton.execute(
      { title: "t", body: "b" },
      fakeContext("s1") as AnyCtx,
    );
    expect(result).toContain("https://batonlink.com/b/b2");
    expect(result).not.toContain(MINTED_KEY);
  });

  it("surfaces an unreadable session as a tool error with zero requests", async () => {
    let fetches = 0;
    const fetch: FetchLike = async () => {
      fetches += 1;
      return json(500, {});
    };
    const client = fakeClient({}, {}); // session.get → undefined data
    const hooks = await build(
      { env: { BATONLINK_API_KEY: "env-key" }, fetch },
      client,
    );
    await expect(
      hooks.tool?.publish_baton.execute(
        { title: "t", body: "b" },
        fakeContext("missing") as AnyCtx,
      ),
    ).rejects.toThrow(/could not be read/);
    expect(fetches).toBe(0);
  });

  it("surfaces unreadable messages as a tool error with zero requests", async () => {
    let fetches = 0;
    const fetch: FetchLike = async () => {
      fetches += 1;
      return json(500, {});
    };
    // session.get resolves, but session.messages returns non-array (read error).
    const client = {
      session: {
        get: async () => ({
          data: { id: "s1", time: { created: 1783000000000 } },
        }),
        messages: async () => ({ data: undefined }),
      },
    };
    const hooks = await build(
      { env: { BATONLINK_API_KEY: "env-key" }, fetch },
      client,
    );
    await expect(
      hooks.tool?.publish_baton.execute(
        { title: "t", body: "b" },
        fakeContext("s1") as AnyCtx,
      ),
    ).rejects.toThrow(/messages could not be read/);
    expect(fetches).toBe(0);
  });

  it("surfaces an unreadable parent as a tool error, never publishing the child", async () => {
    let fetches = 0;
    const fetch: FetchLike = async () => {
      fetches += 1;
      return json(500, {});
    };
    // child declares a parent that cannot be read: must throw, not publish child.
    const client = fakeClient(
      { child: { id: "child", parentID: "root", time: { created: 1 } } },
      { child: CONVERSATION },
    );
    const hooks = await build(
      { env: { BATONLINK_API_KEY: "env-key" }, fetch },
      client,
    );
    await expect(
      hooks.tool?.publish_baton.execute(
        { title: "t", body: "b" },
        fakeContext("child") as AnyCtx,
      ),
    ).rejects.toThrow(/parent root which could not be read/);
    expect(fetches).toBe(0);
  });

  it("surfaces a missing creation time as a tool error with zero requests", async () => {
    let fetches = 0;
    const fetch: FetchLike = async () => {
      fetches += 1;
      return json(500, {});
    };
    const client = fakeClient(
      { s1: { id: "s1" } }, // no time.created
      { s1: CONVERSATION },
    );
    const hooks = await build(
      { env: { BATONLINK_API_KEY: "env-key" }, fetch },
      client,
    );
    await expect(
      hooks.tool?.publish_baton.execute(
        { title: "t", body: "b" },
        fakeContext("s1") as AnyCtx,
      ),
    ).rejects.toThrow(/creation time/);
    expect(fetches).toBe(0);
  });

  it("still lists a session with no creation time: navigation is not blocked", async () => {
    const client = fakeClient(
      { s1: { id: "s1" } }, // no time.created
      { s1: CONVERSATION },
    );
    const hooks = await build({ env: {} }, client);
    const result = await hooks.tool?.list_messages.execute(
      {},
      fakeContext("s1") as AnyCtx,
    );
    const parsed = JSON.parse(result as string);
    expect(parsed.messages.map((m: { role: string }) => m.role)).toEqual([
      "user",
      "assistant",
    ]);
  });
});

describe("createBatonlinkPlugin — login / logout", () => {
  it("logs in via the device flow without leaking the key", async () => {
    const fetch: FetchLike = async (url) => {
      const u = String(url);
      if (u.endsWith("/v1/device/code"))
        return json(200, {
          device_code: "dc",
          user_code: "WXYZ-2",
          verification_uri: "https://batonlink.com/device",
          verification_uri_complete: "https://batonlink.com/device?code=WXYZ-2",
          expires_in: 900,
          interval: 0,
        });
      if (u.endsWith("/v1/device/token"))
        return json(200, { access_token: MINTED_KEY, token_type: "bearer" });
      throw new Error(`unexpected url ${u}`);
    };
    const hooks = await build(
      {
        env: { XDG_CONFIG_HOME: tmpXdg() },
        fetch,
        sleep: async () => {},
        openBrowser: () => {},
      },
      fakeClient({}, {}),
    );
    const result = await hooks.tool?.batonlink_login.execute(
      {},
      fakeContext("s1") as AnyCtx,
    );
    expect(result).not.toContain(MINTED_KEY);
    expect(result?.toLowerCase()).toContain("complete");
  });

  it("logs out idempotently", async () => {
    const hooks = await build(
      { env: { XDG_CONFIG_HOME: mkdtempSync(join(tmpdir(), "blk-oc-lo-")) } },
      fakeClient({}, {}),
    );
    const result = await hooks.tool?.batonlink_logout.execute(
      {},
      fakeContext("s1") as AnyCtx,
    );
    expect(result?.toLowerCase()).toContain("no saved");
  });
});
