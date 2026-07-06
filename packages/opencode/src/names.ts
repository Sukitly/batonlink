import {
  LIST_MESSAGES_TOOL_NAME,
  PUBLISH_BATON_TOOL_NAME,
  type ToolNameBindings,
} from "@batonlink/core";

/**
 * The two publish tools keep the canonical names. opencode registers custom
 * tools in a flat namespace with no server-grouping decoration (unlike MCP's
 * `mcp__<server>__<tool>`), and the canonical names are distinctive enough
 * to keep — so noise detection needs no name injection, exactly like pi. The
 * names are also the cross-harness recognition contract
 * (`PUBLISH_TOOL_NAME_MATCHES`) and the docs vocabulary.
 */
export { LIST_MESSAGES_TOOL_NAME, PUBLISH_BATON_TOOL_NAME };

/**
 * Login/logout tool names — prefixed because opencode's flat namespace has
 * no server grouping to shield a bare `login` / `logout` from colliding with
 * built-ins or other plugins (a same-named custom tool silently wins). These
 * are frozen session-compat values (they get recorded in user session tool
 * calls); renaming requires keeping the old value recognized.
 */
export const LOGIN_TOOL_NAME = "batonlink_login";
export const LOGOUT_TOOL_NAME = "batonlink_logout";

/**
 * The publish command injected via the `config` hook. Frozen contract value
 * (its expansion carries the kickoff sentinel into user sessions). login /
 * logout are agent-invocable tools, not commands.
 */
export const PUBLISH_COMMAND_NAME = "batonlink";

/**
 * The single injection point for name-dependent noise detection:
 * the publish tools use canonical names (omitted → defaults), and the
 * login/logout rounds are publish machinery too, so their names ride along
 * as auxiliary noise tools.
 */
export const TOOL_NAME_BINDINGS = {
  auxiliaryNoiseTools: [LOGIN_TOOL_NAME, LOGOUT_TOOL_NAME],
} as const satisfies ToolNameBindings;
