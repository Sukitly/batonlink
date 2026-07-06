/**
 * The current claude code session could not be located deterministically.
 * Never a fallback trigger: the tools fail loudly rather than guess a
 * session (guessing can publish someone else's conversation).
 */
export class SessionLocationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SessionLocationError";
  }
}

/** No fresh, call-correlated pointer from the bundled hook. */
export function missingPointerMessage(): string {
  return (
    "Could not identify the current claude code session: the plugin's " +
    "PreToolUse hook did not deliver a session pointer for this tool call. " +
    "This usually means hooks are disabled (disableAllHooks / " +
    "allowManagedHooksOnly) or claude code is older than 2.1.118 (no " +
    "mcp_tool hooks). Enable hooks / upgrade claude code, or reinstall the " +
    "batonlink plugin."
  );
}

/** The pointed transcript file is missing. */
export function transcriptNotFoundMessage(path: string): string {
  return (
    `Could not read the session transcript at ${path}: the file does not ` +
    "exist. The session may have been moved or cleaned up — retry from the " +
    "session you want to publish."
  );
}
