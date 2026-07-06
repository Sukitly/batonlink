/**
 * The MCP tool definitions live in the harness-agnostic skeleton
 * (`@batonlink/mcp`) — both MCP adapters register the same bare-name
 * toolset. Re-exported here so `@batonlink/codex`'s public surface
 * includes them.
 */
export {
  ALL_TOOLS,
  LIST_MESSAGES_TOOL,
  LOGIN_TOOL,
  LOGOUT_TOOL,
  type McpToolDefinition,
  PUBLISH_BATON_TOOL,
  SERVER_INSTRUCTIONS,
} from "@batonlink/mcp";
