/**
 * Skeleton-specific surface: the config injection points (harness string,
 * extra tools, hints) and the arg-validation / unknown-tool edges. The
 * shared four-tool behavior (session loading, lazy pairing, login terminal
 * states, key non-leakage) is covered end-to-end by the two adapter
 * assemblies (`packages/codex/src/server.test.ts` and
 * `packages/claude-code/src/server.test.ts`).
 */
import type { FetchLike } from "@batonlink/core";
import { sessionSnapshot } from "@batonlink/core";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { describe, expect, it } from "vitest";
import {
  type BatonlinkMcpServerConfig,
  type BatonlinkMcpServerDeps,
  createBatonlinkMcpServer,
} from "./server.js";
import { ALL_TOOLS, SERVER_INSTRUCTIONS } from "./toolset.js";

const SNAPSHOT = sessionSnapshot(
  [
    {
      type: "message",
      message: { role: "user", content: "hello from the fixture" },
    },
    {
      type: "message",
      message: {
        role: "assistant",
        content: [{ type: "text", text: "hi back" }],
      },
    },
    { type: "message", message: { role: "user", content: "publish this" } },
  ],
  { anchor: true },
);

function jsonFetch(status: number, body: unknown): FetchLike {
  return async () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
}

async function connect(
  config: Partial<BatonlinkMcpServerConfig>,
  deps: Partial<BatonlinkMcpServerDeps> = {},
) {
  const server = createBatonlinkMcpServer(
    {
      clientInfo: { name: "@batonlink/test-adapter", version: "0.0.1" },
      harness: "test-harness",
      instructions: SERVER_INSTRUCTIONS,
      loginHint: "run the login tool,",
      reloginHint: "run the login tool again",
      deviceName: "test @ host",
      loadSession: () => ({
        sessionId: "sess-1",
        sessionCreatedAt: "2026-07-03T00:00:00.000Z",
        snapshot: SNAPSHOT,
      }),
      ...config,
    },
    {
      env: { BATONLINK_API_KEY: "blk_test_key" },
      fetch: jsonFetch(500, {}),
      ...deps,
    },
  );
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
) {
  return client.request(
    { method: "tools/call", params: { name, arguments: args } },
    CallToolResultSchema,
  );
}

function text(result: { content: unknown }): string {
  const blocks = result.content as Array<{ type: string; text?: string }>;
  return blocks.map((b) => b.text ?? "").join("\n");
}

describe("createBatonlinkMcpServer (skeleton config surface)", () => {
  it("registers the four shared tools plus any extra tools", async () => {
    const client = await connect({
      extraTools: [
        {
          definition: {
            name: "session_pointer",
            description: "internal",
            inputSchema: { type: "object", properties: {} },
          },
          handler: () => ({ content: [{ type: "text", text: "pointed" }] }),
        },
      ],
    });
    const listed = await client.listTools();
    expect(listed.tools.map((t) => t.name).sort()).toEqual(
      [...ALL_TOOLS.map((t) => t.name), "session_pointer"].sort(),
    );
  });

  it("dispatches extra tool calls to the injected handler", async () => {
    const client = await connect({
      extraTools: [
        {
          definition: {
            name: "session_pointer",
            description: "internal",
            inputSchema: { type: "object", properties: {} },
          },
          handler: (args) => ({
            content: [{ type: "text", text: `got:${args.session_id}` }],
          }),
        },
      ],
    });
    const result = await call(client, "session_pointer", {
      session_id: "abc",
    });
    expect(text(result)).toBe("got:abc");
    expect(result.isError ?? false).toBe(false);
  });

  it("sends the configured harness string in the publish payload", async () => {
    let payload: Record<string, unknown> | null = null;
    const fetch: FetchLike = async (_url, init) => {
      payload = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(
        JSON.stringify({ id: "b1", url: "https://b/1", code: "c1" }),
        { status: 201, headers: { "content-type": "application/json" } },
      );
    };
    const client = await connect({ harness: "test-harness" }, { fetch });
    const result = await call(client, "publish_baton", {
      title: "t",
      body: "b",
    });
    expect(text(result)).toContain("https://b/1");
    const sessions = (payload as unknown as Record<string, unknown>)
      ?.sessions as Array<Record<string, unknown>>;
    expect(sessions[0].harness).toBe("test-harness");
    expect(sessions[0].id).toBe("sess-1");
  });

  it("maps a loadSession throw to a tool error without any request", async () => {
    let fetches = 0;
    const fetch: FetchLike = async () => {
      fetches += 1;
      return new Response("{}", { status: 500 });
    };
    const client = await connect(
      {
        loadSession: () => {
          throw new Error("cannot locate session: probe");
        },
      },
      { fetch },
    );
    const result = await call(client, "publish_baton", {
      title: "t",
      body: "b",
    });
    expect(result.isError).toBe(true);
    expect(text(result)).toContain("cannot locate session: probe");
    expect(fetches).toBe(0);
  });

  it("refuses to publish a null creation time but still lists it (publish precondition, not a navigation one)", async () => {
    let fetches = 0;
    const fetch: FetchLike = async () => {
      fetches += 1;
      return new Response("{}", { status: 500 });
    };
    const noCreatedAt = {
      loadSession: () => ({
        sessionId: "sess-1",
        sessionCreatedAt: null,
        snapshot: SNAPSHOT,
      }),
    };
    const publishClient = await connect(noCreatedAt, { fetch });
    const published = await call(publishClient, "publish_baton", {
      title: "t",
      body: "b",
    });
    expect(published.isError).toBe(true);
    expect(text(published).toLowerCase()).toContain("creation time");
    expect(fetches).toBe(0); // refused before any request

    const listClient = await connect(noCreatedAt, { fetch });
    const listed = await call(listClient, "list_messages");
    expect(listed.isError ?? false).toBe(false); // navigation is not blocked
  });

  it("rejects malformed arguments before touching the session", async () => {
    let loaded = 0;
    const client = await connect({
      loadSession: () => {
        loaded += 1;
        throw new Error("should not be reached");
      },
    });
    const result = await call(client, "publish_baton", { title: "t" });
    expect(result.isError).toBe(true);
    expect(text(result)).toContain('"body"');
    expect(loaded).toBe(0);
  });

  it("returns an error result for unknown tools", async () => {
    const client = await connect({});
    const result = await call(client, "no_such_tool");
    expect(result.isError).toBe(true);
    expect(text(result)).toContain("no_such_tool");
  });
});
