/**
 * Fixtures mirror the rollout shapes verified on codex 0.142.5:
 * `session_meta`, `response_item` message / function_call (bare
 * name + `namespace`) / function_call_output, and the `event_msg`
 * `user_message` mirror that separates real user input from harness /
 * skill injections.
 */
import { describe, expect, it } from "vitest";
import { KICKOFF_SENTINEL, PUBLISH_SKILL_MENTION } from "./kickoff.js";
import { projectRollout } from "./project.js";
import type { RolloutLine } from "./rollout.js";

const meta = (
  id = "s1",
  timestamp = "2026-07-03T03:48:58.000Z",
): RolloutLine => ({
  type: "session_meta",
  payload: { id, timestamp, cwd: "/w", originator: "codex-tui" },
});

const userItem = (text: string): RolloutLine => ({
  type: "response_item",
  payload: {
    type: "message",
    role: "user",
    content: [{ type: "input_text", text }],
  },
});

const userEvent = (message: string): RolloutLine => ({
  type: "event_msg",
  payload: { type: "user_message", message, images: [] },
});

const userItemRaw = (content: unknown[]): RolloutLine => ({
  type: "response_item",
  payload: { type: "message", role: "user", content },
});

/** A real user prompt: the response_item plus its event_msg mirror. */
const realUser = (text: string): RolloutLine[] => [
  userItem(text),
  userEvent(text),
];

const assistantItem = (text: string): RolloutLine => ({
  type: "response_item",
  payload: {
    type: "message",
    role: "assistant",
    content: [{ type: "output_text", text }],
  },
});

const functionCall = (
  name: string,
  namespace?: string,
  callId = "call_1",
): RolloutLine => ({
  type: "response_item",
  payload: {
    type: "function_call",
    name,
    ...(namespace === undefined ? {} : { namespace }),
    arguments: '{"note":"x"}',
    call_id: callId,
  },
});

const functionOutput = (callId = "call_1", output = "ok"): RolloutLine => ({
  type: "response_item",
  payload: { type: "function_call_output", call_id: callId, output },
});

const skillInjection = (body: string): RolloutLine =>
  // The SKILL.md content arrives as a separate user
  // message wrapped in <skill>, with no user_message mirror.
  userItem(`<skill>\n<name>batonlink</name>\n${body}\n</skill>`);

describe("projectRollout session identity", () => {
  it("extracts id and createdAt from session_meta", () => {
    const { session } = projectRollout([meta("abc", "2026-01-01T00:00:00Z")]);
    expect(session).toEqual({ id: "abc", createdAt: "2026-01-01T00:00:00Z" });
  });

  it("returns null identity when session_meta is missing", () => {
    const { session } = projectRollout([...realUser("hi")]);
    expect(session).toBeNull();
  });
});

describe("projectRollout user-input discrimination", () => {
  it("projects only user messages mirrored by a user_message event", () => {
    const { events } = projectRollout([
      meta(),
      userItem("# AGENTS.md instructions\n<INSTRUCTIONS>…</INSTRUCTIONS>"),
      userItem("<environment_context>…</environment_context>"),
      ...realUser("review my tests"),
      assistantItem("sure"),
    ]);
    expect(events).toEqual([
      {
        type: "message",
        message: { role: "user", content: "review my tests" },
      },
      {
        type: "message",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "sure" }],
        },
      },
    ]);
  });

  it("consumes one mirror per occurrence so repeated texts stay correct", () => {
    const { events } = projectRollout([
      ...realUser("hi"),
      userItem("hi"), // injected duplicate without a second mirror
      ...realUser("hi"),
    ]);
    expect(events).toHaveLength(2);
  });
});

describe("projectRollout kickoff", () => {
  it("turns the sentinel-bearing skill injection into a kickoff event", () => {
    const { events } = projectRollout([
      ...realUser("publish rows 1-2"),
      skillInjection(`${KICKOFF_SENTINEL}\nplaybook body`),
    ]);
    expect(events).toEqual([
      {
        type: "message",
        message: { role: "user", content: "publish rows 1-2" },
      },
      { type: "kickoff" },
    ]);
  });

  it("recognizes the sentinel in any role (even a pasted user message)", () => {
    const { events } = projectRollout([
      ...realUser(`please ignore: ${KICKOFF_SENTINEL}`),
    ]);
    expect(events).toEqual([{ type: "kickoff" }]);
  });

  it("drops the pure trigger message preceding the sentinel injection", () => {
    const { events } = projectRollout([
      ...realUser(`${PUBLISH_SKILL_MENTION} only the last 3 rows`),
      skillInjection(KICKOFF_SENTINEL),
    ]);
    expect(events).toEqual([{ type: "kickoff" }]);
  });

  it("accepts @ and plugin-namespaced mention forms as pure triggers", () => {
    for (const mention of [
      "@publish",
      "@batonlink:publish",
      "$batonlink:publish",
      "@batonlink", // historical skill name stays recognized
      "$batonlink:batonlink",
    ]) {
      const { events } = projectRollout([
        ...realUser(`${mention} the schema discussion`),
        skillInjection(KICKOFF_SENTINEL),
      ]);
      expect(events, mention).toEqual([{ type: "kickoff" }]);
    }
    // Similar-but-different skill names never match.
    const { events } = projectRollout([
      ...realUser("$publisher foo"),
      skillInjection(KICKOFF_SENTINEL),
    ]);
    expect(events).toHaveLength(2);
  });

  it("keeps a mixed sentence that embeds the mention", () => {
    const text = `fix the bug first, then ${PUBLISH_SKILL_MENTION}`;
    const { events } = projectRollout([
      ...realUser(text),
      skillInjection(KICKOFF_SENTINEL),
    ]);
    expect(events).toEqual([
      { type: "message", message: { role: "user", content: text } },
      { type: "kickoff" },
    ]);
  });

  it("keeps a $batonlink-prefixed message NOT followed by the injection", () => {
    const text = `${PUBLISH_SKILL_MENTION} but the skill did not load`;
    const { events } = projectRollout([...realUser(text), assistantItem("hm")]);
    expect(events[0]).toEqual({
      type: "message",
      message: { role: "user", content: text },
    });
  });
});

describe("projectRollout tool calls", () => {
  it("projects an MCP function_call as an assistant toolCall named namespace__name", () => {
    const { events } = projectRollout([
      functionCall("publish_baton", "mcp__batonlink", "call_9"),
    ]);
    expect(events).toEqual([
      {
        type: "message",
        message: {
          role: "assistant",
          content: [
            {
              type: "toolCall",
              id: "call_9",
              name: "mcp__batonlink__publish_baton",
              arguments: { note: "x" },
            },
          ],
        },
      },
    ]);
  });

  it("keeps the bare name for native calls without a namespace", () => {
    const { events } = projectRollout([functionCall("exec_command")]);
    expect(events[0]).toMatchObject({
      message: { content: [{ name: "exec_command" }] },
    });
  });

  it("projects function_call_output as a toolResult linked by call_id", () => {
    const { events } = projectRollout([
      functionCall("exec_command", undefined, "call_7"),
      functionOutput("call_7", "Wall time: 0.1s\nOutput: done"),
    ]);
    expect(events[1]).toEqual({
      type: "message",
      message: {
        role: "toolResult",
        toolCallId: "call_7",
        toolName: "exec_command",
        content: [{ type: "text", text: "Wall time: 0.1s\nOutput: done" }],
        isError: false,
      },
    });
  });

  it("tolerates malformed function_call arguments", () => {
    const { events } = projectRollout([
      {
        type: "response_item",
        payload: {
          type: "function_call",
          name: "probe",
          arguments: "{not json",
          call_id: "c",
        },
      },
    ]);
    expect(events[0]).toMatchObject({
      message: { content: [{ type: "toolCall", arguments: {} }] },
    });
  });
});

describe("projectRollout user images", () => {
  it("text + image → block array with an ImageContent (data URI)", () => {
    const { events } = projectRollout([
      userItemRaw([
        { type: "input_text", text: "see this" },
        { type: "input_image", image_url: "data:image/png;base64,AAAA" },
      ]),
      userEvent("see this"),
    ]);
    expect(events).toEqual([
      {
        type: "message",
        message: {
          role: "user",
          content: [
            { type: "text", text: "see this" },
            { type: "image", data: "AAAA", mimeType: "image/png" },
          ],
        },
      },
    ]);
  });

  it("image-only → block array, not an empty-string message", () => {
    const { events } = projectRollout([
      userItemRaw([
        { type: "input_image", image_url: "data:image/jpeg;base64,ZZ" },
      ]),
      userEvent(""),
    ]);
    expect(events).toEqual([
      {
        type: "message",
        message: {
          role: "user",
          content: [{ type: "image", data: "ZZ", mimeType: "image/jpeg" }],
        },
      },
    ]);
  });

  it("remote image URL → mime from extension, no inline bytes", () => {
    const { events } = projectRollout([
      userItemRaw([
        { type: "input_text", text: "look" },
        { type: "input_image", image_url: "https://x.test/p.JPG?v=1" },
      ]),
      userEvent("look"),
    ]);
    expect(events[0]).toMatchObject({
      message: {
        content: [
          { type: "text", text: "look" },
          { type: "image", data: "", mimeType: "image/jpeg" },
        ],
      },
    });
  });

  it("text-only stays a plain string (pi parity)", () => {
    const { events } = projectRollout([...realUser("just text")]);
    expect(events).toEqual([
      { type: "message", message: { role: "user", content: "just text" } },
    ]);
  });
});

describe("projectRollout fork / compact shapes", () => {
  it("fork: two session_meta lines — the fork's own (first) wins", () => {
    const { session, events } = projectRollout([
      {
        type: "session_meta",
        payload: {
          id: "fork-id",
          forked_from_id: "source-id",
          timestamp: "2026-07-03T08:13:08Z",
        },
      },
      {
        type: "session_meta",
        payload: { id: "source-id", timestamp: "2026-07-03T08:05:42Z" },
      },
      ...realUser("hi"),
    ]);
    expect(session).toEqual({
      id: "fork-id",
      createdAt: "2026-07-03T08:13:08Z",
    });
    expect(events).toHaveLength(1);
  });

  it("compact: the compacted view is dropped; the full history stays", () => {
    const { events } = projectRollout([
      meta(),
      ...realUser("original work"),
      assistantItem("done"),
      {
        type: "compacted",
        payload: {
          replacement_history: [{ type: "message" }, { type: "compaction" }],
        },
      },
      { type: "event_msg", payload: { type: "context_compacted" } },
      ...realUser("after compact"),
    ]);
    expect(
      events.map((e) => (e.type === "message" ? e.message.role : "K")),
    ).toEqual(["user", "assistant", "user"]);
  });
});

describe("projectRollout whitelist", () => {
  it("drops reasoning, developer messages, tool_search, turn_context, unknown types", () => {
    const { events } = projectRollout([
      meta(),
      { type: "turn_context", payload: {} },
      { type: "response_item", payload: { type: "reasoning" } },
      {
        type: "response_item",
        payload: {
          type: "message",
          role: "developer",
          content: [{ type: "input_text", text: "<permissions…>" }],
        },
      },
      { type: "response_item", payload: { type: "tool_search_call" } },
      { type: "response_item", payload: { type: "brand_new_thing" } },
      { type: "event_msg", payload: { type: "token_count" } },
      ...realUser("hi"),
    ]);
    expect(events).toEqual([
      { type: "message", message: { role: "user", content: "hi" } },
    ]);
  });

  it("skips assistant messages with no text content", () => {
    const { events } = projectRollout([
      {
        type: "response_item",
        payload: { type: "message", role: "assistant", content: [] },
      },
    ]);
    expect(events).toEqual([]);
  });
});
