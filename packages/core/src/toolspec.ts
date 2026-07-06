/**
 * Harness-agnostic specifications for the two batonlink tools: names, agent-
 * facing description prose, and per-parameter description strings.
 *
 * The prose is the single cross-harness source of the tool contract
 * (`index` semantics, publishNoise semantics, default-range semantics) so
 * previews and publishes behave identically no matter which harness hosts
 * the tools. Schema *construction* stays in each adapter: pi wants typebox,
 * opencode wants zod, MCP wants raw JSON Schema — there is no shared
 * construction artifact, only shared wording.
 *
 * Registered names can differ per harness (MCP servers prefix tool names,
 * e.g. `mcp__batonlink__list_messages`), so every spec builder takes the
 * effective names and interpolates cross-references; the canonical names are
 * the defaults.
 */

/**
 * The canonical batonlink tool names. Historical branches carry toolCalls
 * with these exact names and `computePublishNoiseSpans` recognizes publish
 * activity by them — they are part of the session-compat contract (like the
 * pi kickoff customType): if a tool is ever renamed, the old name must stay
 * in {@link PUBLISH_TOOL_NAME_MATCHES} so old sessions keep detecting.
 */
export const LIST_MESSAGES_TOOL_NAME = "list_messages";
export const PUBLISH_BATON_TOOL_NAME = "publish_baton";

/**
 * The detection-match set for publish-noise detection: canonical +
 * historical tool names (accumulate on rename). Internal to core —
 * `computePublishNoiseSpans` unions it with the adapter's effective
 * {@link PublishToolNames}, so adapters never assemble a match set
 * themselves. Not an instance of {@link PublishToolNames}.
 */
export const PUBLISH_TOOL_NAME_MATCHES: ReadonlySet<string> = new Set([
  LIST_MESSAGES_TOOL_NAME,
  PUBLISH_BATON_TOOL_NAME,
]);

/** The effective registered names of the two tools in a given harness. */
export interface PublishToolNames {
  listMessages: string;
  publishBaton: string;
}

export const DEFAULT_PUBLISH_TOOL_NAMES: PublishToolNames = {
  listMessages: LIST_MESSAGES_TOOL_NAME,
  publishBaton: PUBLISH_BATON_TOOL_NAME,
};

export interface ListMessagesToolSpec {
  name: string;
  label: string;
  description: string;
  promptSnippet: string;
  paramDescriptions: {
    beforeIndex: string;
    limit: string;
    includeTools: string;
  };
}

export interface PublishBatonToolSpec {
  name: string;
  label: string;
  description: string;
  promptSnippet: string;
  promptGuidelines: string[];
  paramDescriptions: {
    title: string;
    body: string;
    ranges: string;
    rangeStart: string;
    rangeEnd: string;
    references: string;
    referenceUrl: string;
    referenceTitle: string;
    referenceDescription: string;
  };
}

export function listMessagesToolSpec(
  names: Partial<PublishToolNames> = {},
): ListMessagesToolSpec {
  const { listMessages } = { ...DEFAULT_PUBLISH_TOOL_NAMES, ...names };
  return {
    name: listMessages,
    label: "List Messages",
    description:
      "Inspect a window of the current session to choose what to hand off. Read-only. Returns { total, publishableEnd, window:{from,to}, hasEarlier, messages:[{index, role, gist, publishNoise?}] }. `index` is a stable absolute position in the full session and never changes with includeTools or paging; adjacent items may skip numbers where messages are hidden. A publish range is an inclusive span over absolute indices and covers every message between its endpoints, including hidden ones. Rows marked publishNoise: true are publish machinery (batonlink tool chatter and baton-URL replies from publish rounds); default publishes exclude them. A natural-language publish request is never marked as publishNoise. Defaults to the most recent messages up to publishableEnd — the boundary before the current publish's machinery — so work done in the same turn as the request stays in view (a bare request with no other work sits after the boundary and is excluded); page earlier by passing beforeIndex = the window's `from`. gists are truncated previews; the published transcript stays verbatim.",
    promptSnippet: "Preview a window of the session to choose publish ranges",
    paramDescriptions: {
      beforeIndex:
        "Exclusive upper bound: return only messages with index < beforeIndex. Omit to start at the current publish turn; pass the previous window.from to page earlier.",
      limit: "Max rows to return (default 80).",
      includeTools:
        "Include tool-call and tool-result rows (default false: only user/assistant messages).",
    },
  };
}

export function publishBatonToolSpec(
  names: Partial<PublishToolNames> = {},
): PublishBatonToolSpec {
  const { listMessages, publishBaton } = {
    ...DEFAULT_PUBLISH_TOOL_NAMES,
    ...names,
  };
  return {
    name: publishBaton,
    label: "Publish Baton",
    description: `Publish selected session ranges as a Batonlink baton and return a shareable URL. Omit ranges to publish everything up to publishableEnd (excludes the current publish's tool chatter and publish machinery from earlier rounds; work done in the same turn as the request is kept). Call ${listMessages} first when the user wants a specific slice.`,
    promptSnippet:
      "Publish selected session ranges as a shareable Batonlink baton URL",
    promptGuidelines: [
      `Use ${publishBaton} when the user asks to publish, share, or hand off the current session.`,
      `Before ${publishBaton}, call ${listMessages} and pick { start, end } ranges; the current publish's tool chatter and rows marked publishNoise (earlier publish machinery) are excluded automatically when ranges are omitted.`,
    ],
    paramDescriptions: {
      title:
        "Short preview title for the baton (max 200 chars). A label only — lists, share cards, page heading; put the full purpose and instructions in body.",
      body: "The brief as markdown: the full purpose, key context, decisions, and recommended next steps for the receiving agent. Do not open it with an H1 that repeats title — the baton page already renders title as the heading; start with the substance.",
      ranges: `1-based inclusive range objects from ${listMessages}, e.g. [{ start: 1, end: 5 }]. Omit (or pass []) to publish everything up to publishableEnd (the boundary before the current publish's machinery; same-turn work is kept, a bare request line is not), minus publish machinery (rows marked publishNoise in ${listMessages}).`,
      rangeStart: `1-based inclusive start index from ${listMessages}.`,
      rangeEnd: `1-based inclusive end index from ${listMessages}.`,
      references:
        "Optional external HTTPS links to attach as provenance (e.g. a PR, issue, doc, or dashboard), each an object { url, title?, description? }. The service stores them verbatim and never fetches or hosts them. Omit when there is nothing to link.",
      referenceUrl:
        "The reference's absolute HTTPS URL (required; must start with https://).",
      referenceTitle: "Optional short label for the link.",
      referenceDescription: "Optional one-line note on what the link is.",
    },
  };
}
