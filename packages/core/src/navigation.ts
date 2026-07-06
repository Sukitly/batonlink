import { isPublishable } from "./filter.js";
import type { PublishNoiseSpan } from "./session.js";
import type {
  AssistantMessage,
  Message,
  Role,
  ToolCall,
  ToolResultMessage,
  UserMessage,
} from "./wire.js";

export interface MessageGist {
  /** 1-based absolute position in the full projected branch. */
  index: number;
  role: Role;
  gist: string;
  /**
   * Present (true) iff the row is publish machinery (kickoff turns,
   * batonlink tool chatter, baton-URL replies). Default publishes exclude
   * these rows; explicit ranges can still select them. A natural-language
   * publish request itself is not machinery and stays unmarked.
   */
  publishNoise?: true;
}

export interface ListMessagesOptions {
  /** Exclusive upper bound: return only messages with `index < beforeIndex`. */
  beforeIndex?: number;
  /** Max rows to return (default 80). Collapsed tool rows are not counted. */
  limit?: number;
  /** Include tool-call / tool-result rows (default false). */
  includeTools?: boolean;
}

export interface ListMessagesResult {
  /** Total messages in the projected branch. */
  total: number;
  /** Last index eligible to publish (excludes the current publish turn). */
  publishableEnd: number;
  /** Absolute index span of the returned rows, or null when empty. */
  window: { from: number; to: number } | null;
  /** Whether shown rows exist earlier than `window.from` (page with `beforeIndex`). */
  hasEarlier: boolean;
  messages: MessageGist[];
}

const DEFAULT_LIMIT = 80;
const TEXT_LIMIT = 80;
const RESULT_LIMIT = 60;
const ARG_LIMIT = 40;

/**
 * Windowed navigation view for `list_messages`. `index` is always the absolute
 * 1-based position in the full projection and never shifts with `includeTools`
 * or paging; hidden rows simply leave gaps in the shown indices.
 *
 * `publishableEnd` is the publish anchor (one before the current publish
 * interaction's machinery start) and `publishNoiseSpans` are the
 * publish-machinery spans, both computed over the same `BranchEvent[]` the
 * `messages` projection came from (see `session.ts`); they are passed in
 * rather than derived here because they need kickoff positions that the
 * projected messages no longer carry.
 */
export function listMessages(
  messages: readonly Message[],
  options: ListMessagesOptions,
  publishableEnd: number,
  publishNoiseSpans: readonly PublishNoiseSpan[] = [],
): ListMessagesResult {
  const total = messages.length;
  const includeTools = options.includeTools ?? false;
  const limit =
    options.limit && options.limit > 0 ? options.limit : DEFAULT_LIMIT;
  const beforeIndex = options.beforeIndex ?? publishableEnd + 1;

  const shownIndices: number[] = [];
  for (let i = 0; i < messages.length; i++) {
    const index = i + 1;
    if (index >= beforeIndex) break; // ascending; nothing further qualifies
    if (!includeTools && !isShownWhenCompact(messages[i])) continue;
    shownIndices.push(index);
  }

  const windowIndices =
    shownIndices.length > limit
      ? shownIndices.slice(shownIndices.length - limit)
      : shownIndices;

  const rows: MessageGist[] = windowIndices.map((index) => {
    const message = messages[index - 1];
    const row: MessageGist = {
      index,
      role: message.role,
      gist: messageGist(message),
    };
    if (
      publishNoiseSpans.some(({ start, end }) => index >= start && index <= end)
    ) {
      row.publishNoise = true;
    }
    return row;
  });

  const window =
    rows.length > 0
      ? { from: rows[0].index, to: rows[rows.length - 1].index }
      : null;

  return {
    total,
    publishableEnd,
    window,
    hasEarlier: windowIndices.length < shownIndices.length,
    messages: rows,
  };
}

/**
 * A row is shown in the compact (tools-hidden) view iff it would survive the
 * MVP publish filter — the predicate is {@link isPublishable}, so the
 * preview and the published result cannot drift (one definition, owned by the
 * same module as `filterMvp`).
 */
function isShownWhenCompact(message: Message): boolean {
  return isPublishable(message);
}

/** Typed truncation for navigation only; the published transcript stays verbatim. */
export function messageGist(message: Message): string {
  switch (message.role) {
    case "user":
      return truncate(userText(message.content), TEXT_LIMIT);
    case "assistant":
      return assistantGist(message.content);
    case "toolResult":
      return resultGist(message);
  }
}

function userText(content: UserMessage["content"]): string {
  if (typeof content === "string") return content;
  return content
    .map((block) =>
      block.type === "text" ? block.text : `[image: ${block.mimeType}]`,
    )
    .join(" ");
}

function assistantGist(content: AssistantMessage["content"]): string {
  const text = content
    .filter(
      (block): block is Extract<typeof block, { type: "text" }> =>
        block.type === "text",
    )
    .map((block) => block.text)
    .join(" ")
    .trim();
  const calls = content.filter(
    (block): block is ToolCall => block.type === "toolCall",
  );

  const head = text ? truncate(text, TEXT_LIMIT) : "";
  const marks = calls.map(toolCallGist).join(" ");
  return [head, marks].filter(Boolean).join(" ");
}

function toolCallGist(call: ToolCall): string {
  const command = call.arguments.command;
  if (call.name === "bash" && typeof command === "string") {
    return `→ ${call.name} ${truncate(command, ARG_LIMIT)}`;
  }
  const path = call.arguments.path;
  if (typeof path === "string") {
    return `→ ${call.name} ${path}`;
  }
  return `→ ${call.name}`;
}

function resultGist(message: ToolResultMessage): string {
  const text = message.content
    .filter(
      (block): block is Extract<typeof block, { type: "text" }> =>
        block.type === "text",
    )
    .map((block) => block.text)
    .join(" ");
  return `${message.toolName} ${message.isError ? "err" : "ok"}: ${truncate(text, RESULT_LIMIT)}`;
}

function truncate(text: string, limit: number): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  return collapsed.length <= limit
    ? collapsed
    : `${collapsed.slice(0, limit).trimEnd()}…`;
}
