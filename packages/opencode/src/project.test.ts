/**
 * Projection fixtures for the session shapes:
 * revert truncation, compaction summary, synthetic/ignored parts, ToolPart
 * split, image placeholders, sentinel kickoff, and whitelist drops.
 */
import type { BranchEvent } from "@batonlink/core";
import { describe, expect, it } from "vitest";
import { KICKOFF_SENTINEL } from "./kickoff.js";
import {
  type OpencodeMessage,
  type OpencodeMessagePart,
  type OpencodeSessionInfo,
  projectSession,
} from "./project.js";

const SESSION: OpencodeSessionInfo = {
  id: "ses_1",
  time: { created: 1783000000000 },
};

function userMsg(id: string, parts: OpencodeMessagePart[]): OpencodeMessage {
  return { info: { id, role: "user" }, parts };
}
function asstMsg(
  id: string,
  parts: OpencodeMessagePart[],
  summary?: boolean,
): OpencodeMessage {
  return { info: { id, role: "assistant", summary }, parts };
}
function textPart(
  text: string,
  extra: Partial<OpencodeMessagePart> = {},
): OpencodeMessagePart {
  return { type: "text", text, ...extra };
}
function roles(events: BranchEvent[]): string[] {
  return events.map((e) => (e.type === "message" ? e.message.role : "kickoff"));
}

describe("projectSession — identity", () => {
  it("derives identity from time.created", () => {
    expect(projectSession(SESSION, []).session).toEqual({
      id: "ses_1",
      createdAt: new Date(1783000000000).toISOString(),
    });
  });

  it("returns null identity when time.created is absent", () => {
    expect(projectSession({ id: "ses_x" }, []).session).toBeNull();
  });
});

describe("projectSession — messages", () => {
  it("projects user and assistant text, dropping step scaffolding", () => {
    const { events } = projectSession(SESSION, [
      userMsg("m1", [textPart("hello")]),
      asstMsg("m2", [
        { type: "step-start" },
        textPart("hi back"),
        { type: "step-finish" },
      ]),
    ]);
    expect(events).toEqual([
      { type: "message", message: { role: "user", content: "hello" } },
      {
        type: "message",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "hi back" }],
        },
      },
    ]);
  });

  it("marks a sentinel-bearing user message as a kickoff and drops its body", () => {
    const { events } = projectSession(SESSION, [
      userMsg("m1", [
        textPart(`${KICKOFF_SENTINEL}\nThe user wants to publish…`),
      ]),
    ]);
    expect(events).toEqual([{ type: "kickoff" }]);
  });

  it("drops synthetic/ignored text and never emits a phantom message", () => {
    const { events } = projectSession(SESSION, [
      userMsg("m1", [
        textPart("context", { synthetic: true }),
        textPart("real"),
      ]),
      userMsg("m2", [textPart("hidden", { ignored: true })]),
    ]);
    expect(events).toEqual([
      { type: "message", message: { role: "user", content: "real" } },
    ]);
  });

  it("projects a user image file part as an MVP placeholder block", () => {
    const { events } = projectSession(SESSION, [
      userMsg("m1", [
        textPart("see"),
        { type: "file", mime: "image/png", url: "data:image/png;base64,QUJD" },
      ]),
    ]);
    expect(events[0]).toEqual({
      type: "message",
      message: {
        role: "user",
        content: [
          { type: "text", text: "see" },
          { type: "image", data: "QUJD", mimeType: "image/png" },
        ],
      },
    });
  });

  it("drops non-image file parts", () => {
    const { events } = projectSession(SESSION, [
      userMsg("m1", [
        textPart("doc"),
        { type: "file", mime: "application/pdf", url: "x" },
      ]),
    ]);
    expect(events).toEqual([
      { type: "message", message: { role: "user", content: "doc" } },
    ]);
  });
});

describe("projectSession — tool parts", () => {
  it("splits a completed ToolPart into a toolCall message and a toolResult", () => {
    const { events } = projectSession(SESSION, [
      asstMsg("m1", [
        {
          type: "tool",
          tool: "list_messages",
          callID: "c1",
          state: { status: "completed", input: { limit: 5 }, output: "OK" },
        },
      ]),
    ]);
    expect(events).toEqual([
      {
        type: "message",
        message: {
          role: "assistant",
          content: [
            {
              type: "toolCall",
              id: "c1",
              name: "list_messages",
              arguments: { limit: 5 },
            },
          ],
        },
      },
      {
        type: "message",
        message: {
          role: "toolResult",
          toolCallId: "c1",
          toolName: "list_messages",
          content: [{ type: "text", text: "OK" }],
          isError: false,
        },
      },
    ]);
  });

  it("marks an errored tool result", () => {
    const { events } = projectSession(SESSION, [
      asstMsg("m1", [
        {
          type: "tool",
          tool: "bash",
          callID: "c2",
          state: { status: "error", input: {}, error: "boom" },
        },
      ]),
    ]);
    expect(events[1]).toEqual({
      type: "message",
      message: {
        role: "toolResult",
        toolCallId: "c2",
        toolName: "bash",
        content: [{ type: "text", text: "boom" }],
        isError: true,
      },
    });
  });

  it("preserves order of interleaved assistant text and tool parts", () => {
    const { events } = projectSession(SESSION, [
      asstMsg("m1", [
        textPart("before"),
        {
          type: "tool",
          tool: "read",
          callID: "c",
          state: { status: "completed", output: "R" },
        },
        textPart("after"),
      ]),
    ]);
    expect(roles(events)).toEqual([
      "assistant",
      "assistant",
      "toolResult",
      "assistant",
    ]);
    const first = events[0];
    const last = events[3];
    expect(
      first.type === "message" &&
        first.message.role === "assistant" &&
        first.message.content,
    ).toEqual([{ type: "text", text: "before" }]);
    expect(
      last.type === "message" &&
        last.message.role === "assistant" &&
        last.message.content,
    ).toEqual([{ type: "text", text: "after" }]);
  });
});

describe("projectSession — active branch and whitelist", () => {
  it("drops a machine compaction summary message", () => {
    const { events } = projectSession(SESSION, [
      userMsg("m1", [textPart("q")]),
      asstMsg("m2", [textPart("summary")], true),
    ]);
    expect(events).toEqual([
      { type: "message", message: { role: "user", content: "q" } },
    ]);
  });

  it("truncates at the revert marker, inclusive", () => {
    const { events } = projectSession(
      { ...SESSION, revert: { messageID: "m3" } },
      [
        userMsg("m1", [textPart("keep-1")]),
        asstMsg("m2", [textPart("keep-2")]),
        userMsg("m3", [textPart("reverted-3")]),
        asstMsg("m4", [textPart("reverted-4")]),
      ],
    );
    expect(roles(events)).toEqual(["user", "assistant"]);
  });

  it("ignores a revert marker matching no message", () => {
    const { events } = projectSession(
      { ...SESSION, revert: { messageID: "nope" } },
      [userMsg("m1", [textPart("x")])],
    );
    expect(events).toHaveLength(1);
  });

  it("drops synthetic/ignored assistant text (role-agnostic filter)", () => {
    const { events } = projectSession(SESSION, [
      asstMsg("m1", [
        textPart("injected", { synthetic: true }),
        textPart("real answer"),
        textPart("hidden", { ignored: true }),
      ]),
    ]);
    expect(events).toEqual([
      {
        type: "message",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "real answer" }],
        },
      },
    ]);
  });

  it("drops unknown roles and non-whitelisted part types", () => {
    const { events } = projectSession(SESSION, [
      { info: { id: "m1", role: "system" }, parts: [textPart("sys")] },
      asstMsg("m2", [
        { type: "reasoning", text: "think" },
        { type: "patch" },
        { type: "snapshot" },
      ]),
    ]);
    expect(events).toEqual([]);
  });
});
