import {
  LIST_MESSAGES_TOOL_NAME,
  listMessagesToolSpec,
  PUBLISH_BATON_TOOL_NAME,
  publishBatonToolSpec,
} from "@batonlink/core";
import {
  LOGIN_TOOL_DESCRIPTION,
  LOGOUT_TOOL_DESCRIPTION,
} from "@batonlink/node";

/**
 * The bare registered names of the two MCP-only auxiliary tools. Shared by
 * every MCP adapter (codex, claude code): the decorated effective forms
 * differ per harness, but the registered identifiers are the same.
 */
export const LOGIN_TOOL_NAME = "login";
export const LOGOUT_TOOL_NAME = "logout";

/**
 * The four tools as MCP `tools/list` entries. Prose comes from core's
 * tool specs (single cross-harness source); only the JSON Schema
 * construction lives here (the MCP dialect, alongside pi's typebox and
 * opencode's zod). Registered names are the bare ones — each harness
 * applies its own decoration (`mcp__batonlink__*` in codex,
 * `mcp__plugin_batonlink_batonlink__*` in claude code), which is exactly
 * the effective pair the adapters interpolate into noise detection.
 */
// Text surfaces reference the invariant: bare canonical names. The model's
// callable identifier is the bare name within the server's grouping; the
// decorated form is harness-applied and belongs only to the machine
// contract (noise detection over transcript names, EFFECTIVE_TOOL_NAMES).
const LIST_SPEC = listMessagesToolSpec();
const PUBLISH_SPEC = publishBatonToolSpec();

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export const LIST_MESSAGES_TOOL: McpToolDefinition = {
  name: LIST_MESSAGES_TOOL_NAME,
  description: LIST_SPEC.description,
  inputSchema: {
    type: "object",
    properties: {
      beforeIndex: {
        type: "integer",
        description: LIST_SPEC.paramDescriptions.beforeIndex,
      },
      limit: {
        type: "integer",
        description: LIST_SPEC.paramDescriptions.limit,
      },
      includeTools: {
        type: "boolean",
        description: LIST_SPEC.paramDescriptions.includeTools,
      },
    },
  },
};

export const PUBLISH_BATON_TOOL: McpToolDefinition = {
  name: PUBLISH_BATON_TOOL_NAME,
  description: PUBLISH_SPEC.description,
  inputSchema: {
    type: "object",
    required: ["title", "body"],
    properties: {
      title: {
        type: "string",
        description: PUBLISH_SPEC.paramDescriptions.title,
      },
      body: {
        type: "string",
        description: PUBLISH_SPEC.paramDescriptions.body,
      },
      ranges: {
        type: "array",
        description: PUBLISH_SPEC.paramDescriptions.ranges,
        items: {
          type: "object",
          required: ["start", "end"],
          properties: {
            start: {
              type: "integer",
              description: PUBLISH_SPEC.paramDescriptions.rangeStart,
            },
            end: {
              type: "integer",
              description: PUBLISH_SPEC.paramDescriptions.rangeEnd,
            },
          },
        },
      },
      references: {
        type: "array",
        description: PUBLISH_SPEC.paramDescriptions.references,
        items: {
          type: "object",
          required: ["url"],
          properties: {
            url: {
              type: "string",
              description: PUBLISH_SPEC.paramDescriptions.referenceUrl,
            },
            title: {
              type: "string",
              description: PUBLISH_SPEC.paramDescriptions.referenceTitle,
            },
            description: {
              type: "string",
              description: PUBLISH_SPEC.paramDescriptions.referenceDescription,
            },
          },
        },
      },
    },
  },
};

/**
 * Login/logout as tools (no command surface on MCP harnesses). Their prose
 * is node's single-source {@link LOGIN_TOOL_DESCRIPTION} /
 * {@link LOGOUT_TOOL_DESCRIPTION} — the behavior they describe (device flow,
 * credential file) is node's, and the opencode plugin reuses the same
 * strings for its equivalently-named tools.
 */
export const LOGIN_TOOL: McpToolDefinition = {
  name: LOGIN_TOOL_NAME,
  description: LOGIN_TOOL_DESCRIPTION,
  inputSchema: { type: "object", properties: {} },
};

export const LOGOUT_TOOL: McpToolDefinition = {
  name: LOGOUT_TOOL_NAME,
  description: LOGOUT_TOOL_DESCRIPTION,
  inputSchema: { type: "object", properties: {} },
};

export const ALL_TOOLS: McpToolDefinition[] = [
  LIST_MESSAGES_TOOL,
  PUBLISH_BATON_TOOL,
  LOGIN_TOOL,
  LOGOUT_TOOL,
];

/** Server-level guidance the host reads at initialize (first 512 chars matter). */
export const SERVER_INSTRUCTIONS = [
  LIST_SPEC.promptSnippet,
  PUBLISH_SPEC.promptSnippet,
]
  .join("\n")
  .trim();
