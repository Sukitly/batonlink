import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PUBLISH_PLAYBOOK } from "@batonlink/core";
import { readCredential, writeCredential } from "@batonlink/node";
import type {
  ExtensionAPI,
  SessionEntry,
} from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, vi } from "vitest";
import createExtension from "./index.js";
import { KICKOFF_CUSTOM_TYPE } from "./kickoff.js";

const extensionPkg = createRequire(import.meta.url)("../package.json") as {
  name: string;
  version: string;
};

// biome-ignore lint/suspicious/noExplicitAny: test doubles for pi runtime objects
type Any = any;

interface Harness {
  tools: Record<string, Any>;
  commands: Record<string, Any>;
  sent: Array<{ message: Any; options?: unknown }>;
  sentUser: Array<{ content: string; options?: unknown }>;
}

function load(overrides?: { openBrowser?: (url: string) => void }): Harness {
  const tools: Record<string, Any> = {};
  const commands: Record<string, Any> = {};
  const sent: Harness["sent"] = [];
  const sentUser: Harness["sentUser"] = [];
  const pi = {
    registerTool: (d: Any) => {
      tools[d.name] = d;
    },
    registerCommand: (name: string, opts: Any) => {
      commands[name] = { name, ...opts };
    },
    sendMessage: (message: Any, options?: unknown) => {
      sent.push({ message, options });
    },
    sendUserMessage: (content: string, options?: unknown) => {
      sentUser.push({ content, options });
    },
  } as unknown as ExtensionAPI;
  createExtension(pi, overrides);
  return { tools, commands, sent, sentUser };
}

const wireAuth = (interval: number) => ({
  device_code: "dc-secret",
  user_code: "ABCD-EFGH",
  verification_uri: "https://app.batonlink.com/device",
  verification_uri_complete:
    "https://app.batonlink.com/device?user_code=ABCD-EFGH",
  expires_in: 900,
  interval,
});

/** Scripted global fetch for the device + publish endpoints; records requests. */
function scriptFetch(
  responses: Array<{
    status: number;
    body: unknown;
    headers?: Record<string, string>;
  }>,
) {
  const calls: Array<{
    url: string;
    body: string;
    headers: Record<string, string>;
  }> = [];
  vi.stubGlobal(
    "fetch",
    async (
      url: string,
      init: { body: string; headers: Record<string, string> },
    ) => {
      calls.push({ url, body: init.body, headers: init.headers });
      const next = responses.shift();
      if (!next) throw new Error("scripted fetch exhausted");
      return {
        status: next.status,
        text: async () => JSON.stringify(next.body),
        headers: {
          get: (name: string) => next.headers?.[name.toLowerCase()] ?? null,
        },
      };
    },
  );
  return calls;
}

/** A tool-execution context: session accessors plus the notify UI surface. */
function toolCtx(
  branch: unknown[] = [],
  session: { id?: string; header?: unknown } = {},
  opts: { hasUI?: boolean } = {},
) {
  const id = session.id ?? "sess-test";
  const header =
    "header" in session
      ? session.header
      : {
          type: "session",
          id,
          timestamp: "2026-07-01T00:00:00.000Z",
          cwd: "/",
        };
  const notifications: Array<{ text: string; level?: string }> = [];
  return {
    hasUI: opts.hasUI ?? true,
    ui: {
      notify: (text: string, level?: string) => {
        notifications.push({ text, level });
      },
    },
    sessionManager: {
      getBranch: () => branch,
      getSessionId: () => id,
      getHeader: () => header,
    },
    notifications,
  } as Any;
}

/** A command-execution context (the /batonlink publish trigger). */
function cmdCtx() {
  return { isIdle: () => true } as Any;
}

function userEntry(content: string) {
  return {
    type: "message",
    id: `u${content}`,
    parentId: null,
    timestamp: "t",
    message: { role: "user", content, timestamp: 1 },
  };
}

function asstEntry(text: string, tool?: { id: string; name: string }) {
  const content: Any[] = [];
  if (text) content.push({ type: "text", text });
  if (tool)
    content.push({
      type: "toolCall",
      id: tool.id,
      name: tool.name,
      arguments: {},
    });
  return {
    type: "message",
    id: `a${text}${tool?.name ?? ""}`,
    parentId: null,
    timestamp: "t",
    message: { role: "assistant", content, timestamp: 1 },
  };
}

function toolResultEntry(id: string, name: string, text: string) {
  return {
    type: "message",
    id: `r${id}`,
    parentId: null,
    timestamp: "t",
    message: {
      role: "toolResult",
      toolCallId: id,
      toolName: name,
      content: [{ type: "text", text }],
      isError: false,
      timestamp: 1,
    },
  };
}

let kickoffSeq = 0;
/** The real persisted shape: a `custom_message` entry, fields at top level. */
function kickoffEntry(content = PUBLISH_PLAYBOOK) {
  return {
    type: "custom_message",
    id: `k${kickoffSeq++}`,
    parentId: null,
    timestamp: "t",
    customType: KICKOFF_CUSTOM_TYPE,
    content,
    display: true,
  } satisfies SessionEntry;
}

let configDir: string;
function credPath() {
  return join(configDir, "batonlink", "credentials.json");
}

beforeEach(() => {
  configDir = mkdtempSync(join(tmpdir(), "batonlink-xdg-"));
  vi.stubEnv("XDG_CONFIG_HOME", configDir);
  vi.stubEnv("BATONLINK_API_KEY", ""); // clear any ambient key
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(configDir, { recursive: true, force: true });
});

describe("registration", () => {
  it("registers four tools and one publish command", () => {
    const { tools, commands } = load();
    expect(Object.keys(tools).sort()).toEqual([
      "batonlink_login",
      "batonlink_logout",
      "list_messages",
      "publish_baton",
    ]);
    expect(Object.keys(commands).sort()).toEqual(["batonlink"]);
  });

  it("exposes ranges as object arrays, not JSON-Schema tuple arrays", () => {
    const { tools } = load();
    const schema = tools.publish_baton.parameters.properties.ranges;
    expect(schema.type).toBe("array");
    expect(schema.items.type).toBe("object");
    expect(schema.items.properties).toMatchObject({
      start: { type: "integer" },
      end: { type: "integer" },
    });
    expect(schema.items.required).toEqual(["start", "end"]);
    expect(JSON.stringify(schema)).not.toContain("additionalItems");
    expect(Array.isArray(schema.items.items)).toBe(false);
  });
});

describe("list_messages tool (windowed)", () => {
  it("returns a window ending before the current publish turn", async () => {
    const { tools } = load();
    const res = await tools.list_messages.execute(
      "id",
      {},
      undefined,
      undefined,
      toolCtx([userEntry("keep"), userEntry("publish")]),
    );
    expect(res.details).toMatchObject({
      total: 2,
      publishableEnd: 1,
      window: { from: 1, to: 1 },
      hasEarlier: false,
      messages: [{ index: 1, role: "user", gist: "keep" }],
    });
    expect(JSON.parse(res.content[0].text)).toEqual(res.details);
  });

  it("hides tool rows by default and expands them with includeTools (index stable)", async () => {
    const { tools } = load();
    const branch = [
      userEntry("task"),
      asstEntry("look", { id: "c", name: "read" }),
      toolResultEntry("c", "read", "file"),
      asstEntry("done"),
      userEntry("publish"),
      asstEntry("", { id: "d", name: "list_messages" }),
    ];
    const ctx = () => toolCtx(branch);
    const compact = (
      await tools.list_messages.execute("id", {}, undefined, undefined, ctx())
    ).details;
    const full = (
      await tools.list_messages.execute(
        "id",
        { includeTools: true },
        undefined,
        undefined,
        ctx(),
      )
    ).details;
    expect(compact.publishableEnd).toBe(4);
    expect(compact.messages.map((m: Any) => m.index)).toEqual([1, 2, 4]);
    expect(full.messages.map((m: Any) => m.index)).toEqual([1, 2, 3, 4]);
  });

  it("flags rows from earlier publish rounds with publishNoise: true", async () => {
    const { tools } = load();
    const branch = [
      userEntry("real work"),
      kickoffEntry(), // first round
      asstEntry("Published baton: https://batonlink.com/b/old"),
      userEntry("more work"),
      kickoffEntry(), // current round
      asstEntry("", { id: "d", name: "list_messages" }),
    ];
    const res = await tools.list_messages.execute(
      "id",
      {},
      undefined,
      undefined,
      toolCtx(branch),
    );
    expect(res.details.messages).toEqual([
      { index: 1, role: "user", gist: "real work" },
      {
        index: 2,
        role: "assistant",
        gist: "Published baton: https://batonlink.com/b/old",
        publishNoise: true,
      },
      { index: 3, role: "user", gist: "more work" },
    ]);
  });
});

describe("/batonlink command", () => {
  it("injects the playbook as a kickoff custom message (never a user message)", async () => {
    const h = load();
    await h.commands.batonlink.handler("the auth design discussion", cmdCtx());
    expect(h.sentUser).toHaveLength(0); // must not enter the transcript as user
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0].message.customType).toBe(KICKOFF_CUSTOM_TYPE);
    expect(h.sent[0].message.display).toBe(true);
    expect(h.sent[0].message.content).toContain("the auth design discussion");
    expect(h.sent[0].message.content).toContain("list_messages");
    expect(h.sent[0].message.content).toContain("publish_baton");
    expect(h.sent[0].options).toMatchObject({ triggerTurn: true });
  });

  it("queues as a follow-up when the agent is busy", async () => {
    const h = load();
    const ctx = cmdCtx();
    ctx.isIdle = () => false;
    await h.commands.batonlink.handler("", ctx);
    expect(h.sent[0].options).toMatchObject({
      deliverAs: "followUp",
      triggerTurn: true,
    });
  });
});

describe("batonlink_login tool (device flow)", () => {
  const stubBase = () =>
    vi.stubEnv("BATONLINK_BASE_URL", "https://example.test");

  async function runLogin(h: Harness, ctx = toolCtx()) {
    return h.tools.batonlink_login
      .execute("id", {}, undefined, undefined, ctx)
      .then((r: Any) => ({ ctx, result: r, error: null as Error | null }))
      .catch((e: Error) => ({ ctx, result: null, error: e }));
  }

  it("runs the device flow end to end: presents the pairing, opens the browser, saves the key", async () => {
    const opened: string[] = [];
    const h = load({ openBrowser: (url) => opened.push(url) });
    stubBase();
    const calls = scriptFetch([
      { status: 200, body: wireAuth(0) },
      { status: 400, body: { error: "authorization_pending" } },
      {
        status: 200,
        body: { access_token: "key-minted", token_type: "bearer" },
      },
    ]);
    const { ctx, error } = await runLogin(h);

    expect(error).toBeNull();
    expect(readCredential(credPath())).toBe("key-minted");
    expect(calls.map((c) => c.url)).toEqual([
      "https://example.test/v1/device/code",
      "https://example.test/v1/device/token",
      "https://example.test/v1/device/token",
    ]);
    expect(JSON.parse(calls[0].body).device_name).toMatch(/^pi @ /);
    expect(calls[0].headers["User-Agent"]).toMatch(/^batonlink-pi\//);
    expect(opened).toEqual([
      "https://app.batonlink.com/device?user_code=ABCD-EFGH",
    ]);
    // The pairing reaches the user; the secrets never reach the UI surface.
    const surface = JSON.stringify(ctx.notifications);
    expect(surface).toContain("ABCD-EFGH");
    expect(surface).toContain("https://app.batonlink.com/device");
    expect(surface).not.toContain("key-minted");
    expect(surface).not.toContain("dc-secret");
  });

  it("reports a dashboard denial as a tool error without writing", async () => {
    const h = load({ openBrowser: () => {} });
    stubBase();
    scriptFetch([
      { status: 200, body: wireAuth(0) },
      { status: 400, body: { error: "access_denied" } },
    ]);
    const { error } = await runLogin(h);
    expect(existsSync(credPath())).toBe(false);
    expect(error?.message).toContain("denied");
  });

  it("points an expired code back at logging in again", async () => {
    const h = load({ openBrowser: () => {} });
    stubBase();
    scriptFetch([
      { status: 200, body: wireAuth(0) },
      { status: 400, body: { error: "expired_token" } },
    ]);
    const { error } = await runLogin(h);
    expect(error?.message).toContain("log in to Batonlink again");
  });

  it("reports rate limiting on the code request with the retry hint", async () => {
    const h = load({ openBrowser: () => {} });
    stubBase();
    scriptFetch([
      {
        status: 429,
        body: { error: "rate_limited" },
        headers: { "retry-after": "60" },
      },
    ]);
    const { error } = await runLogin(h);
    expect(existsSync(credPath())).toBe(false);
    expect(error?.message).toContain("60");
  });

  it("reports a credential write failure as a tool error", async () => {
    const h = load({ openBrowser: () => {} });
    stubBase();
    scriptFetch([
      { status: 200, body: wireAuth(0) },
      { status: 200, body: { access_token: "k", token_type: "bearer" } },
    ]);
    // A file where the credential *directory* should be makes mkdir fail.
    writeFileSync(join(configDir, "batonlink"), "in the way");
    const { error } = await runLogin(h);
    expect(error).not.toBeNull();
  });
});

describe("batonlink_logout tool", () => {
  it("removes the credential idempotently", async () => {
    const h = load();
    writeCredential(credPath(), "key-abc");
    await h.tools.batonlink_logout.execute("id", {}, undefined, undefined, {});
    expect(existsSync(credPath())).toBe(false);
    // idempotent: a second logout with no file does not throw.
    await h.tools.batonlink_logout.execute("id", {}, undefined, undefined, {});
  });

  it('reports a delete failure as a tool error, never as "not logged in"', async () => {
    const h = load();
    mkdirSync(credPath(), { recursive: true }); // undeletable without recursive
    const err = await h.tools.batonlink_logout
      .execute("id", {}, undefined, undefined, {})
      .catch((e: Error) => e);
    expect((err as Error).message).toContain("Could not remove");
    expect((err as Error).message).not.toContain("No saved");
  });
});

describe("publish_baton", () => {
  it("uses a stored key when env is unset and posts the baton", async () => {
    const h = load();
    writeCredential(credPath(), "key-stored");
    vi.stubEnv("BATONLINK_BASE_URL", "https://example.test");
    const calls: Array<{
      url: string;
      init: { headers: Record<string, string>; body: string };
    }> = [];
    vi.stubGlobal(
      "fetch",
      async (
        url: string,
        init: { headers: Record<string, string>; body: string },
      ) => {
        calls.push({ url, init });
        return {
          status: 201,
          text: async () =>
            JSON.stringify({
              id: "h",
              url: "https://batonlink.com/b/h?code=c",
              code: "c",
            }),
        };
      },
    );

    const res = await h.tools.publish_baton.execute(
      "id",
      { title: "ship", body: "## brief", ranges: [{ start: 1, end: 1 }] },
      undefined,
      undefined,
      toolCtx([userEntry("keep"), userEntry("publish")]),
    );

    expect(res.content).toEqual([
      {
        type: "text",
        text: "Published baton: https://batonlink.com/b/h?code=c",
      },
    ]);
    expect(calls[0].url).toBe("https://example.test/v1/batons");
    expect(calls[0].init.headers.Authorization).toBe("Bearer key-stored");
    expect(calls[0].init.headers["User-Agent"]).toMatch(/^batonlink-pi\//);
    // Key-leak guard: the key travels only in the Authorization header.
    expect(calls[0].init.body).not.toContain("key-stored");
    expect(JSON.stringify(res)).not.toContain("key-stored");
    const payload = JSON.parse(calls[0].init.body);
    expect(payload.title).toBe("ship");
    expect(payload.client).toEqual({
      name: extensionPkg.name,
      version: extensionPkg.version,
    });
    // Session identity is pi's own, not fabricated per publish: two
    // publishes of the same session must correlate server-side.
    expect(payload.sessions[0].id).toBe("sess-test");
    expect(payload.sessions[0].createdAt).toBe("2026-07-01T00:00:00.000Z");
    expect(payload.sessions[0].entries).toHaveLength(1);
    expect(payload.sessions[0].entries[0].message.content).toBe("keep");
  });

  it("never publishes a batonlink_login tool round (tool content is dropped)", async () => {
    const h = load();
    writeCredential(credPath(), "key");
    vi.stubEnv("BATONLINK_BASE_URL", "https://example.test");
    const bodies: string[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => {
      bodies.push(init.body);
      return {
        status: 201,
        text: async () => JSON.stringify({ id: "h", url: "u", code: "c" }),
      };
    });

    const branch = [
      userEntry("keep"),
      asstEntry("", { id: "l", name: "batonlink_login" }),
      toolResultEntry("l", "batonlink_login", "Logged in to Batonlink."),
      userEntry("more"),
      userEntry("publish"),
      asstEntry("", { id: "d", name: "list_messages" }),
    ];
    await h.tools.publish_baton.execute(
      "id",
      { title: "t", body: "b" },
      undefined,
      undefined,
      toolCtx(branch),
    );

    const texts = JSON.parse(bodies[0]).sessions[0].entries.map((e: Any) =>
      typeof e.message.content === "string"
        ? e.message.content
        : e.message.content.map((b: Any) => b.text).join(""),
    );
    // The login round is tool content: the MVP filter drops it from the baton.
    expect(texts).toEqual(["keep", "more"]);
    expect(bodies[0]).not.toContain("Logged in to Batonlink");
  });

  it("lazy-pairs on first publish: runs the device flow, then posts the baton", async () => {
    const opened: string[] = [];
    const h = load({ openBrowser: (url) => opened.push(url) });
    vi.stubEnv("BATONLINK_BASE_URL", "https://example.test");
    const calls = scriptFetch([
      { status: 200, body: wireAuth(0) }, // device code
      {
        status: 200,
        body: { access_token: "key-minted", token_type: "bearer" },
      }, // token
      {
        status: 201,
        body: { id: "h", url: "https://batonlink.com/b/h", code: "c" },
      }, // baton
    ]);
    const ctx = toolCtx([userEntry("keep"), userEntry("publish")]);
    const res = await h.tools.publish_baton.execute(
      "id",
      { title: "t", body: "b", ranges: [{ start: 1, end: 1 }] },
      undefined,
      undefined,
      ctx,
    );

    expect(readCredential(credPath())).toBe("key-minted");
    expect(res.content[0].text).toBe(
      "Published baton: https://batonlink.com/b/h",
    );
    expect(calls.map((c) => c.url)).toEqual([
      "https://example.test/v1/device/code",
      "https://example.test/v1/device/token",
      "https://example.test/v1/batons",
    ]);
    expect(opened).toEqual([
      "https://app.batonlink.com/device?user_code=ABCD-EFGH",
    ]);
    const surface = JSON.stringify(ctx.notifications);
    expect(surface).toContain("ABCD-EFGH"); // pairing shown
    expect(surface).not.toContain("key-minted"); // secret never surfaced
    // Key-leak guard on the publish request.
    const batonCall = calls[2];
    expect(batonCall.headers.Authorization).toBe("Bearer key-minted");
    expect(batonCall.body).not.toContain("key-minted");
  });

  it("refuses to publish an ephemeral session with no header (never fabricates createdAt)", async () => {
    const h = load();
    writeCredential(credPath(), "key");
    vi.stubEnv("BATONLINK_BASE_URL", "https://example.test");
    const calls: unknown[] = [];
    vi.stubGlobal("fetch", async (...args: unknown[]) => {
      calls.push(args);
      return { status: 201, text: async () => "{}" };
    });

    const err = await h.tools.publish_baton
      .execute(
        "id",
        { title: "t", body: "b", ranges: [{ start: 1, end: 1 }] },
        undefined,
        undefined,
        toolCtx([userEntry("keep"), userEntry("publish")], {
          id: "sess-ephemeral",
          header: null,
        }),
      )
      .catch((e: Error) => e);
    expect((err as Error).message).toContain("creation time");
    expect(calls).toHaveLength(0);
  });

  it("omitting ranges publishes up to publishableEnd, excluding the current turn", async () => {
    const h = load();
    writeCredential(credPath(), "key");
    vi.stubEnv("BATONLINK_BASE_URL", "https://example.test");
    const bodies: string[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => {
      bodies.push(init.body);
      return {
        status: 201,
        text: async () => JSON.stringify({ id: "h", url: "u", code: "c" }),
      };
    });

    const branch = [
      userEntry("keep"),
      asstEntry("reply"),
      userEntry("publish"),
      asstEntry("", { id: "d", name: "list_messages" }),
    ];
    await h.tools.publish_baton.execute(
      "id",
      { title: "t", body: "b" },
      undefined,
      undefined,
      toolCtx(branch),
    );

    const payload = JSON.parse(bodies[0]);
    const texts = payload.sessions[0].entries.map((e: Any) =>
      typeof e.message.content === "string"
        ? e.message.content
        : e.message.content.map((b: Any) => b.text).join(""),
    );
    expect(texts).toEqual(["keep", "reply"]); // excludes the "publish" turn
  });

  it("never publishes playbook text or earlier publish rounds by default", async () => {
    const h = load();
    writeCredential(credPath(), "key");
    vi.stubEnv("BATONLINK_BASE_URL", "https://example.test");
    const bodies: string[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => {
      bodies.push(init.body);
      return {
        status: 201,
        text: async () => JSON.stringify({ id: "h", url: "u", code: "c" }),
      };
    });

    const branch = [
      userEntry("real work"),
      kickoffEntry(), // first /batonlink round
      asstEntry("Published baton: https://batonlink.com/b/old"),
      userEntry("more work"),
      asstEntry("done"),
      kickoffEntry(), // current /batonlink round
      asstEntry("", { id: "d", name: "list_messages" }),
    ];
    await h.tools.publish_baton.execute(
      "id",
      { title: "t", body: "b" },
      undefined,
      undefined,
      toolCtx(branch),
    );

    const payload = JSON.parse(bodies[0]);
    const texts = payload.sessions[0].entries.map((e: Any) =>
      typeof e.message.content === "string"
        ? e.message.content
        : e.message.content.map((b: Any) => b.text).join(""),
    );
    expect(texts).toEqual(["real work", "more work", "done"]);
    expect(bodies[0]).not.toContain("Layer 1");
    expect(bodies[0]).not.toContain(PUBLISH_PLAYBOOK.slice(0, 40));
    expect(bodies[0]).not.toContain("batonlink.com/b/old");
  });

  it("omitting ranges when only publish rounds precede the anchor throws EmptyContentError without POST", async () => {
    const h = load();
    writeCredential(credPath(), "key");
    vi.stubEnv("BATONLINK_BASE_URL", "https://example.test");
    const calls: unknown[] = [];
    vi.stubGlobal("fetch", async (...args: unknown[]) => {
      calls.push(args);
      return { status: 201, text: async () => "{}" };
    });

    const branch = [
      kickoffEntry(), // first round
      asstEntry("", { id: "a", name: "list_messages" }),
      toolResultEntry("a", "list_messages", "[]"),
      asstEntry("Published baton: https://batonlink.com/b/old"),
      kickoffEntry(), // current round
      asstEntry("", { id: "d", name: "list_messages" }),
    ];
    await expect(
      h.tools.publish_baton.execute(
        "id",
        { title: "t", body: "b" },
        undefined,
        undefined,
        toolCtx(branch),
      ),
    ).rejects.toMatchObject({ name: "EmptyContentError" });
    expect(calls).toHaveLength(0);
  });

  it("maps a 401 on a stored key onto a re-login message (no key leak)", async () => {
    const h = load();
    writeCredential(credPath(), "sk-batonlink-SECRET"); // source = credentials
    vi.stubEnv("BATONLINK_BASE_URL", "https://example.test");
    vi.stubGlobal("fetch", async () => ({
      status: 401,
      text: async () => "unauthorized",
    }));

    const err = await h.tools.publish_baton
      .execute(
        "id",
        { title: "t", body: "b" },
        undefined,
        undefined,
        toolCtx([userEntry("keep"), userEntry("publish")]),
      )
      .catch((e: Error) => e);
    expect((err as Error).message).toContain("log in to Batonlink again");
    expect((err as Error).message).not.toContain("sk-batonlink-SECRET");
  });

  it("maps a 401 on an env key at the env var, not re-login (re-login would be shadowed)", async () => {
    const h = load();
    writeCredential(credPath(), "stored"); // present but shadowed by env
    vi.stubEnv("BATONLINK_API_KEY", "env-key"); // source = env
    vi.stubEnv("BATONLINK_BASE_URL", "https://example.test");
    vi.stubGlobal("fetch", async () => ({
      status: 401,
      text: async () => "unauthorized",
    }));

    const err = await h.tools.publish_baton
      .execute(
        "id",
        { title: "t", body: "b" },
        undefined,
        undefined,
        toolCtx([userEntry("keep"), userEntry("publish")]),
      )
      .catch((e: Error) => e);
    expect((err as Error).message).toContain("BATONLINK_API_KEY");
    expect((err as Error).message).not.toContain("log in to Batonlink again");
    expect((err as Error).message).not.toContain("env-key");
  });

  it("maps a 429 onto a rate-limit message with the Retry-After wait", async () => {
    const h = load();
    writeCredential(credPath(), "key");
    vi.stubEnv("BATONLINK_BASE_URL", "https://example.test");
    vi.stubGlobal("fetch", async () => ({
      status: 429,
      headers: {
        get: (h: string) => (h.toLowerCase() === "retry-after" ? "30" : null),
      },
      text: async () => "slow down",
    }));

    const err = await h.tools.publish_baton
      .execute(
        "id",
        { title: "t", body: "b" },
        undefined,
        undefined,
        toolCtx([userEntry("keep"), userEntry("publish")]),
      )
      .catch((e: Error) => e);
    expect((err as Error).message.toLowerCase()).toContain("rate-limited");
    expect((err as Error).message).toContain("30s");
  });
});
