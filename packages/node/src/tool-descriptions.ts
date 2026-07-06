/**
 * Agent-facing descriptions for login/logout when a harness exposes them as
 * tools (MCP servers via `@batonlink/mcp`, opencode's in-process plugin)
 * rather than commands. They describe the device flow and the credential
 * file — node's domain — so they live here as the single cross-harness
 * source, imported by every tool-surface harness. Harnesses with a command
 * palette (pi) phrase login/logout as command descriptions instead.
 */

export const LOGIN_TOOL_DESCRIPTION =
  "Log in to Batonlink explicitly. Runs the browser device flow: a browser " +
  "opens with a pre-filled approval page and the user approves in the " +
  "Batonlink dashboard; the API key is saved locally and never appears in " +
  "the conversation. Blocks until approved, cancelled, or expired. If no " +
  "browser can open (headless), the user should set BATONLINK_API_KEY " +
  "instead. Note: publish_baton pairs automatically on first use, so call " +
  "this only when the user explicitly asks to log in / re-login, or after an " +
  "invalid-key error.";

export const LOGOUT_TOOL_DESCRIPTION =
  "Remove the locally saved Batonlink API key. Server-side revocation " +
  "happens in the Batonlink dashboard, not here.";
