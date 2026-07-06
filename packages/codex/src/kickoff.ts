/**
 * The publish-kickoff sentinel embedded at the top of the generated
 * SKILL.md. Any rollout message carrying it projects as a kickoff event
 * (never into publishable content), which is how the codex adapter marks
 * the `$batonlink` trigger — the role pi's `KICKOFF_CUSTOM_TYPE` plays.
 *
 * Session-compat contract: the value is frozen. If it is
 * ever changed, the old value must stay recognized so historical sessions
 * keep detecting.
 */
export const KICKOFF_SENTINEL = "[[batonlink-publish-kickoff]]";

/**
 * The publish skill name as the user mentions it. The plugin name carries
 * the brand, so bundled skills use verb names (`batonlink:publish` rather
 * than the redundant `batonlink:batonlink`). Codex accepts both mention
 * sigils (`$` in the CLI skills surface, `@` in the plugins surface — both
 * verified on 0.142.5), optionally namespaced by the plugin name;
 * {@link isPureTriggerText} recognizes them all, plus the historical
 * `batonlink` skill name (recognition sets only grow).
 */
export const PUBLISH_SKILL_NAME = "publish";

/** The canonical mention form used in docs and prose. */
export const PUBLISH_SKILL_MENTION = `$${PUBLISH_SKILL_NAME}`;

const PURE_TRIGGER_PATTERN = new RegExp(
  `^[$@](?:[a-z0-9-]+:)?(?:${PUBLISH_SKILL_NAME}|batonlink)\\b`,
);

/**
 * Whether a user message *starts* with the batonlink skill mention. Such a
 * message immediately followed by the sentinel skill injection is a pure
 * trigger and is not projected (the range description still reaches the
 * model — same semantics as pi's kickoff args). A mixed sentence embedding
 * the mention stays projected (silently dropping work content is worse
 * than leaking a one-line trigger).
 *
 * Only relevant for repo/user-scoped skill installs: plugin-bundled skills
 * load via a model-side file read (no `<skill>` injection, so no sentinel
 * message follows and the trigger stays projected — the NL-trigger posture).
 */
export function isPureTriggerText(text: string): boolean {
  return PURE_TRIGGER_PATTERN.test(text.trimStart());
}
