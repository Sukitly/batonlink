/**
 * The composition facade: one snapshot binds messages / anchor / noise spans
 * / navigation / selection to the same `BranchEvent[]`, with the effective
 * tool names injected exactly once. These tests cover what the facade *adds*
 * over the underlying derivations (binding, the explicit `anchor` switch,
 * auxiliary noise tools); the span/anchor algorithms themselves are covered
 * by session.test.ts and are not re-asserted here.
 */
import { describe, expect, it } from "vitest";
import { EmptyContentError } from "./errors.js";
import type { BranchEvent } from "./session.js";
import { sessionSnapshot } from "./snapshot.js";
import type { Message } from "./wire.js";

const user = (text: string): BranchEvent => ({
  type: "message",
  message: { role: "user", content: text },
});

const assistantText = (text: string): BranchEvent => ({
  type: "message",
  message: { role: "assistant", content: [{ type: "text", text }] },
});

const assistantCall = (name: string): BranchEvent => ({
  type: "message",
  message: {
    role: "assistant",
    content: [{ type: "toolCall", id: "c1", name, arguments: {} }],
  },
});

const kickoff = (): BranchEvent => ({ type: "kickoff" });

describe("sessionSnapshot (one snapshot, bound derivations)", () => {
  const events: BranchEvent[] = [
    user("do the work"), // 1
    assistantText("done"), // 2
    kickoff(),
    assistantCall("list_messages"), // 3 (noise)
    assistantText("Published baton: https://…"), // 4 (noise)
  ];

  it("anchor: true derives the publish anchor from the same events", () => {
    const snapshot = sessionSnapshot(events, { anchor: true });
    expect(snapshot.messages).toHaveLength(4);
    expect(snapshot.publishableEnd).toBe(2);
    expect(snapshot.noiseSpans).toEqual([{ start: 3, end: 4 }]);
  });

  it("anchor: false disables the anchor (archive mode) but keeps noise spans", () => {
    const snapshot = sessionSnapshot(events, { anchor: false });
    expect(snapshot.publishableEnd).toBe(4);
    expect(snapshot.noiseSpans).toEqual([{ start: 3, end: 4 }]);
  });

  it("list() is bound to the snapshot's messages, anchor, and spans", () => {
    const snapshot = sessionSnapshot(events, { anchor: true });
    const result = snapshot.list({});
    expect(result.total).toBe(4);
    expect(result.publishableEnd).toBe(2);
    // Default window ends before the anchor: the kickoff round is not shown.
    expect(result.messages.map((m) => m.index)).toEqual([1, 2]);
    // Explicit paging can still reach noise rows, and they carry the flag.
    const all = snapshot.list({ beforeIndex: 5, includeTools: true });
    expect(all.messages.find((m) => m.index === 4)?.publishNoise).toBe(true);
  });

  it("resolveSelection() defaults to the noise-span complement up to the anchor", () => {
    const snapshot = sessionSnapshot(events, { anchor: true });
    expect(snapshot.resolveSelection(undefined)).toEqual([[1, 2]]);
  });

  it("resolveSelection() passes explicit ranges through untouched", () => {
    const snapshot = sessionSnapshot(events, { anchor: true });
    expect(snapshot.resolveSelection([{ start: 3, end: 4 }])).toEqual([[3, 4]]);
  });

  it("throws EmptyContentError when the default region is empty", () => {
    const snapshot = sessionSnapshot(
      [kickoff(), assistantCall("publish_baton")],
      { anchor: true },
    );
    expect(() => snapshot.resolveSelection(undefined)).toThrow(
      EmptyContentError,
    );
  });
});

describe("sessionSnapshot names injection", () => {
  it("recognizes MCP-prefixed effective names through the single injection point", () => {
    const events: BranchEvent[] = [
      user("publish this"),
      assistantCall("mcp__batonlink__publish_baton"),
      assistantText("Published baton: https://…"),
    ];
    const snapshot = sessionSnapshot(events, {
      anchor: true,
      names: {
        listMessages: "mcp__batonlink__list_messages",
        publishBaton: "mcp__batonlink__publish_baton",
      },
    });
    expect(snapshot.noiseSpans).toEqual([{ start: 2, end: 3 }]);
  });

  it("marks login/logout rounds as noise via auxiliaryNoiseTools", () => {
    const events: BranchEvent[] = [
      user("real work"), // 1
      assistantText("done"), // 2
      user("log me in"), // 3 (trigger sentence: kept, same as publish rounds)
      assistantCall("mcp__batonlink__login"), // 4 (noise from the tool call)
      assistantText("Logged in."), // 5 (noise)
      user("publish it"), // 6 (current interaction → beyond anchor)
    ];
    const snapshot = sessionSnapshot(events, {
      anchor: true,
      names: {
        listMessages: "mcp__batonlink__list_messages",
        publishBaton: "mcp__batonlink__publish_baton",
        auxiliaryNoiseTools: [
          "mcp__batonlink__login",
          "mcp__batonlink__logout",
        ],
      },
    });
    expect(snapshot.noiseSpans).toEqual([{ start: 4, end: 5 }]);
    // The login tool call + result are noise; the "log me in" trigger stays,
    // exactly like a natural-language publish trigger — the noise-span design
    // keeps triggers to avoid dropping real work in a mixed "do X and log me
    // in" turn (session.ts: leaking a one-line trigger < dropping work).
    expect(snapshot.resolveSelection(undefined)).toEqual([[1, 3]]);
  });

  it("without auxiliaryNoiseTools the login round is not marked (without the binding)", () => {
    const events: BranchEvent[] = [
      user("log me in"),
      assistantCall("mcp__batonlink__login"),
      user("publish it"),
    ];
    const snapshot = sessionSnapshot(events, { anchor: true });
    expect(snapshot.noiseSpans).toEqual([]);
  });
});

describe("sessionSnapshot messages are the projection", () => {
  it("exposes exactly the projected messages, kickoffs excluded", () => {
    const events: BranchEvent[] = [user("a"), kickoff(), assistantText("b")];
    const snapshot = sessionSnapshot(events, { anchor: true });
    const roles = snapshot.messages.map((m: Message) => m.role);
    expect(roles).toEqual(["user", "assistant"]);
  });
});
