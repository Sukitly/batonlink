/**
 * The publish-kickoff sentinel embedded at the top of the generated
 * SKILL.md. Any transcript message carrying it projects as a kickoff event
 * (never into publishable content) — the role pi's `KICKOFF_CUSTOM_TYPE`
 * and codex's sentinel play. Same frozen value as codex's by design:
 * the recognition contracts are independent per adapter but
 * share the stem for traceability.
 *
 * Session-compat contract: the value is frozen. If it is
 * ever changed, the old value must stay recognized so historical sessions
 * keep detecting.
 */
export const KICKOFF_SENTINEL = "[[batonlink-publish-kickoff]]";

/** The publish skill name as the user invokes it (`/batonlink:publish`). */
export const PUBLISH_SKILL_NAME = "publish";

/**
 * Command names (from transcript `<command-name>` tags) that mark a publish
 * kickoff. Only the publish skill kicks off; login/logout triggers stay
 * projected like natural-language login requests (trigger
 * sentences are kept — their tool rounds are the noise). Recognition sets
 * only grow.
 */
const KICKOFF_COMMAND_NAMES = new Set(["batonlink:publish"]);

/**
 * A parsed `<command-name>` / `<command-message>` / `<command-args>` user
 * entry — the shape claude code records a user-typed slash command.
 */
export interface CommandInvocation {
  /** The command name without the leading slash, e.g. "batonlink:publish". */
  name: string;
  args: string;
}

const COMMAND_NAME_TAG = /<command-name>\s*\/?([^<]*?)\s*<\/command-name>/;
const COMMAND_ARGS_TAG = /<command-args>([\s\S]*?)<\/command-args>/;

/**
 * Parse a user entry's text as a slash-command invocation, or null when it
 * is not one. Pure triggers are pure by construction in claude code: a
 * slash command owns the whole prompt (no codex-style mixed sentences).
 */
export function parseCommandInvocation(text: string): CommandInvocation | null {
  const name = COMMAND_NAME_TAG.exec(text);
  if (!name) return null;
  const args = COMMAND_ARGS_TAG.exec(text);
  return { name: name[1], args: (args?.[1] ?? "").trim() };
}

/** Whether a command invocation is the publish kickoff trigger. */
export function isKickoffCommand(invocation: CommandInvocation): boolean {
  return KICKOFF_COMMAND_NAMES.has(invocation.name);
}

/** `<local-command-stdout>` entries are machine output, never user input. */
export function isLocalCommandOutput(text: string): boolean {
  return /^\s*<local-command-(stdout|stderr|caveat)>/.test(text);
}
