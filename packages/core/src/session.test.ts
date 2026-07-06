/**
 * Anchor behavior over the harness-agnostic `BranchEvent[]` input: the
 * publishable projection, publishableEnd, the trigger entity, and the
 * publish-round noise spans.
 */
import { EmptyContentError } from "./errors.js";
import {
  type BranchEvent,
  computePublishableEnd,
  computePublishNoiseSpans,
  projectedMessages,
  resolveRanges,
} from "./session.js";

const user = (t: string): BranchEvent => ({
  type: "message",
  message: { role: "user", content: t },
});

const asst = (t: string): BranchEvent => ({
  type: "message",
  message: { role: "assistant", content: [{ type: "text", text: t }] },
});

const asstCall = (name: string): BranchEvent => ({
  type: "message",
  message: {
    role: "assistant",
    content: [{ type: "toolCall", id: "c", name, arguments: {} }],
  },
});

const asstTextCall = (t: string, name: string): BranchEvent => ({
  type: "message",
  message: {
    role: "assistant",
    content: [
      { type: "text", text: t },
      { type: "toolCall", id: "c", name, arguments: {} },
    ],
  },
});

const toolResult = (name: string, t: string): BranchEvent => ({
  type: "message",
  message: {
    role: "toolResult",
    toolCallId: "c",
    toolName: name,
    content: [{ type: "text", text: t }],
    isError: false,
  },
});

const kickoff = (): BranchEvent => ({ type: "kickoff" });

describe("projectedMessages", () => {
  it("returns the messages in order, skipping kickoff events", () => {
    const events = [user("1"), kickoff(), asst("2"), kickoff(), user("3")];
    const messages = projectedMessages(events);
    expect(messages.map((m) => (m.role === "user" ? m.content : "a"))).toEqual([
      "1",
      "a",
      "3",
    ]);
  });
});

describe("computePublishableEnd (anchor = final block's publish-machinery start)", () => {
  it("falls back to before the trigger when the final NL block has no batonlink call", () => {
    const events = [user("a"), asst("b"), user("publish"), asstCall("bash")];
    expect(computePublishableEnd(events)).toBe(2);
  });

  it("anchors before the first batonlink call, keeping a mixed turn's work (current round)", () => {
    const events = [
      user("fix it then publish"), // 1 — trigger, kept
      asst("fixed foo.ts"), // 2 — real work, kept
      asstCall("bash"), // 3 — non-batonlink work, kept
      toolResult("bash", "ok"), // 4
      asstCall("list_messages"), // 5 — first batonlink call = machinery start
    ];
    // Everything before the batonlink call survives the default publish.
    expect(computePublishableEnd(events)).toBe(4);
    expect(
      resolveRanges(undefined, 4, computePublishNoiseSpans(events)),
    ).toEqual([[1, 4]]);
  });

  it("excludes a lone natural-language trigger (no same-turn work)", () => {
    const events = [
      user("a"),
      asst("b"),
      user("publish this"),
      asstCall("list_messages"),
    ];
    // The call immediately follows the trigger — nothing to keep, so the bare
    // request stays out (a one-word baton is worse than leaking work).
    expect(computePublishableEnd(events)).toBe(2);
  });

  it("keeps a lone trigger out so a publish-only session stays empty", () => {
    const events = [
      user("publish"),
      asstCall("list_messages"),
      toolResult("list_messages", "[]"),
    ];
    expect(computePublishableEnd(events)).toBe(0);
    expect(() =>
      resolveRanges(undefined, 0, computePublishNoiseSpans(events)),
    ).toThrow(EmptyContentError);
  });

  it("recognizes harness-specific effective tool names for the anchor", () => {
    const events = [
      user("work"), // 1
      user("fix then publish"), // 2 — trigger
      asst("fixed it"), // 3 — same-turn work
      asstCall("mcp__batonlink__publish_baton"), // 4 — prefixed call
    ];
    // Canonical names carry no signal for the prefixed call → work would drop.
    expect(computePublishableEnd(events)).toBe(1);
    // The adapter's effective names anchor before the call, keeping the work.
    expect(
      computePublishableEnd(events, {
        publishBaton: "mcp__batonlink__publish_baton",
      }),
    ).toBe(3);
  });

  it("anchors on the kickoff event (/batonlink path)", () => {
    const events = [
      user("task"),
      asst("reply"),
      kickoff(),
      asstCall("list_messages"),
    ];
    expect(computePublishableEnd(events)).toBe(2);
  });

  it("never lets a previous round's kickoff shift the anchor or occupy an index (repeat publish)", () => {
    const events = [
      user("a"),
      kickoff(), // old round
      asst("Published baton: https://…"),
      user("more work"),
      asst("done"),
      kickoff(), // current round
      asstCall("list_messages"),
    ];
    expect(computePublishableEnd(events)).toBe(4);
    // Kickoffs never project: 5 messages, none carrying playbook content.
    expect(projectedMessages(events)).toHaveLength(5);
  });

  it("moves the anchor to the user's clarification answer", () => {
    const events = [
      kickoff(),
      asst("which part?"),
      user("all of it"),
      asstCall("bash"),
    ];
    // The agent's clarifying question (index 1) is inside the default range;
    // the kickoff itself never projects.
    expect(computePublishableEnd(events)).toBe(1);
  });

  it("falls back to the full projection when there is no trigger", () => {
    const events = [asstCall("read"), toolResult("read", "x")];
    expect(computePublishableEnd(events)).toBe(2);
  });

  it("returns 0 when the trigger is the only event", () => {
    expect(computePublishableEnd([user("publish")])).toBe(0);
    expect(computePublishableEnd([kickoff()])).toBe(0);
  });
});

describe("computePublishNoiseSpans (deterministic publish-round detection)", () => {
  it("covers a whole kickoff-triggered round, from its first projected message to block end", () => {
    const events = [
      user("work"), // 1
      asst("reply"), // 2
      kickoff(), // (never projects)
      asstCall("list_messages"), // 3
      toolResult("list_messages", "[]"), // 4
      asst("Published baton: https://…"), // 5
      user("more"), // 6
    ];
    expect(computePublishNoiseSpans(events)).toEqual([{ start: 3, end: 5 }]);
  });

  it("starts a natural-language round at the first batonlink tool call, keeping the trigger message out", () => {
    const events = [
      user("work"), // 1
      user("publish this"), // 2 — trigger stays out of the span
      asstTextCall("on it", "list_messages"), // 3 — span start
      toolResult("list_messages", "[]"), // 4
      asst("Published: url"), // 5
      user("more"), // 6
    ];
    expect(computePublishNoiseSpans(events)).toEqual([{ start: 3, end: 5 }]);
  });

  it("keeps work content before the first batonlink call in a mixed work+publish turn", () => {
    const events = [
      user("fix it then publish"), // 1
      asst("fixed foo.ts like so"), // 2 — real work, kept
      asstCall("bash"), // 3 — non-batonlink tool, kept
      toolResult("bash", "ok"), // 4
      asstTextCall("publishing", "publish_baton"), // 5 — span start
      toolResult("publish_baton", "url"), // 6
      asst("Published: url"), // 7
    ];
    expect(computePublishNoiseSpans(events)).toEqual([{ start: 5, end: 7 }]);
  });

  it("emits no span for rounds without a kickoff or batonlink tool call", () => {
    const events = [
      user("a"),
      asstCall("bash"),
      toolResult("bash", "x"),
      asst("done"),
    ];
    expect(computePublishNoiseSpans(events)).toEqual([]);
  });

  it("marks a failed publish attempt (no baton created) as a round", () => {
    const events = [
      user("publish"), // 1
      asstCall("publish_baton"), // 2 — span start
      toolResult("publish_baton", "MissingApiKeyError"), // 3
      asst("you need to log in"), // 4
    ];
    expect(computePublishNoiseSpans(events)).toEqual([{ start: 2, end: 4 }]);
  });

  it("covers the agent's clarifying question in a kickoff round plus the answer block", () => {
    const events = [
      user("work"), // 1
      kickoff(),
      asst("which part?"), // 2 — kickoff block, whole-block rule
      user("all of it"), // 3 — new trigger (the anchor), stays out
      asstCall("list_messages"), // 4 — answer block, tool-call rule
    ];
    expect(computePublishNoiseSpans(events)).toEqual([
      { start: 2, end: 2 },
      { start: 4, end: 4 },
    ]);
  });

  it("never straddles publishableEnd: every span is entirely before or after the anchor", () => {
    const events = [
      user("work"),
      kickoff(),
      asst("which part?"),
      user("all of it"),
      asstCall("list_messages"),
    ];
    const end = computePublishableEnd(events);
    expect(end).toBe(2);
    for (const span of computePublishNoiseSpans(events)) {
      expect(span.start <= end === span.end <= end).toBe(true);
    }
  });

  it("emits no span for a kickoff with no projected messages yet", () => {
    expect(computePublishNoiseSpans([user("a"), kickoff()])).toEqual([]);
  });

  it("aligns span indices with projectedMessages positions (hidden tool rows counted)", () => {
    const events = [
      user("work"),
      kickoff(),
      asstCall("list_messages"),
      toolResult("list_messages", "[]"),
      asst("Published: url"),
    ];
    const spans = computePublishNoiseSpans(events);
    const messages = projectedMessages(events);
    expect(spans).toEqual([{ start: 2, end: 4 }]);
    expect(messages).toHaveLength(4);
    expect(messages[1].role).toBe("assistant"); // span start = the tool-call message
  });

  it("recognizes harness-specific effective tool names", () => {
    const events = [
      user("work"), // 1
      user("publish this"), // 2
      asstCall("mcp__batonlink__publish_baton"), // 3
      asst("Published: url"), // 4
    ];
    // The canonical defaults carry no signal for prefixed names…
    expect(computePublishNoiseSpans(events)).toEqual([]);
    // …the adapter's effective names do — the same PublishToolNames pair the
    // spec builders take.
    expect(
      computePublishNoiseSpans(events, {
        listMessages: "mcp__batonlink__list_messages",
        publishBaton: "mcp__batonlink__publish_baton",
      }),
    ).toEqual([{ start: 3, end: 4 }]);
  });

  it("keeps detecting canonical names when effective names are supplied", () => {
    // A historical round recorded under the canonical names must stay
    // detected even though the adapter now registers prefixed names: the
    // union with the canonical/historical match set is structural, not
    // per-adapter discipline.
    const events = [
      user("publish this"), // 1 (historical round, canonical names)
      asstCall("publish_baton"), // 2
      asst("Published: url"), // 3
      user("publish again"), // 4 (current round, prefixed names)
      asstCall("mcp__batonlink__publish_baton"), // 5
      asst("Published: url"), // 6
    ];
    expect(
      computePublishNoiseSpans(events, {
        listMessages: "mcp__batonlink__list_messages",
        publishBaton: "mcp__batonlink__publish_baton",
      }),
    ).toEqual([
      { start: 2, end: 3 },
      { start: 5, end: 6 },
    ]);
  });
});

describe("resolveRanges (public {start,end} ranges → core Range tuples)", () => {
  it("maps explicit ranges to tuples, ignoring noise spans", () => {
    expect(
      resolveRanges([{ start: 2, end: 3 }], 5, [{ start: 1, end: 5 }]),
    ).toEqual([[2, 3]]);
  });

  it("defaults to [1, publishableEnd] when omitted and no spans exist", () => {
    expect(resolveRanges(undefined, 3, [])).toEqual([[1, 3]]);
  });

  it("treats an empty array like omitted ranges", () => {
    expect(resolveRanges([], 3, [])).toEqual([[1, 3]]);
  });

  it("defaults to the complement of noise spans within [1, publishableEnd]", () => {
    expect(resolveRanges(undefined, 8, [{ start: 3, end: 5 }])).toEqual([
      [1, 2],
      [6, 8],
    ]);
  });

  it("handles a span at the head of the projection", () => {
    expect(resolveRanges(undefined, 4, [{ start: 1, end: 2 }])).toEqual([
      [3, 4],
    ]);
  });

  it("skips current-round spans beyond the anchor", () => {
    expect(resolveRanges(undefined, 4, [{ start: 5, end: 7 }])).toEqual([
      [1, 4],
    ]);
  });

  it("throws EmptyContentError when the default region is empty", () => {
    expect(() => resolveRanges(undefined, 4, [{ start: 1, end: 4 }])).toThrow(
      EmptyContentError,
    );
    expect(() => resolveRanges(undefined, 0, [])).toThrow(EmptyContentError);
  });
});
