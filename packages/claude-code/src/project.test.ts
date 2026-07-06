/**
 * Fixtures reproduce the entry shapes captured from real 2.1.96/2.1.199
 * transcripts (command tags, isMeta skill expansion,
 * compact_boundary + logicalParentUuid bridge, subagent/sidechain flags).
 */
import type { Message } from "@batonlink/core";
import { describe, expect, it } from "vitest";
import { KICKOFF_SENTINEL } from "./kickoff.js";
import { projectTranscript } from "./project.js";
import type { TranscriptEntry } from "./transcript.js";

const SESSION_ID = "63a69c58-eea4-4e5d-8450-bf11e18df2c0";

let counter = 0;
function nextUuid(): string {
  counter += 1;
  return `uuid-${counter}`;
}

interface EntryInit {
  type: string;
  message?: unknown;
  [key: string]: unknown;
}

/** Build a linear entry chain (each parent = previous entry's uuid). */
function chainOf(inits: EntryInit[]): TranscriptEntry[] {
  let parent: string | null = null;
  return inits.map((init) => {
    const uuid = (init.uuid as string | undefined) ?? nextUuid();
    const entry = {
      parentUuid: parent,
      sessionId: SESSION_ID,
      timestamp: "2026-07-03T09:00:00.000Z",
      ...init,
      uuid,
    } as TranscriptEntry;
    parent = uuid;
    return entry;
  });
}

function user(
  content: unknown,
  extra: Record<string, unknown> = {},
): EntryInit {
  return { type: "user", message: { role: "user", content }, ...extra };
}

function assistant(
  content: unknown[],
  extra: Record<string, unknown> = {},
): EntryInit {
  return {
    type: "assistant",
    message: { role: "assistant", content },
    ...extra,
  };
}

function messagesOf(events: ReturnType<typeof projectTranscript>["events"]) {
  return events.flatMap((e) => (e.type === "message" ? [e.message] : []));
}

function textOf(message: Message): string {
  if (message.role === "user") {
    return typeof message.content === "string"
      ? message.content
      : message.content
          .map((b) => (b.type === "text" ? b.text : `[${b.type}]`))
          .join("");
  }
  if (message.role === "assistant") {
    return message.content
      .map((b) => (b.type === "text" ? b.text : `[toolCall:${b.name}]`))
      .join("");
  }
  return message.content
    .map((b) => (b.type === "text" ? b.text : `[${b.type}]`))
    .join("");
}

describe("projectTranscript", () => {
  it("projects user text, assistant text (thinking skipped), and tool calls/results", () => {
    const { session, events } = projectTranscript(
      chainOf([
        user("ship the fix"),
        assistant([
          { type: "thinking", thinking: "let me think" },
          { type: "text", text: "on it" },
        ]),
        assistant([
          {
            type: "tool_use",
            id: "toolu_1",
            name: "Bash",
            input: { command: "bun test" },
          },
        ]),
        user([
          {
            type: "tool_result",
            tool_use_id: "toolu_1",
            content: [{ type: "text", text: "all green" }],
          },
        ]),
        assistant([{ type: "text", text: "done, tests green" }]),
      ]),
    );
    expect(session).toEqual({
      id: SESSION_ID,
      createdAt: "2026-07-03T09:00:00.000Z",
    });
    const messages = messagesOf(events);
    expect(messages.map((m) => m.role)).toEqual([
      "user",
      "assistant",
      "assistant",
      "toolResult",
      "assistant",
    ]);
    expect(textOf(messages[0])).toBe("ship the fix");
    expect(textOf(messages[1])).toBe("on it");
    const call = messages[2];
    expect(call.role === "assistant" && call.content[0]).toMatchObject({
      type: "toolCall",
      id: "toolu_1",
      name: "Bash",
      arguments: { command: "bun test" },
    });
    const result = messages[3];
    expect(result).toMatchObject({
      role: "toolResult",
      toolCallId: "toolu_1",
      toolName: "Bash",
      isError: false,
    });
  });

  it("drops isMeta, isSidechain, and isCompactSummary entries", () => {
    const { events } = projectTranscript(
      chainOf([
        user("real input"),
        user("<local-command-caveat>Caveat: ...</local-command-caveat>", {
          isMeta: true,
        }),
        user("sidechain text", { isSidechain: true }),
        user("This session is being continued from a previous conversation…", {
          isCompactSummary: true,
        }),
      ]),
    );
    const messages = messagesOf(events);
    expect(messages).toHaveLength(1);
    expect(textOf(messages[0])).toBe("real input");
  });

  it("marks the explicit /batonlink:publish trigger and its isMeta expansion as kickoffs", () => {
    const { events } = projectTranscript(
      chainOf([
        user("real work before"),
        user(
          "<command-message>batonlink:publish</command-message>\n" +
            "<command-name>/batonlink:publish</command-name>\n" +
            "<command-args>only the schema part</command-args>",
        ),
        user(
          [
            {
              type: "text",
              text: `Base directory for this skill: /x\n\n${KICKOFF_SENTINEL}\n\nplaybook text here`,
            },
          ],
          { isMeta: true },
        ),
        assistant([{ type: "text", text: "publishing…" }]),
      ]),
    );
    expect(events.filter((e) => e.type === "kickoff")).toHaveLength(2);
    const messages = messagesOf(events);
    expect(messages.map(textOf)).toEqual(["real work before", "publishing…"]);
    // Neither the playbook nor the range description is selectable.
    expect(JSON.stringify(messages)).not.toContain(KICKOFF_SENTINEL);
    expect(JSON.stringify(messages)).not.toContain("only the schema part");
  });

  it("marks the implicit Skill-tool expansion as a kickoff (uniform sentinel rule)", () => {
    const { events } = projectTranscript(
      chainOf([
        user("publish this session please"),
        assistant([
          {
            type: "tool_use",
            id: "toolu_skill",
            name: "Skill",
            input: { skill: "batonlink:publish", args: "" },
          },
        ]),
        user([
          {
            type: "tool_result",
            tool_use_id: "toolu_skill",
            content: "Launching skill: batonlink:publish",
          },
        ]),
        user([{ type: "text", text: `${KICKOFF_SENTINEL}\n\nplaybook` }], {
          isMeta: true,
        }),
      ]),
    );
    expect(events.filter((e) => e.type === "kickoff")).toHaveLength(1);
    const messages = messagesOf(events);
    // The Skill tool chatter stays projected as ordinary tool messages.
    expect(messages.map((m) => m.role)).toEqual([
      "user",
      "assistant",
      "toolResult",
    ]);
  });

  it("treats a pasted sentinel in a plain user message as a kickoff", () => {
    const { events } = projectTranscript(
      chainOf([user(`hello ${KICKOFF_SENTINEL} world`)]),
    );
    expect(events).toEqual([{ type: "kickoff" }]);
  });

  it("normalizes non-batonlink command entries to '/name args' user messages", () => {
    const { events } = projectTranscript(
      chainOf([
        user(
          "<command-message>simplify</command-message>\n" +
            "<command-name>/simplify</command-name>\n" +
            "<command-args>the auth module</command-args>",
        ),
      ]),
    );
    const messages = messagesOf(events);
    expect(messages).toHaveLength(1);
    expect(textOf(messages[0])).toBe("/simplify the auth module");
  });

  it("drops <local-command-stdout> entries (machine output, not user input)", () => {
    const { events } = projectTranscript(
      chainOf([
        user("<local-command-stdout>Compacted </local-command-stdout>"),
      ]),
    );
    expect(events).toEqual([]);
  });

  it("projects only the active branch when the chain forks", () => {
    const [root, abandoned] = chainOf([
      user("original question"),
      assistant([{ type: "text", text: "abandoned answer" }]),
    ]);
    // A rewind: the retry chains from the root again.
    const retry = {
      type: "assistant",
      uuid: "uuid-retry",
      parentUuid: root.uuid,
      sessionId: SESSION_ID,
      timestamp: "2026-07-03T09:05:00.000Z",
      message: {
        role: "assistant",
        content: [{ type: "text", text: "kept answer" }],
      },
    } as TranscriptEntry;
    const { events } = projectTranscript([root, abandoned, retry]);
    const messages = messagesOf(events);
    expect(messages.map(textOf)).toEqual(["original question", "kept answer"]);
  });

  it("keeps pre-compact history via the logicalParentUuid bridge", () => {
    const [before1, before2] = chainOf([
      user("pre-compact work"),
      assistant([{ type: "text", text: "pre-compact answer" }]),
    ]);
    const boundary = {
      type: "system",
      subtype: "compact_boundary",
      uuid: "uuid-boundary",
      parentUuid: null,
      logicalParentUuid: before2.uuid,
      sessionId: SESSION_ID,
      compactMetadata: { trigger: "manual", preTokens: 30475 },
    } as TranscriptEntry;
    const summary = {
      type: "user",
      uuid: "uuid-summary",
      parentUuid: "uuid-boundary",
      isCompactSummary: true,
      sessionId: SESSION_ID,
      message: { role: "user", content: "Summary of the earlier portion…" },
    } as TranscriptEntry;
    const after = {
      type: "user",
      uuid: "uuid-after",
      parentUuid: "uuid-summary",
      sessionId: SESSION_ID,
      message: { role: "user", content: "post-compact question" },
    } as TranscriptEntry;
    const { events } = projectTranscript([
      before1,
      before2,
      boundary,
      summary,
      after,
    ]);
    const messages = messagesOf(events);
    expect(messages.map(textOf)).toEqual([
      "pre-compact work",
      "pre-compact answer",
      "post-compact question",
    ]);
  });

  it("walks the ancestor chain through non-message entries (attachment parents)", () => {
    const [msg] = chainOf([user("before attachment")]);
    const attachment = {
      type: "attachment",
      uuid: "uuid-att",
      parentUuid: msg.uuid,
      sessionId: SESSION_ID,
      attachment: { type: "skill_listing" },
    } as TranscriptEntry;
    const afterAttachment = {
      type: "assistant",
      uuid: "uuid-after-att",
      parentUuid: "uuid-att",
      sessionId: SESSION_ID,
      message: {
        role: "assistant",
        content: [{ type: "text", text: "reply" }],
      },
    } as TranscriptEntry;
    const { events } = projectTranscript([msg, attachment, afterAttachment]);
    expect(messagesOf(events).map(textOf)).toEqual([
      "before attachment",
      "reply",
    ]);
  });

  it("preserves images as placeholder blocks in user content", () => {
    const { events } = projectTranscript(
      chainOf([
        user([
          { type: "text", text: "see screenshot" },
          {
            type: "image",
            source: { type: "base64", media_type: "image/png", data: "aGk=" },
          },
        ]),
      ]),
    );
    const [message] = messagesOf(events);
    expect(message.role).toBe("user");
    expect(Array.isArray(message.content)).toBe(true);
    const blocks = message.content as Array<Record<string, unknown>>;
    expect(blocks[0]).toEqual({ type: "text", text: "see screenshot" });
    expect(blocks[1]).toMatchObject({ type: "image", mimeType: "image/png" });
  });

  it("carries tool_result string content and is_error", () => {
    const { events } = projectTranscript(
      chainOf([
        assistant([
          { type: "tool_use", id: "t1", name: "Bash", input: { command: "x" } },
        ]),
        user([
          {
            type: "tool_result",
            tool_use_id: "t1",
            content: "command failed",
            is_error: true,
          },
        ]),
      ]),
    );
    const result = messagesOf(events)[1];
    expect(result).toMatchObject({
      role: "toolResult",
      toolName: "Bash",
      isError: true,
    });
    expect(textOf(result)).toBe("command failed");
  });

  it("drops structural and unknown entry types (whitelist)", () => {
    const [msg] = chainOf([user("only me")]);
    const entries: TranscriptEntry[] = [
      { type: "queue-operation", operation: "enqueue" } as TranscriptEntry,
      msg,
      {
        type: "progress",
        uuid: "p1",
        parentUuid: msg.uuid,
      } as TranscriptEntry,
      { type: "last-prompt", lastPrompt: "x" } as TranscriptEntry,
      {
        type: "future-unknown-type",
        uuid: "f1",
        parentUuid: "p1",
      } as TranscriptEntry,
    ];
    const { events } = projectTranscript(entries);
    expect(messagesOf(events).map(textOf)).toEqual(["only me"]);
  });

  it("returns a null session for an empty transcript", () => {
    const { session, events } = projectTranscript([]);
    expect(session).toBeNull();
    expect(events).toEqual([]);
  });

  it("never fabricates createdAt: timestamp-less entries yield null", () => {
    const entries = chainOf([user("no timestamps here")]).map((e) => {
      const { timestamp: _drop, ...rest } = e;
      return rest as TranscriptEntry;
    });
    const { session } = projectTranscript(entries);
    expect(session).toEqual({ id: SESSION_ID, createdAt: null });
  });
});
