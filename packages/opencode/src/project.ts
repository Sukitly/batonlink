import type {
  BranchEvent,
  ImageContent,
  TextContent,
  ToolCall,
} from "@batonlink/core";
import { KICKOFF_SENTINEL } from "./kickoff.js";

/**
 * The subset of opencode SDK shapes the projection reads. Defined
 * structurally (not imported from `@opencode-ai/sdk`) so the projection is a
 * pure function testable with plain fixtures and immune to SDK type churn;
 * the real shapes are pinned by the opencode drift canary.
 */
export interface OpencodeMessagePart {
  type: string;
  /** text parts */
  text?: string;
  synthetic?: boolean;
  ignored?: boolean;
  /** tool parts */
  tool?: string;
  callID?: string;
  state?: {
    status?: string;
    input?: Record<string, unknown>;
    output?: string;
    error?: string;
  };
  /** file parts */
  mime?: string;
  url?: string;
}

export interface OpencodeMessageInfo {
  id: string;
  role: string;
  /** `true` marks a machine-generated compaction summary (dropped). */
  summary?: boolean;
}

export interface OpencodeMessage {
  info: OpencodeMessageInfo;
  parts: OpencodeMessagePart[];
}

export interface OpencodeSessionInfo {
  id: string;
  /** Session creation time (epoch ms); the publish `createdAt` source. */
  time?: { created?: number };
  /** `/undo` / revert marker; the active-branch cutoff. */
  revert?: { messageID?: string };
  parentID?: string;
}

/** The harness-side session identity for the publish payload. */
export interface OpencodeSessionIdentity {
  id: string;
  createdAt: string;
}

export interface ProjectedSession {
  /** Identity from the session's own fields, or null when `time.created` is absent. */
  session: OpencodeSessionIdentity | null;
  events: BranchEvent[];
}

/**
 * Faithfully project an opencode session (its `Session` info + ordered
 * `{ info, parts }[]` messages) into the harness-agnostic `BranchEvent[]`
 * core derives everything from. Whitelist posture: only verified
 * message roles and part types project; everything else drops, so SDK
 * evolution degrades to omission rather than error.
 *
 * - Active-branch selection first: a `revert` marker truncates the list at
 *   (and including) the reverted message — the SDK returns the full history
 *   regardless, so the cutoff is ours to apply.
 * - `{ type: "kickoff" }` for any user message whose text carries
 *   {@link KICKOFF_SENTINEL} (the `/batonlink` command expansion); the
 *   playbook body never projects.
 * - user text messages (synthetic / ignored parts dropped as context
 *   injection); user image parts become MVP placeholders;
 * - assistant text messages (a `summary: true` message is a machine
 *   compaction summary and drops wholesale);
 * - each assistant `ToolPart` splits into a one-`toolCall` assistant message
 *   plus a `toolResult`; the tool name is the registered name verbatim, so
 *   noise detection matches.
 */
export function projectSession(
  session: OpencodeSessionInfo,
  messages: readonly OpencodeMessage[],
): ProjectedSession {
  const created = session.time?.created;
  const identity: OpencodeSessionIdentity | null =
    typeof created === "number"
      ? { id: session.id, createdAt: new Date(created).toISOString() }
      : null;

  const active = truncateAtRevert(messages, session.revert?.messageID);

  const events: BranchEvent[] = [];
  for (const message of active) {
    if (message.info.role === "user") {
      projectUserMessage(message.parts, events);
    } else if (message.info.role === "assistant") {
      if (message.info.summary === true) continue; // compaction summary
      projectAssistantMessage(message.parts, events);
    }
    // other roles (system, …): dropped
  }
  return { session: identity, events };
}

/** Drop the reverted message and everything after it; no marker = no cut. */
function truncateAtRevert(
  messages: readonly OpencodeMessage[],
  cutoffId: string | undefined,
): readonly OpencodeMessage[] {
  if (!cutoffId) return messages;
  const index = messages.findIndex((m) => m.info.id === cutoffId);
  return index === -1 ? messages : messages.slice(0, index);
}

function projectUserMessage(
  parts: readonly OpencodeMessagePart[],
  events: BranchEvent[],
): void {
  // Sentinel anywhere in the message → kickoff; the command's playbook never
  // projects, and its scope description reaches the model but not the payload.
  if (
    parts.some(
      (p) =>
        p.type === "text" &&
        typeof p.text === "string" &&
        p.text.includes(KICKOFF_SENTINEL),
    )
  ) {
    events.push({ type: "kickoff" });
    return;
  }

  const blocks: (TextContent | ImageContent)[] = [];
  let hasImage = false;
  for (const part of parts) {
    if (part.type === "text") {
      // synthetic / ignored = context injection or hidden bookkeeping.
      if (part.synthetic || part.ignored) continue;
      if (typeof part.text === "string" && part.text !== "") {
        blocks.push({ type: "text", text: part.text });
      }
    } else if (
      part.type === "file" &&
      typeof part.mime === "string" &&
      part.mime.startsWith("image/")
    ) {
      hasImage = true;
      blocks.push(imageBlock(part.mime, part.url));
    }
    // non-image file parts and everything else on a user message: dropped
  }

  // A message that projected to nothing (pure context injection) must not
  // emit a phantom user message — that would shift the anchor.
  if (blocks.length === 0) return;

  const content = hasImage
    ? blocks
    : blocks.map((b) => (b.type === "text" ? b.text : "")).join("");
  events.push({ type: "message", message: { role: "user", content } });
}

function projectAssistantMessage(
  parts: readonly OpencodeMessagePart[],
  events: BranchEvent[],
): void {
  let pendingText: TextContent[] = [];
  const flushText = () => {
    if (pendingText.length > 0) {
      events.push({
        type: "message",
        message: { role: "assistant", content: pendingText },
      });
      pendingText = [];
    }
  };

  for (const part of parts) {
    if (part.type === "text") {
      // synthetic / ignored = context injection or hidden bookkeeping;
      // dropped regardless of role (the filter is role-agnostic).
      if (part.synthetic || part.ignored) continue;
      if (typeof part.text === "string" && part.text !== "") {
        pendingText.push({ type: "text", text: part.text });
      }
    } else if (part.type === "tool") {
      // Preserve order: flush buffered text before the tool call so a
      // [text, tool] message keeps its sequence.
      flushText();
      projectToolPart(part, events);
    }
    // reasoning / step-start / step-finish / snapshot / patch / agent /
    // retry / compaction / subtask / unknown: dropped (whitelist)
  }
  flushText();
}

/** Split one ToolPart into a one-`toolCall` assistant message + a `toolResult`. */
function projectToolPart(
  part: OpencodeMessagePart,
  events: BranchEvent[],
): void {
  const name = typeof part.tool === "string" ? part.tool : "unknown";
  const callId = typeof part.callID === "string" ? part.callID : "";
  const toolCall: ToolCall = {
    type: "toolCall",
    id: callId,
    name,
    arguments: asRecord(part.state?.input) ?? {},
  };
  events.push({
    type: "message",
    message: { role: "assistant", content: [toolCall] },
  });

  const state = part.state ?? {};
  let output = "";
  let isError = false;
  if (state.status === "completed") {
    output = typeof state.output === "string" ? state.output : "";
  } else if (state.status === "error") {
    output = typeof state.error === "string" ? state.error : "";
    isError = true;
  }
  // pending / running: no output yet (the in-flight publish tool itself sits
  // past the anchor and is publish noise anyway).
  events.push({
    type: "message",
    message: {
      role: "toolResult",
      toolCallId: callId,
      toolName: name,
      content: [{ type: "text", text: output }],
      isError,
    },
  });
}

/**
 * Build an image content block. A data URI yields the base64 bytes; a remote
 * or non-data URL yields only the mime (the MVP filter collapses either to
 * an `[image: <mimeType>]` placeholder, so the bytes are unused anyway).
 */
function imageBlock(mime: string, url: string | undefined): ImageContent {
  const data =
    typeof url === "string" && /^data:[^,]*;base64,/.test(url)
      ? url.slice(url.indexOf(",") + 1)
      : "";
  return { type: "image", data, mimeType: mime };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
