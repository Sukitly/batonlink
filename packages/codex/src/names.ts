import {
  LIST_MESSAGES_TOOL_NAME,
  PUBLISH_BATON_TOOL_NAME,
  type ToolNameBindings,
} from "@batonlink/core";
import { LOGIN_TOOL_NAME, LOGOUT_TOOL_NAME } from "@batonlink/mcp";

/**
 * The MCP server key the plugin registers under (`.mcp.json`). Codex derives
 * the effective tool names as `mcp__<key>__<tool>` and records that pair in
 * every user session (rollout `function_call` namespace, hook matchers) —
 * this value is a frozen session-compat contract like the kickoff sentinel:
 * renaming requires keeping the old-derived names recognized.
 */
export const MCP_SERVER_KEY = "batonlink";

// The bare auxiliary tool names live in the shared skeleton toolset;
// re-exported to keep this package's public surface unchanged.
export { LOGIN_TOOL_NAME, LOGOUT_TOOL_NAME };

function effective(tool: string): string {
  return `mcp__${MCP_SERVER_KEY}__${tool}`;
}

/**
 * The single injection point for name-dependent behavior: the
 * same bindings feed the tool-spec prose, the playbook generation, and the
 * snapshot's noise detection. Login/logout rounds are publish machinery too,
 * so their effective names ride along as auxiliary noise tools.
 */
export const EFFECTIVE_TOOL_NAMES = {
  listMessages: effective(LIST_MESSAGES_TOOL_NAME),
  publishBaton: effective(PUBLISH_BATON_TOOL_NAME),
  auxiliaryNoiseTools: [
    effective(LOGIN_TOOL_NAME),
    effective(LOGOUT_TOOL_NAME),
  ],
} as const satisfies ToolNameBindings;
