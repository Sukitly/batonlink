import type { ImageContent, Message, TextContent, ToolCall } from "./wire.js";

type ContentBlock = TextContent | ImageContent | ToolCall;

function imagePlaceholder(mimeType: string): TextContent {
  return { type: "text", text: `[image: ${mimeType}]` };
}

/**
 * Apply MVP Layer 2 filtering to a content array:
 * - keep `TextContent` verbatim (kept messages are never rewritten);
 * - collapse each maximal run of consecutive `ImageContent` into one
 *   `[image: <mimeType>]` placeholder (first image's mime);
 * - drop `ToolCall`.
 */
function filterContent(blocks: readonly ContentBlock[]): TextContent[] {
  const result: TextContent[] = [];
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    if (block.type === "text") {
      result.push({ type: "text", text: block.text });
    } else if (block.type === "image") {
      result.push(imagePlaceholder(block.mimeType));
      while (i + 1 < blocks.length && blocks[i + 1].type === "image") {
        i++;
      }
    }
    // toolCall: dropped
  }
  return result;
}

/** Whether a filtered content array still carries any publishable text. */
function carriesText(content: readonly TextContent[]): boolean {
  return content.some((block) => block.text.trim().length > 0);
}

/**
 * MVP Layer 2 filter: keep verbatim user/assistant text, drop all tool content.
 *
 * - `toolResult` messages are dropped entirely.
 * - `user`/`assistant` content is filtered per {@link filterContent}; images
 *   become `[image: <mimeType>]` placeholders, tool calls are removed.
 * - Messages whose filtered content carries no non-whitespace text are
 *   dropped as a whole: empty arrays, empty/whitespace-only strings, and
 *   provider-emitted empty text blocks alongside tool calls all count as "no
 *   content", so a purely tool-calling assistant turn disappears even when
 *   the provider padded it with an empty text block. The emptiness check is
 *   message-level only — kept messages keep every block verbatim.
 *
 * The result contains only `user`/`assistant` messages with publishable text
 * (image-only messages survive via their non-empty placeholder).
 */
/**
 * Whether a single message would survive {@link filterMvp}, i.e. contributes
 * verbatim content to a published baton. This is the one “carries publishable
 * content” predicate: it is derived from `filterMvp` itself so a view built on
 * it (e.g. the extension's compact `list_messages` rows) can never drift from
 * what a publish would actually carry.
 */
export function isPublishable(message: Message): boolean {
  return filterMvp([message]).length > 0;
}

export function filterMvp(messages: readonly Message[]): Message[] {
  const result: Message[] = [];

  for (const message of messages) {
    if (message.role === "toolResult") continue;

    if (message.role === "user" && typeof message.content === "string") {
      if (message.content.trim().length > 0) {
        result.push({ role: "user", content: message.content });
      }
      continue;
    }

    const content = filterContent(message.content as ContentBlock[]);
    if (!carriesText(content)) continue;
    result.push({ role: message.role, content });
  }

  return result;
}
