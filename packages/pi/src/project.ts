import type {
  BranchEvent,
  ImageContent,
  TextContent,
  ToolCall,
} from "@batonlink/core";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { KICKOFF_CUSTOM_TYPE } from "./kickoff.js";

/**
 * Faithfully project a pi session branch (`ctx.sessionManager.getBranch()`)
 * into the harness-agnostic `BranchEvent[]` core derives everything from
 * (projection, publish anchor, noise spans — see core `session.ts`).
 *
 * Emitted:
 * - `{ type: "message" }` for `user` / `assistant` / `toolResult` messages,
 *   including tool calls and tool results (MVP filtering happens later in
 *   `@batonlink/core`);
 * - `{ type: "kickoff" }` for `/batonlink` kickoffs (`custom_message`
 *   entries matching {@link KICKOFF_CUSTOM_TYPE}) — the playbook content
 *   itself never projects.
 *
 * Dropped: other non-message entries, pi-only message roles
 * (`bashExecution`, `custom`, `branchSummary`, `compactionSummary`),
 * assistant `thinking` blocks, and pi-only fields (timestamps, provider
 * telemetry, continuity signatures, tool `details`).
 */
export function projectBranch(entries: readonly SessionEntry[]): BranchEvent[] {
  const events: BranchEvent[] = [];

  for (const entry of entries) {
    if (
      entry.type === "custom_message" &&
      entry.customType === KICKOFF_CUSTOM_TYPE
    ) {
      events.push({ type: "kickoff" });
      continue;
    }
    if (entry.type !== "message") continue;
    const message = entry.message;

    switch (message.role) {
      case "user": {
        const content =
          typeof message.content === "string"
            ? message.content
            : projectMedia(message.content);
        events.push({ type: "message", message: { role: "user", content } });
        break;
      }
      case "assistant": {
        const content: (TextContent | ToolCall)[] = [];
        for (const block of message.content) {
          if (block.type === "text") {
            content.push({ type: "text", text: block.text });
          } else if (block.type === "toolCall") {
            content.push({
              type: "toolCall",
              id: block.id,
              name: block.name,
              arguments: block.arguments,
            });
          }
          // thinking: dropped
        }
        events.push({
          type: "message",
          message: { role: "assistant", content },
        });
        break;
      }
      case "toolResult":
        events.push({
          type: "message",
          message: {
            role: "toolResult",
            toolCallId: message.toolCallId,
            toolName: message.toolName,
            content: projectMedia(message.content),
            isError: message.isError,
          },
        });
        break;
      // pi-only roles (bashExecution/custom/branchSummary/compactionSummary): dropped
    }
  }

  return events;
}

/** Project a pi text/image content array, stripping signatures. */
function projectMedia(
  content: ReadonlyArray<
    | { type: "text"; text: string }
    | { type: "image"; data: string; mimeType: string }
  >,
): (TextContent | ImageContent)[] {
  const blocks: (TextContent | ImageContent)[] = [];
  for (const block of content) {
    if (block.type === "text") {
      blocks.push({ type: "text", text: block.text });
    } else {
      blocks.push({
        type: "image",
        data: block.data,
        mimeType: block.mimeType,
      });
    }
  }
  return blocks;
}
