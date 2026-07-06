/**
 * Wire contract for `POST /v1/batons`, mirrored client-side.
 *
 * These are the normalized, harness-agnostic shapes the Batonlink service
 * validates server-side (`parseCreateBatonPayload`). They intentionally drop
 * harness-only fields (pi's `timestamp`, `api`, `provider`, `usage`,
 * `stopReason`, `thinking`, tool `details`, continuity `*Signature`). This
 * package owns the contract directly; it does not import any private
 * Batonlink package.
 */

export type Role = "user" | "assistant" | "toolResult";

export interface TextContent {
  type: "text";
  text: string;
}

export interface ImageContent {
  type: "image";
  /** Base64-encoded image bytes. */
  data: string;
  /** MIME type, e.g. "image/png". */
  mimeType: string;
}

export interface ToolCall {
  type: "toolCall";
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface UserMessage {
  role: "user";
  content: string | (TextContent | ImageContent)[];
}

export interface AssistantMessage {
  role: "assistant";
  content: (TextContent | ToolCall)[];
}

export interface ToolResultMessage {
  role: "toolResult";
  /** Links back to the {@link ToolCall.id} this result answers. */
  toolCallId: string;
  toolName: string;
  content: (TextContent | ImageContent)[];
  isError: boolean;
}

export type Message = UserMessage | AssistantMessage | ToolResultMessage;

/** A single node in a published session's linear chain. */
export interface PublishEntry {
  id: string;
  parentId: string | null;
  message: Message;
}

export interface PublishSession {
  /**
   * The harness's own session identifier, passed through verbatim — stable
   * across repeated publishes of the same session so the service can
   * correlate them. Never fabricated client-side.
   */
  id: string;
  /** Producing harness, e.g. "pi". */
  harness: string;
  /** ISO 8601 creation time of the harness session (not the publish time). */
  createdAt: string;
  entries: PublishEntry[];
}

/**
 * The client that produced the baton, e.g. `@batonlink/pi` at
 * `0.1.0`. Provenance only; never used for authorization.
 */
export interface ClientInfo {
  name: string;
  version?: string | null;
}

/**
 * External HTTPS URL pointer attached to the baton. The service stores the
 * URL and this metadata verbatim; it does not fetch or host the target.
 */
export interface PublishReference {
  url: string;
  title?: string | null;
  description?: string | null;
}

/** Request body for `POST /v1/batons`. */
export interface CreateBatonPayload {
  /** Short preview label (lists, share cards, page title, H1); max 200 chars. */
  title: string;
  /**
   * The brief body as markdown. Carries the full purpose and instructions
   * for the receiving agent; `title` is only a label.
   */
  body: string;
  /** Producing client (provenance); omitted when the producer stays anonymous. */
  client?: ClientInfo;
  references?: PublishReference[];
  sessions: PublishSession[];
}

/** Successful `201` response from `POST /v1/batons`. */
export interface CreateBatonResult {
  id: string;
  url: string;
  code: string | null;
}
