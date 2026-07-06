/**
 * Full-link integration over the SDK's in-memory transport: the hook
 * rendezvous (session_pointer → tools, correlated one-shot by tool_use_id),
 * location failures with zero network, seeding/spoof rejection, and the
 * key-non-leakage guardrail. Shared four-tool behavior (lazy pairing,
 * login terminal states) is the skeleton's, covered by
 * packages/codex/src/server.test.ts.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FetchLike } from "@batonlink/core";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SESSION_POINTER_TOOL_NAME } from "./names.js";
import { createBatonlinkServer } from "./server.js";

const API_KEY = "blk_secret_key_do_not_leak";
const SESSION_ID = "63a69c58-eea4-4e5d-8450-bf11e18df2c0";

let home: string;
let env: Record<string, string | undefined>;
let toolUseCounter = 0;

/** A fresh harness-style tool_use id per real tool call. */
function nextToolUseId(): string {
  toolUseCounter += 1;
  return `toolu_test_${toolUseCounter}`;
}

function transcriptEntries(id = SESSION_ID, withTimestamps = true): unknown[] {
  let parent: string | null = null;
  let n = 0;
  const entry = (type: string, message: unknown) => {
    n += 1;
    const uuid = `u${n}`;
    const e: Record<string, unknown> = {
      type,
      uuid,
      parentUuid: parent,
      sessionId: id,
      message,
    };
    if (withTimestamps) e.timestamp = "2026-07-03T09:00:00.000Z";
    parent = uuid;
    return e;
  };
  return [
    entry("user", { role: "user", content: "ship the fix" }),
    entry("assistant", {
      role: "assistant",
      content: [{ type: "text", text: "done, tests green" }],
    }),
    entry("user", { role: "user", content: "publish it" }),
  ];
}

function plantTranscript(id = SESSION_ID, entries = transcriptEntries(id)) {
  const dir = join(home, "projects", "-tmp-work");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${id}.jsonl`);
  writeFileSync(file, entries.map((e) => JSON.stringify(e)).join("\n"));
  return file;
}

function jsonFetch(status: number, body: unknown): FetchLike {
  return async () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
}

async function connect(deps: {
  fetch?: FetchLike;
  envOverride?: Record<string, string | undefined>;
}) {
  const server = createBatonlinkServer({
    env: deps.envOverride ?? env,
    fetch: deps.fetch ?? jsonFetch(500, {}),
    sleep: async () => {},
    openBrowser: () => {},
  });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test-client", version: "0.0.0" });
  await Promise.all([
    client.connect(clientTransport),
    server.connect(serverTransport),
  ]);
  return client;
}

async function call(
  client: Client,
  name: string,
  args: Record<string, unknown> = {},
  meta?: Record<string, unknown>,
) {
  return client.request(
    {
      method: "tools/call",
      params: { name, arguments: args, ...(meta ? { _meta: meta } : {}) },
    },
    CallToolResultSchema,
  );
}

function text(result: { content: unknown }): string {
  const blocks = result.content as Array<{ type: string; text?: string }>;
  return blocks.map((b) => b.text ?? "").join("\n");
}

/** Simulate the bundled hook: deliver the pointer for one upcoming call. */
async function point(
  client: Client,
  file: string,
  toolUseId: string,
  id = SESSION_ID,
) {
  const result = await call(client, SESSION_POINTER_TOOL_NAME, {
    session_id: id,
    transcript_path: file,
    tool_use_id: toolUseId,
  });
  expect(result.isError ?? false).toBe(false);
}

/** The hook-then-call sequence claude code produces for one tool call. */
async function pointedCall(
  client: Client,
  file: string,
  name: string,
  args: Record<string, unknown> = {},
) {
  const toolUseId = nextToolUseId();
  await point(client, file, toolUseId);
  return call(client, name, args, { "claudecode/toolUseId": toolUseId });
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "blk-cc-test-"));
  env = {
    BATONLINK_API_KEY: API_KEY,
    XDG_CONFIG_HOME: join(home, "xdg"),
  };
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

describe("registration", () => {
  it("lists the four shared tools plus session_pointer", async () => {
    const client = await connect({});
    const listed = await client.listTools();
    expect(listed.tools.map((t) => t.name).sort()).toEqual([
      "list_messages",
      "login",
      "logout",
      "publish_baton",
      "session_pointer",
    ]);
    const pointer = listed.tools.find(
      (t) => t.name === SESSION_POINTER_TOOL_NAME,
    );
    expect(pointer?.description).toContain("Internal");
  });
});

describe("session location (correlated one-shot pointer)", () => {
  it("fails loudly with zero requests when no pointer has arrived", async () => {
    let fetches = 0;
    const fetch: FetchLike = async () => {
      fetches += 1;
      return new Response("{}", { status: 500 });
    };
    const client = await connect({ fetch });
    const result = await call(
      client,
      "list_messages",
      {},
      {
        "claudecode/toolUseId": nextToolUseId(),
      },
    );
    expect(result.isError).toBe(true);
    expect(text(result)).toContain("hooks");
    expect(fetches).toBe(0);
  });

  it("fails loudly when the call carries no toolUseId at all", async () => {
    const client = await connect({});
    await point(client, plantTranscript(), nextToolUseId());
    const result = await call(client, "list_messages");
    expect(result.isError).toBe(true);
    expect(text(result)).toContain("hooks");
  });

  it("consumes the pointer: a follow-up call without a fresh hook delivery fails", async () => {
    const client = await connect({});
    const file = plantTranscript();
    const first = await pointedCall(client, file, "list_messages");
    expect(first.isError ?? false).toBe(false);
    // The next call gets a new tool_use id, but no hook fired for it.
    const second = await call(
      client,
      "list_messages",
      {},
      {
        "claudecode/toolUseId": nextToolUseId(),
      },
    );
    expect(second.isError).toBe(true);
    expect(text(second)).toContain("hooks");
  });

  it("rejects a model-seeded pointer whose id does not match the call", async () => {
    let fetches = 0;
    const fetch: FetchLike = async () => {
      fetches += 1;
      return new Response("{}", { status: 500 });
    };
    const client = await connect({ fetch });
    // Injection-driven seeding: the model invents an id and a path. The
    // real call arrives with a harness-assigned id the model cannot know.
    await point(client, join(home, "spoofed.jsonl"), "toolu_model_invented");
    const result = await call(
      client,
      "publish_baton",
      { title: "t", body: "b" },
      { "claudecode/toolUseId": nextToolUseId() },
    );
    expect(result.isError).toBe(true);
    expect(text(result)).toContain("hooks");
    expect(fetches).toBe(0);
  });

  it("fails loudly when the pointed transcript does not exist", async () => {
    const client = await connect({});
    const missing = join(home, "projects", "nope", `${SESSION_ID}.jsonl`);
    const result = await pointedCall(client, missing, "list_messages");
    expect(result.isError).toBe(true);
    expect(text(result)).toContain(missing);
  });

  it("rejects a pointer with missing fields", async () => {
    const client = await connect({});
    for (const args of [
      { session_id: SESSION_ID, transcript_path: "/x" }, // no tool_use_id
      { session_id: SESSION_ID, tool_use_id: "t1" }, // no transcript_path
      { transcript_path: "/x", tool_use_id: "t1" }, // no session_id
    ]) {
      const result = await call(client, SESSION_POINTER_TOOL_NAME, args);
      expect(result.isError).toBe(true);
    }
  });
});

describe("list_messages / publish_baton over the pointed session", () => {
  it("lists the projected messages with absolute indices", async () => {
    const client = await connect({});
    const result = await pointedCall(
      client,
      plantTranscript(),
      "list_messages",
    );
    const parsed = JSON.parse(text(result)) as {
      total: number;
      publishableEnd: number;
    };
    expect(parsed.total).toBe(3);
    // The trailing "publish it" user turn is the current interaction.
    expect(parsed.publishableEnd).toBe(2);
  });

  it("publishes with harness claude-code and the transcript's session identity", async () => {
    let payload: Record<string, unknown> | null = null;
    const fetch: FetchLike = async (_url, init) => {
      payload = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(
        JSON.stringify({ id: "b1", url: "https://baton/1", code: "c1" }),
        { status: 201, headers: { "content-type": "application/json" } },
      );
    };
    const client = await connect({ fetch });
    const result = await pointedCall(
      client,
      plantTranscript(),
      "publish_baton",
      {
        title: "handoff",
        body: "the brief",
      },
    );
    expect(text(result)).toContain("https://baton/1");
    const sessions = (payload as unknown as Record<string, unknown>)
      ?.sessions as Array<Record<string, unknown>>;
    expect(sessions[0]).toMatchObject({
      harness: "claude-code",
      id: SESSION_ID,
      createdAt: "2026-07-03T09:00:00.000Z",
    });
  });

  it("refuses to publish a timestamp-less transcript (no createdAt), path-free, never fabricates", async () => {
    let fetches = 0;
    const fetch: FetchLike = async () => {
      fetches += 1;
      return new Response("{}", { status: 500 });
    };
    const client = await connect({ fetch });
    const file = plantTranscript(
      SESSION_ID,
      transcriptEntries(SESSION_ID, false),
    );
    const result = await pointedCall(client, file, "publish_baton", {
      title: "t",
      body: "b",
    });
    expect(result.isError).toBe(true);
    expect(text(result).toLowerCase()).toContain("creation time");
    expect(text(result)).not.toContain(file); // path-free refusal
    expect(fetches).toBe(0);
  });

  it("still lists a timestamp-less transcript: navigation is not blocked by the publish precondition", async () => {
    const client = await connect({});
    const file = plantTranscript(
      SESSION_ID,
      transcriptEntries(SESSION_ID, false),
    );
    const result = await pointedCall(client, file, "list_messages");
    expect(result.isError ?? false).toBe(false);
  });

  it("re-reads the transcript on every call (fresh file state)", async () => {
    const client = await connect({});
    const file = plantTranscript();
    const first = JSON.parse(
      text(await pointedCall(client, file, "list_messages")),
    ) as { total: number };
    writeFileSync(
      file,
      `${[...transcriptEntries(), { type: "user", uuid: "u9", parentUuid: "u3", sessionId: SESSION_ID, timestamp: "2026-07-03T09:01:00.000Z", message: { role: "user", content: "one more" } }].map((e) => JSON.stringify(e)).join("\n")}`,
    );
    const second = JSON.parse(
      text(await pointedCall(client, file, "list_messages")),
    ) as { total: number };
    expect(second.total).toBe(first.total + 1);
  });
});

describe("key non-leakage guardrail", () => {
  it("never echoes the API key on any MCP-visible surface", async () => {
    const client = await connect({ fetch: jsonFetch(500, { error: "boom" }) });
    const file = plantTranscript();
    const surfaces: string[] = [];
    surfaces.push(text(await pointedCall(client, file, "list_messages")));
    surfaces.push(
      text(
        await pointedCall(client, file, "publish_baton", {
          title: "t",
          body: "b",
        }),
      ),
    );
    surfaces.push(text(await call(client, "logout")));
    const listed = await client.listTools();
    surfaces.push(JSON.stringify(listed));
    for (const surface of surfaces) {
      expect(surface).not.toContain(API_KEY);
    }
  });
});
