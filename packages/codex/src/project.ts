import type {
  BranchEvent,
  ImageContent,
  TextContent,
  ToolCall,
} from "@batonlink/core";
import { isPureTriggerText, KICKOFF_SENTINEL } from "./kickoff.js";
import type { RolloutLine } from "./rollout.js";

/** The harness-side session identity for the publish payload. */
export interface CodexSessionIdentity {
  id: string;
  createdAt: string;
}

export interface ProjectedRollout {
  /** From `session_meta`, or null when the file carries none. */
  session: CodexSessionIdentity | null;
  events: BranchEvent[];
}

/**
 * Faithfully project a parsed rollout into the harness-agnostic
 * `BranchEvent[]` core derives everything from. Whitelist
 * posture: only shapes verified on codex 0.142.5 project; everything else
 * (reasoning, developer messages, tool_search, turn_context, event_msg
 * bookkeeping, future types) is dropped, so format evolution degrades to
 * omission rather than error.
 *
 * Emitted:
 * - `{ type: "kickoff" }` for any message carrying {@link KICKOFF_SENTINEL}
 *   (the `<skill>` injection of the generated SKILL.md);
 * - user messages **only** when mirrored by an `event_msg` `user_message`
 *   (codex's own real-input signal), which excludes AGENTS.md instructions,
 *   `<environment_context>`, and skill injections without a wrapper
 *   blocklist — except a *pure trigger* message ({@link isPureTriggerText},
 *   immediately followed by the sentinel injection), which is publish
 *   machinery and never projects;
 * - assistant text messages;
 * - `function_call` as a one-toolCall assistant message, MCP calls named
 *   `namespace__name` so noise detection matches the effective
 *   registered names;
 * - `function_call_output` as a toolResult linked by `call_id`.
 */
export function projectRollout(
  lines: readonly RolloutLine[],
): ProjectedRollout {
  let session: CodexSessionIdentity | null = null;

  // Pass 1: collect the user_message mirror multiset and sentinel positions.
  const mirrors = new Map<string, number>();
  for (const line of lines) {
    if (line.type !== "event_msg") continue;
    const payload = asRecord(line.payload);
    if (payload?.type !== "user_message") continue;
    if (typeof payload.message !== "string") continue;
    mirrors.set(payload.message, (mirrors.get(payload.message) ?? 0) + 1);
  }

  // Absolute order of response_item messages, for the pure-trigger lookahead.
  const messageItems: { index: number; text: string }[] = [];
  lines.forEach((line, index) => {
    if (line.type !== "response_item") return;
    const payload = asRecord(line.payload);
    if (payload?.type !== "message") return;
    messageItems.push({ index, text: joinText(payload.content) });
  });
  const nextMessageText = new Map<number, string>();
  for (let i = 0; i < messageItems.length - 1; i++) {
    nextMessageText.set(messageItems[i].index, messageItems[i + 1].text);
  }

  const events: BranchEvent[] = [];
  const callNames = new Map<string, string>();

  lines.forEach((line, index) => {
    if (line.type === "session_meta") {
      const payload = asRecord(line.payload);
      if (
        session === null &&
        typeof payload?.id === "string" &&
        typeof payload?.timestamp === "string"
      ) {
        session = { id: payload.id, createdAt: payload.timestamp };
      }
      return;
    }
    if (line.type !== "response_item") return;
    const payload = asRecord(line.payload);
    if (!payload) return;

    switch (payload.type) {
      case "message": {
        const text = joinText(payload.content);
        if (text.includes(KICKOFF_SENTINEL)) {
          // Any role: the playbook injection (and even a pasted sentinel) is publish machinery and never projects.
          consumeMirror(mirrors, text);
          events.push({ type: "kickoff" });
          return;
        }
        if (payload.role === "user") {
          if (!consumeMirror(mirrors, text)) return; // harness/skill injection
          if (
            isPureTriggerText(text) &&
            nextMessageText.get(index)?.includes(KICKOFF_SENTINEL)
          ) {
            return; // pure trigger — the kickoff comes from the injection
          }
          events.push({
            type: "message",
            message: { role: "user", content: userContent(payload.content) },
          });
          return;
        }
        if (payload.role === "assistant") {
          const content = textBlocks(payload.content);
          if (content.length === 0) return;
          events.push({
            type: "message",
            message: { role: "assistant", content },
          });
        }
        return; // developer & anything else: dropped
      }
      case "function_call": {
        if (typeof payload.name !== "string") return;
        const name =
          typeof payload.namespace === "string" && payload.namespace !== ""
            ? `${payload.namespace}__${payload.name}`
            : payload.name;
        const callId =
          typeof payload.call_id === "string" ? payload.call_id : "";
        callNames.set(callId, name);
        const toolCall: ToolCall = {
          type: "toolCall",
          id: callId,
          name,
          arguments: parseArguments(payload.arguments),
        };
        events.push({
          type: "message",
          message: { role: "assistant", content: [toolCall] },
        });
        return;
      }
      case "function_call_output": {
        const callId =
          typeof payload.call_id === "string" ? payload.call_id : "";
        const output =
          typeof payload.output === "string"
            ? payload.output
            : JSON.stringify(payload.output ?? "");
        events.push({
          type: "message",
          message: {
            role: "toolResult",
            toolCallId: callId,
            toolName: callNames.get(callId) ?? "unknown",
            content: [{ type: "text", text: output }],
            isError: false,
          },
        });
        return;
      }
      default:
        return; // reasoning, tool_search_*, future types: dropped
    }
  });

  return { session, events };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * Project a user message's content, preserving images as `ImageContent`
 * (the MVP filter collapses each to an `[image: <mimeType>]` placeholder,
 * same as pi). Text-only content returns a
 * plain string (pi parity: string when there is no media), so image-less
 * messages stay simple; any `input_image` promotes it to a block array.
 * `input_image.image_url` is a data URI (mime + base64) or an https URL
 * (no inline bytes — MVP only needs the mime placeholder anyway).
 */
function userContent(
  content: unknown,
): string | (TextContent | ImageContent)[] {
  if (!Array.isArray(content)) return "";
  const blocks: (TextContent | ImageContent)[] = [];
  let hasImage = false;
  for (const item of content) {
    const record = asRecord(item);
    if (!record) continue;
    if (
      (record.type === "input_text" || record.type === "output_text") &&
      typeof record.text === "string"
    ) {
      blocks.push({ type: "text", text: record.text });
    } else if (
      record.type === "input_image" &&
      typeof record.image_url === "string"
    ) {
      hasImage = true;
      blocks.push(imageBlock(record.image_url));
    }
  }
  if (!hasImage) {
    return blocks.map((b) => (b.type === "text" ? b.text : "")).join("");
  }
  return blocks;
}

/** Parse an `input_image.image_url` into an `ImageContent` block. */
function imageBlock(imageUrl: string): ImageContent {
  const dataUri = /^data:([^;,]+)(;base64)?,(.*)$/s.exec(imageUrl);
  if (dataUri) {
    return { type: "image", data: dataUri[3], mimeType: dataUri[1] };
  }
  // Remote URL: no inline bytes in the rollout; the MVP placeholder only
  // needs the mime, inferred from the extension (else a generic "image").
  const ext = /\.(png|jpe?g|gif|webp|bmp|svg)(?:[?#]|$)/i.exec(imageUrl);
  const mimeType = ext
    ? `image/${ext[1].toLowerCase().replace("jpg", "jpeg")}`
    : "image";
  return { type: "image", data: "", mimeType };
}

/** Join the text of known content items; unknown item types contribute nothing. */
function joinText(content: unknown): string {
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const item of content) {
    const record = asRecord(item);
    if (!record) continue;
    if (
      (record.type === "input_text" || record.type === "output_text") &&
      typeof record.text === "string"
    ) {
      parts.push(record.text);
    }
  }
  return parts.join("");
}

function textBlocks(content: unknown): TextContent[] {
  if (!Array.isArray(content)) return [];
  const blocks: TextContent[] = [];
  for (const item of content) {
    const record = asRecord(item);
    if (!record) continue;
    if (record.type === "output_text" && typeof record.text === "string") {
      blocks.push({ type: "text", text: record.text });
    }
  }
  return blocks;
}

/** Take one mirror occurrence for `text`; false when none is available. */
function consumeMirror(mirrors: Map<string, number>, text: string): boolean {
  const count = mirrors.get(text) ?? 0;
  if (count <= 0) return false;
  mirrors.set(text, count - 1);
  return true;
}

function parseArguments(value: unknown): Record<string, unknown> {
  if (typeof value !== "string") return {};
  try {
    const parsed = JSON.parse(value);
    return asRecord(parsed) ?? {};
  } catch {
    return {};
  }
}
