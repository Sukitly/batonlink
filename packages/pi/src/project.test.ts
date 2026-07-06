import type { Message } from "@batonlink/core";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { KICKOFF_CUSTOM_TYPE } from "./kickoff.js";
import { projectBranch } from "./project.js";

let seq = 0;
function messageEntry(
  message: unknown,
  parentId: string | null = null,
): SessionEntry {
  const id = `m${seq++}`;
  return {
    type: "message",
    id,
    parentId,
    timestamp: "t",
    message,
  } as SessionEntry;
}

const msg = (message: Message) => ({ type: "message", message }) as const;

describe("projectBranch", () => {
  it("keeps a string-content user message, dropping pi-only fields", () => {
    const out = projectBranch([
      messageEntry({ role: "user", content: "hello", timestamp: 1 }),
    ]);
    expect(out).toEqual([msg({ role: "user", content: "hello" })]);
  });

  it("preserves user image blocks faithfully (placeholder is the filter's job)", () => {
    const out = projectBranch([
      messageEntry({
        role: "user",
        content: [
          { type: "text", text: "look", textSignature: "sig" },
          { type: "image", data: "AAAA", mimeType: "image/png" },
        ],
        timestamp: 1,
      }),
    ]);
    expect(out).toEqual([
      msg({
        role: "user",
        content: [
          { type: "text", text: "look" },
          { type: "image", data: "AAAA", mimeType: "image/png" },
        ],
      }),
    ]);
  });

  it("keeps assistant text + toolCall, drops thinking and provider telemetry", () => {
    const out = projectBranch([
      messageEntry({
        role: "assistant",
        content: [
          { type: "thinking", thinking: "scratch", thinkingSignature: "z" },
          { type: "text", text: "doing it" },
          {
            type: "toolCall",
            id: "t1",
            name: "bash",
            arguments: { command: "ls" },
            thoughtSignature: "q",
          },
        ],
        api: "anthropic-messages",
        provider: "anthropic",
        model: "claude",
        usage: { input: 1, output: 2 },
        stopReason: "toolUse",
        timestamp: 1,
      }),
    ]);
    expect(out).toEqual([
      msg({
        role: "assistant",
        content: [
          { type: "text", text: "doing it" },
          {
            type: "toolCall",
            id: "t1",
            name: "bash",
            arguments: { command: "ls" },
          },
        ],
      }),
    ]);
  });

  it("keeps toolResult, dropping details/timestamp", () => {
    const out = projectBranch([
      messageEntry({
        role: "toolResult",
        toolCallId: "t1",
        toolName: "bash",
        content: [{ type: "text", text: "out" }],
        details: { exitCode: 0 },
        isError: false,
        timestamp: 1,
      }),
    ]);
    expect(out).toEqual([
      msg({
        role: "toolResult",
        toolCallId: "t1",
        toolName: "bash",
        content: [{ type: "text", text: "out" }],
        isError: false,
      }),
    ]);
  });

  it("turns a /batonlink kickoff into a kickoff event without projecting its content", () => {
    const out = projectBranch([
      {
        type: "custom_message",
        id: "k1",
        parentId: null,
        timestamp: "t",
        customType: KICKOFF_CUSTOM_TYPE,
        content: "PLAYBOOK…",
        display: true,
      } satisfies SessionEntry,
    ]);
    expect(out).toEqual([{ type: "kickoff" }]);
    expect(JSON.stringify(out)).not.toContain("PLAYBOOK");
  });

  it("drops custom messages from other extensions (no kickoff event, no message)", () => {
    const out = projectBranch([
      {
        type: "custom_message",
        id: "c1",
        parentId: null,
        timestamp: "t",
        customType: "some-other-extension",
        content: "x",
        display: true,
      } satisfies SessionEntry,
    ]);
    expect(out).toEqual([]);
  });

  it("drops pi-only message roles (bashExecution/custom/branchSummary/compactionSummary)", () => {
    const out = projectBranch([
      messageEntry({
        role: "bashExecution",
        command: "ls",
        output: "x",
        timestamp: 1,
      }),
      messageEntry({
        role: "custom",
        customType: "ext",
        content: "y",
        display: true,
        timestamp: 1,
      }),
      messageEntry({
        role: "branchSummary",
        summary: "s",
        fromId: "a",
        timestamp: 1,
      }),
      messageEntry({
        role: "compactionSummary",
        summary: "s",
        tokensBefore: 9,
        timestamp: 1,
      }),
    ]);
    expect(out).toEqual([]);
  });

  it("drops non-message entries", () => {
    const out = projectBranch([
      {
        type: "thinking_level_change",
        id: "a",
        parentId: null,
        timestamp: "t",
        thinkingLevel: "high",
      },
      {
        type: "model_change",
        id: "b",
        parentId: "a",
        timestamp: "t",
        provider: "anthropic",
        modelId: "claude",
      },
      {
        type: "compaction",
        id: "c",
        parentId: "b",
        timestamp: "t",
        summary: "s",
        firstKeptEntryId: "x",
        tokensBefore: 1,
      },
      {
        type: "label",
        id: "d",
        parentId: "c",
        timestamp: "t",
        targetId: "x",
        label: "mark",
      },
    ] as unknown as SessionEntry[]);
    expect(out).toEqual([]);
  });

  it("projects pre-compaction message entries verbatim when a compaction entry is present", () => {
    const out = projectBranch([
      messageEntry({ role: "user", content: "before compact", timestamp: 1 }),
      {
        type: "compaction",
        id: "c",
        parentId: "m-x",
        timestamp: "t",
        summary: "sum",
        firstKeptEntryId: "z",
        tokensBefore: 5,
      } as unknown as SessionEntry,
      messageEntry({
        role: "assistant",
        content: [{ type: "text", text: "after" }],
        timestamp: 2,
      }),
    ]);
    expect(out).toEqual([
      msg({ role: "user", content: "before compact" }),
      msg({ role: "assistant", content: [{ type: "text", text: "after" }] }),
    ]);
  });

  it("preserves branch order, interleaving kickoff events at their positions", () => {
    const out = projectBranch([
      messageEntry({ role: "user", content: "1", timestamp: 1 }),
      {
        type: "custom_message",
        id: "k2",
        parentId: null,
        timestamp: "t",
        customType: KICKOFF_CUSTOM_TYPE,
        content: "p",
        display: true,
      } satisfies SessionEntry,
      messageEntry({
        role: "assistant",
        content: [{ type: "text", text: "2" }],
        timestamp: 2,
      }),
      messageEntry({ role: "user", content: "3", timestamp: 3 }),
    ]);
    expect(
      out.map((e) =>
        e.type === "kickoff"
          ? "k"
          : e.message.role === "user"
            ? e.message.content
            : "a",
      ),
    ).toEqual(["1", "k", "a", "3"]);
  });
});
