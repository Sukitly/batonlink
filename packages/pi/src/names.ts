import type { ToolNameBindings } from "@batonlink/core";

/**
 * Login/logout tool names — prefixed so a bare `login` / `logout` cannot
 * collide with another extension's tools in pi's flat tool namespace. Frozen
 * session-compat values (they get recorded in session tool calls); renaming
 * requires keeping the old value recognized.
 */
export const LOGIN_TOOL_NAME = "batonlink_login";
export const LOGOUT_TOOL_NAME = "batonlink_logout";

/**
 * The publish tools keep the canonical names (omitted from the bindings →
 * defaults); the login/logout rounds are publish machinery too, so their
 * names ride along as auxiliary noise tools and never project into a baton.
 */
export const TOOL_NAME_BINDINGS = {
  auxiliaryNoiseTools: [LOGIN_TOOL_NAME, LOGOUT_TOOL_NAME],
} as const satisfies ToolNameBindings;
