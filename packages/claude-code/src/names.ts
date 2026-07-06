import {
  LIST_MESSAGES_TOOL_NAME,
  PUBLISH_BATON_TOOL_NAME,
  type ToolNameBindings,
} from "@batonlink/core";
import { LOGIN_TOOL_NAME, LOGOUT_TOOL_NAME } from "@batonlink/mcp";

/**
 * The plugin name and the MCP server key inside its `.mcp.json`. Claude
 * code derives the effective tool names as
 * `mcp__plugin_<plugin>_<serverKey>__<tool>` and records that
 * decoration in every user transcript (`tool_use.name`) — the pair is a
 * frozen session-compat contract like the kickoff sentinel: renaming
 * requires keeping the old-derived names recognized.
 */
export const PLUGIN_NAME = "batonlink";
export const MCP_SERVER_KEY = "batonlink";

/**
 * How the plugin's own `hooks.json` must reference the bundled server in
 * `mcp_tool` hooks: the plugin-qualified form (the bare key
 * reports "not connected").
 */
export const HOOKS_SERVER_REF = `plugin:${PLUGIN_NAME}:${MCP_SERVER_KEY}`;

/** The internal hook-rendezvous tool (the out-of-band channel's endpoint). */
export const SESSION_POINTER_TOOL_NAME = "session_pointer";

function effective(tool: string): string {
  return `mcp__plugin_${PLUGIN_NAME}_${MCP_SERVER_KEY}__${tool}`;
}

/** The PreToolUse matcher covering every tool of the bundled server. */
export const HOOKS_TOOL_MATCHER = `mcp__plugin_${PLUGIN_NAME}_${MCP_SERVER_KEY}__.*`;

/**
 * The single injection point for name-dependent behavior: the
 * same bindings feed the playbook generation and the snapshot's noise
 * detection. Login/logout rounds are publish machinery too, as is any
 * anomalous model-side call of the internal pointer tool.
 */
export const EFFECTIVE_TOOL_NAMES = {
  listMessages: effective(LIST_MESSAGES_TOOL_NAME),
  publishBaton: effective(PUBLISH_BATON_TOOL_NAME),
  auxiliaryNoiseTools: [
    effective(LOGIN_TOOL_NAME),
    effective(LOGOUT_TOOL_NAME),
    effective(SESSION_POINTER_TOOL_NAME),
  ],
} as const satisfies ToolNameBindings;
