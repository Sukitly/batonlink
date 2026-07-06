import { filterMvp } from "./filter.js";
import { listMessages, messageGist } from "./navigation.js";
import type { Message } from "./wire.js";

const user = (t: string): Message => ({ role: "user", content: t });
const asst = (t: string): Message => ({
  role: "assistant",
  content: [{ type: "text", text: t }],
});
const asstCall = (name: string): Message => ({
  role: "assistant",
  content: [{ type: "toolCall", id: "c", name, arguments: {} }],
});
const asstTextCall = (t: string, name: string): Message => ({
  role: "assistant",
  content: [
    { type: "text", text: t },
    { type: "toolCall", id: "c", name, arguments: {} },
  ],
});
const result = (name: string, t: string): Message => ({
  role: "toolResult",
  toolCallId: "c",
  toolName: name,
  content: [{ type: "text", text: t }],
  isError: false,
});

describe("messageGist (typed truncation)", () => {
  it("truncates long user text with an ellipsis (~80)", () => {
    const gist = messageGist(user("x".repeat(200)));
    expect(gist.length).toBeLessThanOrEqual(81);
    expect(gist.endsWith("…")).toBe(true);
  });

  it("summarizes a bash tool call as → name with its command", () => {
    expect(messageGist(asstCall("bash"))).toBe("→ bash");
    expect(
      messageGist({
        role: "assistant",
        content: [
          {
            type: "toolCall",
            id: "c",
            name: "bash",
            arguments: { command: "ls -la /tmp" },
          },
        ],
      }),
    ).toBe("→ bash ls -la /tmp");
  });

  it("summarizes a write tool call with its path", () => {
    expect(
      messageGist({
        role: "assistant",
        content: [
          {
            type: "toolCall",
            id: "c",
            name: "write",
            arguments: { path: "src/x.ts", content: "..." },
          },
        ],
      }),
    ).toBe("→ write src/x.ts");
  });

  it("combines assistant text with a tool-call landmark", () => {
    expect(messageGist(asstTextCall("running it", "bash"))).toBe(
      "running it → bash",
    );
  });

  it("formats a toolResult as name ok/err with a brutal ~60 truncation", () => {
    expect(messageGist(result("bash", "done"))).toBe("bash ok: done");
    expect(
      messageGist({
        role: "toolResult",
        toolCallId: "c",
        toolName: "bash",
        content: [{ type: "text", text: "boom" }],
        isError: true,
      }),
    ).toBe("bash err: boom");
  });
});

// 1 user  2 asst+call  3 result  4 call-only  5 result  6 asst  7 user(trigger)  8 asst+call
const branch: Message[] = [
  user("task"),
  asstTextCall("look", "read"),
  result("read", "file"),
  asstCall("bash"),
  result("bash", "ok"),
  asst("done"),
  user("publish"),
  asstTextCall("go", "list_messages"),
];

// The anchor for `branch`: the trigger is the user message at index 7.
const BRANCH_PUBLISHABLE_END = 6;

describe("listMessages (windowed navigation)", () => {
  it("defaults to the window ending at publishableEnd, excluding the current turn", () => {
    const res = listMessages(branch, {}, BRANCH_PUBLISHABLE_END);
    expect(res.total).toBe(8);
    expect(res.publishableEnd).toBe(6);
    expect(res.window).toEqual({ from: 1, to: 6 });
    expect(res.hasEarlier).toBe(false);
    expect(res.messages.map((m) => m.index)).toEqual([1, 2, 6]); // tool rows hidden
  });

  it("includeTools expands tool rows without renumbering index", () => {
    const compact = listMessages(branch, {}, BRANCH_PUBLISHABLE_END);
    const full = listMessages(
      branch,
      { includeTools: true },
      BRANCH_PUBLISHABLE_END,
    );
    expect(full.messages.map((m) => m.index)).toEqual([1, 2, 3, 4, 5, 6]);
    // same message keeps the same absolute index across views
    const pick = (r: typeof compact, i: number) =>
      r.messages.find((m) => m.index === i)?.role;
    expect(pick(compact, 2)).toBe("assistant");
    expect(pick(full, 2)).toBe("assistant");
    expect(pick(compact, 3)).toBeUndefined(); // toolResult hidden in compact
    expect(pick(full, 3)).toBe("toolResult");
  });

  it("caps to the last `limit` shown rows and reports hasEarlier", () => {
    const res = listMessages(branch, { limit: 2 }, BRANCH_PUBLISHABLE_END);
    expect(res.messages.map((m) => m.index)).toEqual([2, 6]);
    expect(res.window).toEqual({ from: 2, to: 6 });
    expect(res.hasEarlier).toBe(true);
  });

  it("pages earlier with beforeIndex (exclusive upper bound)", () => {
    const res = listMessages(
      branch,
      { beforeIndex: 6 },
      BRANCH_PUBLISHABLE_END,
    );
    expect(res.messages.map((m) => m.index)).toEqual([1, 2]);
    expect(res.window).toEqual({ from: 1, to: 2 });
    expect(res.hasEarlier).toBe(false);
  });

  it("returns an empty window when nothing precedes the publish turn", () => {
    const res = listMessages(
      [user("publish"), asstCall("list_messages")],
      {},
      0,
    );
    expect(res.total).toBe(2);
    expect(res.publishableEnd).toBe(0);
    expect(res.window).toBeNull();
    expect(res.messages).toEqual([]);
    expect(res.hasEarlier).toBe(false);
  });

  it("flags rows inside publish-round spans with publishNoise: true in both views", () => {
    // branch indices: 7 = user trigger (out of span), 8 = asst+list_messages
    const spans = [{ start: 2, end: 5 }];
    const compact = listMessages(branch, {}, branch.length, spans);
    const byIndex = (r: typeof compact, i: number) =>
      r.messages.find((m) => m.index === i);
    expect(byIndex(compact, 1)?.publishNoise).toBeUndefined();
    expect(byIndex(compact, 2)?.publishNoise).toBe(true);
    expect(byIndex(compact, 6)?.publishNoise).toBeUndefined();

    const full = listMessages(
      branch,
      { includeTools: true },
      branch.length,
      spans,
    );
    expect(byIndex(full, 3)?.publishNoise).toBe(true); // toolResult row inside span
    expect(byIndex(full, 5)?.publishNoise).toBe(true);
    expect(byIndex(full, 6)?.publishNoise).toBeUndefined();
  });

  it("omits the publishNoise key entirely when no spans are given", () => {
    const res = listMessages(branch, {}, BRANCH_PUBLISHABLE_END);
    for (const row of res.messages) {
      expect("publishNoise" in row).toBe(false);
    }
  });

  it("compact view shows exactly the rows the MVP filter would publish (one predicate)", () => {
    const edgy: Message[] = [
      user("real text"), // publishable → shown
      { role: "user", content: "" }, // dropped by filterMvp → hidden
      {
        role: "assistant",
        content: [{ type: "text", text: "   " }],
      }, // whitespace-only = no publishable text → hidden
      asstCall("bash"), // tool-only → hidden
      result("bash", "out"), // toolResult → hidden
      {
        role: "user",
        content: [{ type: "image", data: "A", mimeType: "image/png" }],
      }, // survives as placeholder → shown
    ];
    const res = listMessages(edgy, {}, edgy.length);
    const shown = res.messages.map((m) => m.index);
    const publishable = edgy
      .map((m, i) => (filterMvp([m]).length > 0 ? i + 1 : null))
      .filter((i): i is number => i !== null);
    expect(shown).toEqual(publishable);
  });
});
