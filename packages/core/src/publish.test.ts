import type { FetchLike } from "./client.js";
import { EmptyContentError, MissingApiKeyError } from "./errors.js";
import { publishBaton } from "./publish.js";
import type { CreateBatonPayload, Message } from "./wire.js";

function recordingFetch(): {
  fetch: FetchLike;
  payloads: CreateBatonPayload[];
  inits: Array<Parameters<FetchLike>[1]>;
} {
  const payloads: CreateBatonPayload[] = [];
  const inits: Array<Parameters<FetchLike>[1]> = [];
  const fetch: FetchLike = async (_url, init) => {
    payloads.push(JSON.parse(init.body) as CreateBatonPayload);
    inits.push(init);
    return {
      status: 201,
      text: async () =>
        JSON.stringify({
          id: "h",
          url: "https://batonlink.com/b/h?code=c",
          code: "c",
        }),
    };
  };
  return { fetch, payloads, inits };
}

const messages: Message[] = [
  { role: "user", content: "let's publish" },
  {
    role: "assistant",
    content: [
      { type: "text", text: "on it" },
      {
        type: "toolCall",
        id: "t1",
        name: "bash",
        arguments: { command: "ls" },
      },
    ],
  },
  {
    role: "toolResult",
    toolCallId: "t1",
    toolName: "bash",
    content: [{ type: "text", text: "a\nb" }],
    isError: false,
  },
  { role: "user", content: "publish" },
];

const base = {
  title: "ship",
  body: "## brief",
  harness: "pi",
  sessionId: "sess-1",
  sessionCreatedAt: "2026-06-28T09:00:00.000Z",
  apiKey: "key-123",
  baseUrl: "https://api.batonlink.com",
};

describe("publishBaton", () => {
  it("publishes the selected messages, dropping tool content", async () => {
    const { fetch, payloads } = recordingFetch();
    let n = 0;
    const result = await publishBaton({
      ...base,
      messages,
      ranges: [[1, 4]],
      fetch,
      newEntryId: () => `id-${n++}`,
    });

    expect(result).toEqual({
      id: "h",
      url: "https://batonlink.com/b/h?code=c",
      code: "c",
    });
    expect(payloads).toHaveLength(1);
    expect(payloads[0].title).toBe("ship");

    const session = payloads[0].sessions[0];
    expect(session.harness).toBe("pi");
    // Session identity is the harness's, passed through — never fabricated.
    expect(session.id).toBe("sess-1");
    expect(session.createdAt).toBe("2026-06-28T09:00:00.000Z");
    // toolResult dropped; assistant tool call stripped, text kept.
    expect(session.entries.map((e) => e.message)).toEqual([
      { role: "user", content: "let's publish" },
      { role: "assistant", content: [{ type: "text", text: "on it" }] },
      { role: "user", content: "publish" },
    ]);
    // Linear chain: first root, rest chained.
    expect(session.entries[0].parentId).toBeNull();
    expect(session.entries[1].parentId).toBe(session.entries[0].id);
    expect(session.entries[2].parentId).toBe(session.entries[1].id);
  });

  it("returns a public baton result with nullable code", async () => {
    const fetch: FetchLike = async () => ({
      status: 201,
      text: async () =>
        JSON.stringify({
          id: "public-h",
          url: "https://batonlink.com/b/public-h",
          code: null,
        }),
    });

    await expect(
      publishBaton({ ...base, messages, ranges: [[1, 4]], fetch }),
    ).resolves.toEqual({
      id: "public-h",
      url: "https://batonlink.com/b/public-h",
      code: null,
    });
  });

  it("carries client provenance into the payload and the User-Agent header", async () => {
    const { fetch, payloads, inits } = recordingFetch();
    await publishBaton({
      ...base,
      messages,
      ranges: [[1, 4]],
      fetch,
      client: { name: "@batonlink/pi", version: "0.1.0" },
    });
    expect(payloads[0].client).toEqual({
      name: "@batonlink/pi",
      version: "0.1.0",
    });
    expect(inits[0].headers["User-Agent"]).toBe("batonlink-pi/0.1.0");
  });

  it("sends no User-Agent when the publish is anonymous (no client info)", async () => {
    const { fetch, inits } = recordingFetch();
    await publishBaton({ ...base, messages, ranges: [[1, 4]], fetch });
    expect("User-Agent" in inits[0].headers).toBe(false);
  });

  it("selects only the chosen ranges and excludes the publish tail", async () => {
    const { fetch, payloads } = recordingFetch();
    // 1-based inclusive: keep messages 1..2, drop the trailing "publish".
    await publishBaton({ ...base, messages, ranges: [[1, 2]], fetch });

    const entries = payloads[0].sessions[0].entries;
    expect(entries.map((e) => e.message)).toEqual([
      { role: "user", content: "let's publish" },
      { role: "assistant", content: [{ type: "text", text: "on it" }] },
    ]);
  });

  it("throws EmptyContentError for an empty message list without POSTing", async () => {
    const { fetch, payloads } = recordingFetch();
    await expect(
      publishBaton({ ...base, messages: [], ranges: [[1, 1]], fetch }),
    ).rejects.toBeInstanceOf(EmptyContentError);
    expect(payloads).toHaveLength(0);
  });

  it("throws EmptyContentError for an empty ranges array — no implicit select-all", async () => {
    // Core has no default-selection policy: an adapter that failed to
    // resolve ranges gets a loud refusal, never a full-branch publish.
    const { fetch, payloads } = recordingFetch();
    await expect(
      publishBaton({ ...base, messages, ranges: [], fetch }),
    ).rejects.toBeInstanceOf(EmptyContentError);
    expect(payloads).toHaveLength(0);
  });

  it("throws EmptyContentError when the selection is only tool content", async () => {
    const { fetch, payloads } = recordingFetch();
    await expect(
      publishBaton({ ...base, messages, ranges: [[3, 3]], fetch }),
    ).rejects.toBeInstanceOf(EmptyContentError);
    expect(payloads).toHaveLength(0);
  });

  it("mints the Idempotency-Key transport-side, never from the entry-id source", async () => {
    // Snapshot the header value at call time (primitive, not a retained
    // reference) so a key rewritten between attempts could not slip through.
    const seen: Array<string | undefined> = [];
    const fetch: FetchLike = async (_url, init) => {
      seen.push(init.headers["Idempotency-Key"]);
      if (seen.length === 1) throw new TypeError("fetch failed");
      return {
        status: 201,
        text: async () =>
          JSON.stringify({
            id: "h",
            url: "https://batonlink.com/b/h?code=c",
            code: "c",
          }),
      };
    };
    const waits: number[] = [];
    let n = 0;
    const result = await publishBaton({
      ...base,
      messages,
      ranges: [[1, 4]],
      fetch,
      newEntryId: () => `id-${n++}`,
      sleep: async (ms) => {
        waits.push(ms);
      },
    });
    expect(result.code).toBe("c");
    expect(seen).toHaveLength(2);
    // Key present and stable across attempts…
    expect(seen[0]).toBeTruthy();
    expect(seen[1]).toBe(seen[0]);
    // …and NOT sourced from the entry-id hook: a deterministic entry-id
    // fake must never control the wire dedup token (server contract).
    expect(seen[0]).not.toMatch(/^id-/);
    expect(waits).toEqual([1000]);
  });

  it("throws MissingApiKeyError when apiKey is blank without POSTing", async () => {
    const { fetch, payloads } = recordingFetch();
    await expect(
      publishBaton({ ...base, apiKey: "", messages, ranges: [[1, 4]], fetch }),
    ).rejects.toBeInstanceOf(MissingApiKeyError);
    expect(payloads).toHaveLength(0);
  });
});
