/**
 * The current codex session could not be located deterministically. Never a
 * fallback trigger: the tools fail loudly rather than guess a session
 * (guessing can publish someone else's conversation).
 */
export class SessionLocationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SessionLocationError";
  }
}

/** `tools/call` carried no session identity (incompatible codex). */
export function missingTurnMetadataMessage(): string {
  return (
    "Could not identify the current codex session: the tool call carried no " +
    "x-codex-turn-metadata session id. This codex version may be incompatible " +
    "with this batonlink plugin — try upgrading codex and the plugin."
  );
}

/** The session id resolved to no rollout file. */
export function rolloutNotFoundMessage(
  sessionId: string,
  root: string,
): string {
  return (
    `Could not find the rollout file for session ${sessionId} under ${root}. ` +
    "If codex runs with a custom CODEX_HOME, make sure it is forwarded to " +
    "the batonlink MCP server (env_vars in the server config)."
  );
}
