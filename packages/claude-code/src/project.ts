import type {
  BranchEvent,
  ImageContent,
  TextContent,
  ToolCall,
  ToolResultMessage,
} from "@batonlink/core";
import {
  isKickoffCommand,
  isLocalCommandOutput,
  KICKOFF_SENTINEL,
  parseCommandInvocation,
} from "./kickoff.js";
import type { TranscriptEntry } from "./transcript.js";

/** The harness-side session identity for the publish payload. */
export interface ClaudeSessionIdentity {
  id: string;
  /**
   * The first entry timestamp, or null when the transcript carries none.
   * Never fabricated: `createdAt` is the session's creation time and part
   * of its stable identity, so a missing value is the caller's error to
   * surface, not a "now" to invent.
   */
  createdAt: string | null;
}

export interface ProjectedTranscript {
  /** From the entries' own fields, or null for an empty transcript. */
  session: ClaudeSessionIdentity | null;
  events: BranchEvent[];
}

/**
 * Faithfully project a parsed transcript into the harness-agnostic
 * `BranchEvent[]` core derives everything from. Whitelist
 * posture: only verified shapes project; everything else
 * (progress, attachments, snapshots, future types) is dropped, so format
 * evolution degrades to omission rather than error.
 *
 * Two passes:
 * 1. **Active branch selection**: the ancestor chain of the last
 *    uuid-bearing entry, walked over ALL entries via
 *    `parentUuid ?? logicalParentUuid` — the chain crosses non-message
 *    entries (attachments) and compact boundaries (whose `parentUuid` is
 *    null and `logicalParentUuid` bridges to the pre-compact tail).
 *    Branches abandoned by `/rewind` or two-terminal interleave never
 *    project.
 * 2. **Whitelist projection** in file order over chain members:
 *    - `isMeta` entries drop, except sentinel carriers → kickoff (both the
 *      explicit `/batonlink:publish` and the model-invoked Skill path
 *      inject the SKILL.md this way);
 *    - `<command-name>` user entries: the batonlink publish command →
 *      kickoff (pure trigger by construction); other commands normalize to
 *      `/name args` user text; `<local-command-*>` output drops;
 *    - `isSidechain` / `isCompactSummary` entries drop;
 *    - user text/images → user messages; `tool_result` blocks →
 *      toolResult messages; assistant text → assistant messages; each
 *      `tool_use` → its own one-toolCall assistant message (the recorded
 *      name already carries the harness decoration, matching
 *      EFFECTIVE_TOOL_NAMES).
 */
export function projectTranscript(
  entries: readonly TranscriptEntry[],
): ProjectedTranscript {
  const session = sessionIdentity(entries);
  const chain = activeChain(entries);

  const events: BranchEvent[] = [];
  const callNames = new Map<string, string>();

  for (const entry of entries) {
    if (typeof entry.uuid !== "string" || !chain.has(entry.uuid)) continue;

    if (entry.type === "user") {
      projectUser(entry, events, callNames);
    } else if (entry.type === "assistant") {
      projectAssistant(entry, events, callNames);
    }
    // Everything else (system, attachment, progress, …): dropped.
  }

  return { session, events };
}

/** First entry carrying a sessionId + first carrying a timestamp. */
function sessionIdentity(
  entries: readonly TranscriptEntry[],
): ClaudeSessionIdentity | null {
  let id: string | null = null;
  let createdAt: string | null = null;
  for (const entry of entries) {
    if (id === null && typeof entry.sessionId === "string") {
      id = entry.sessionId;
    }
    if (createdAt === null && typeof entry.timestamp === "string") {
      createdAt = entry.timestamp;
    }
    if (id !== null && createdAt !== null) break;
  }
  if (id === null) return null;
  return { id, createdAt };
}

/** The ancestor chain (uuid set) of the last uuid-bearing entry. */
function activeChain(entries: readonly TranscriptEntry[]): Set<string> {
  const byUuid = new Map<string, TranscriptEntry>();
  let last: TranscriptEntry | null = null;
  for (const entry of entries) {
    if (typeof entry.uuid !== "string") continue;
    byUuid.set(entry.uuid, entry);
    last = entry;
  }
  const chain = new Set<string>();
  let cursor: TranscriptEntry | null = last;
  while (cursor && typeof cursor.uuid === "string") {
    if (chain.has(cursor.uuid)) break; // cycle guard on corrupt data
    chain.add(cursor.uuid);
    const parent = cursor.parentUuid ?? cursor.logicalParentUuid;
    cursor = typeof parent === "string" ? (byUuid.get(parent) ?? null) : null;
  }
  return chain;
}

function projectUser(
  entry: TranscriptEntry,
  events: BranchEvent[],
  callNames: Map<string, string>,
): void {
  if (entry.isSidechain === true || entry.isCompactSummary === true) return;

  const message = asRecord(entry.message);
  const content = message?.content;
  const plainText = contentText(content);

  if (plainText.includes(KICKOFF_SENTINEL)) {
    // The SKILL.md injection (isMeta on both trigger paths), or a
    // pasted sentinel: publish machinery, never projects.
    events.push({ type: "kickoff" });
    return;
  }
  if (entry.isMeta === true) return; // harness injections: never user input

  if (typeof content === "string" || plainTextOnly(content)) {
    const invocation = parseCommandInvocation(plainText);
    if (invocation) {
      if (isKickoffCommand(invocation)) {
        events.push({ type: "kickoff" });
        return;
      }
      const normalized = `/${invocation.name}${
        invocation.args ? ` ${invocation.args}` : ""
      }`;
      events.push({
        type: "message",
        message: { role: "user", content: normalized },
      });
      return;
    }
    if (isLocalCommandOutput(plainText)) return;
  }

  // tool_result blocks each become a toolResult message; remaining
  // text/image blocks form one user message.
  const blocks = Array.isArray(content) ? content : null;
  const userBlocks: (TextContent | ImageContent)[] = [];
  let hasImage = false;
  for (const item of blocks ?? []) {
    const record = asRecord(item);
    if (!record) continue;
    if (record.type === "tool_result") {
      events.push({
        type: "message",
        message: toolResultMessage(record, callNames),
      });
    } else if (record.type === "text" && typeof record.text === "string") {
      userBlocks.push({ type: "text", text: record.text });
    } else if (record.type === "image") {
      hasImage = true;
      userBlocks.push(imageBlock(record));
    }
  }

  if (typeof content === "string") {
    if (content !== "") {
      events.push({
        type: "message",
        message: { role: "user", content },
      });
    }
    return;
  }
  if (userBlocks.length === 0) return;
  events.push({
    type: "message",
    message: {
      role: "user",
      // pi parity: plain string when there is no media.
      content: hasImage
        ? userBlocks
        : userBlocks.map((b) => (b.type === "text" ? b.text : "")).join(""),
    },
  });
}

function projectAssistant(
  entry: TranscriptEntry,
  events: BranchEvent[],
  callNames: Map<string, string>,
): void {
  if (entry.isSidechain === true) return;
  const message = asRecord(entry.message);
  const content = message?.content;
  if (!Array.isArray(content)) return;

  const textBlocks: TextContent[] = [];
  for (const item of content) {
    const record = asRecord(item);
    if (!record) continue;
    if (record.type === "text" && typeof record.text === "string") {
      textBlocks.push({ type: "text", text: record.text });
    } else if (record.type === "tool_use") {
      const id = typeof record.id === "string" ? record.id : "";
      const name = typeof record.name === "string" ? record.name : "unknown";
      callNames.set(id, name);
      const toolCall: ToolCall = {
        type: "toolCall",
        id,
        name,
        arguments: asRecord(record.input) ?? {},
      };
      events.push({
        type: "message",
        message: { role: "assistant", content: [toolCall] },
      });
    }
    // thinking / future block types: dropped.
  }
  if (textBlocks.length > 0) {
    events.push({
      type: "message",
      message: { role: "assistant", content: textBlocks },
    });
  }
}

function toolResultMessage(
  block: Record<string, unknown>,
  callNames: Map<string, string>,
): ToolResultMessage {
  const toolCallId =
    typeof block.tool_use_id === "string" ? block.tool_use_id : "";
  const content: (TextContent | ImageContent)[] = [];
  if (typeof block.content === "string") {
    content.push({ type: "text", text: block.content });
  } else if (Array.isArray(block.content)) {
    for (const item of block.content) {
      const record = asRecord(item);
      if (!record) continue;
      if (record.type === "text" && typeof record.text === "string") {
        content.push({ type: "text", text: record.text });
      } else if (record.type === "image") {
        content.push(imageBlock(record));
      }
    }
  }
  return {
    role: "toolResult",
    toolCallId,
    toolName: callNames.get(toolCallId) ?? "unknown",
    content,
    isError: block.is_error === true,
  };
}

/** Claude content-block image: `{type:"image", source:{media_type, data}}`. */
function imageBlock(record: Record<string, unknown>): ImageContent {
  const source = asRecord(record.source);
  return {
    type: "image",
    data: typeof source?.data === "string" ? source.data : "",
    mimeType:
      typeof source?.media_type === "string" ? source.media_type : "image",
  };
}

/** The concatenated text of a string or text-block content value. */
function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const item of content) {
    const record = asRecord(item);
    if (record?.type === "text" && typeof record.text === "string") {
      parts.push(record.text);
    }
  }
  return parts.join("");
}

/** Whether block content is text-only (command tags never carry media). */
function plainTextOnly(content: unknown): boolean {
  if (!Array.isArray(content)) return false;
  return content.every((item) => asRecord(item)?.type === "text");
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
