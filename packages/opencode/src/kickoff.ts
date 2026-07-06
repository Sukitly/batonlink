import { buildPublishKickoff } from "@batonlink/core";

/**
 * The publish-kickoff sentinel embedded at the top of the `/batonlink`
 * command template. The resulting user message carrying it projects as a
 * kickoff event (never into publishable content) — the role pi's
 * `KICKOFF_CUSTOM_TYPE` and the codex / claude code sentinels play.
 *
 * Session-compat contract: the value is frozen — the same
 * string as the other adapters, recognized independently per harness. If it
 * ever changes, the old value must stay recognized so historical sessions
 * keep detecting.
 */
export const KICKOFF_SENTINEL = "[[batonlink-publish-kickoff]]";

/**
 * opencode substitutes `$ARGUMENTS` with the command's argument string at
 * run time. Building the template with the placeholder lets
 * core's single-source kickoff carry the user's scope description.
 */
const ARGUMENTS_PLACEHOLDER = "$ARGUMENTS";

/**
 * The `/batonlink` command template: a sentinel line (so the resulting user
 * message projects as a kickoff, never into publishable content) plus
 * core's publish playbook with the scope placeholder. Built at config-hook
 * time from core's single-source builder — no generated SKILL.md and no
 * freshness check, the gen-skill pipeline's purpose met in a stronger form.
 *
 * opencode's command-template processor executes `` !`cmd` `` shell
 * injection, inlines `@file`, and expands `$1..$N`. The
 * playbook text is free of all of those (frozen by kickoff.test.ts), so it
 * embeds directly and only the intended `$ARGUMENTS` is substituted.
 */
export function buildPublishCommandTemplate(): string {
  return `${KICKOFF_SENTINEL}\n${buildPublishKickoff(ARGUMENTS_PLACEHOLDER)}`;
}
