/**
 * The `customType` of the `/batonlink` kickoff. The kickoff is injected via
 * `pi.sendMessage`, which pi persists as a `custom_message` session entry
 * (customType/content/display at the entry top level — not a user message):
 * the LLM reads it as context, but `projectBranch` turns it into a
 * `{ type: "kickoff" }` event instead of a message — the playbook can never
 * leak into a published transcript — and core's anchor
 * (`computePublishableEnd`) recognizes the event as the publish trigger.
 *
 * This constant is pi's kickoff *marking mechanism*; other harnesses mark
 * their kickoffs their own way and emit the same event.
 *
 * Session-compat contract: historical branches carry entries with this exact
 * customType, and the projection recognizes them by it — like the canonical
 * tool names in core's `PUBLISH_TOOL_NAME_MATCHES`, changing this value would break
 * detection in old sessions, so the old value must stay recognized if it
 * ever changes.
 */
export const KICKOFF_CUSTOM_TYPE = "batonlink-publish-kickoff";
