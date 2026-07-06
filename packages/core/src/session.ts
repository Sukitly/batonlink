import { EmptyContentError } from "./errors.js";
import type { Range } from "./ranges.js";
import {
  PUBLISH_TOOL_NAME_MATCHES,
  type PublishToolNames,
} from "./toolspec.js";
import type { Message } from "./wire.js";

/**
 * The harness-agnostic session model every adapter projects its branch into.
 *
 * A faithful projection emits, in branch order:
 * - `{ type: "message" }` for every entry that occupies an absolute index in
 *   the publishable projection (user / assistant / toolResult, normalized);
 * - `{ type: "kickoff" }` for every publish-kickoff trigger (the harness's
 *   `/batonlink` equivalent). Kickoffs never project — the playbook can never
 *   be selected by any range — but their *position* is what the anchor and
 *   the noise detection segment blocks on, which is exactly the information
 *   a plain `Message[]` cannot carry;
 * - nothing for anything else (harness-only entries, non-projected roles).
 *
 * How a kickoff is marked is each harness's own business (pi persists a
 * `custom_message` entry with a known customType); core only consumes the
 * result. Everything downstream — `publishableEnd`, noise spans, absolute
 * indices — derives from this one sequence, so the "span indices never drift
 * from list_messages indices" invariant holds structurally.
 */
export type BranchEvent =
  | { type: "kickoff" }
  | { type: "message"; message: Message };

/** 1-based inclusive bounds in projected absolute indices. */
export interface PublishNoiseSpan {
  start: number;
  end: number;
}

/** The public `{ start, end }` range shape shared by every harness's tool API. */
export interface RangeSelection {
  start: number;
  end: number;
}

/**
 * The effective batonlink tool names in a harness, as fed to noise
 * detection: the {@link PublishToolNames} pair plus any auxiliary batonlink
 * tools whose rounds are also publish machinery (login / logout in MCP
 * harnesses). Harnesses without such tools (pi: login is a command,
 * not a tool) omit the extras.
 */
export interface ToolNameBindings extends Partial<PublishToolNames> {
  auxiliaryNoiseTools?: readonly string[];
}

/** The projected messages: every message event, in order (kickoffs skipped). */
export function projectedMessages(events: readonly BranchEvent[]): Message[] {
  const messages: Message[] = [];
  for (const event of events) {
    if (event.type === "message") messages.push(event.message);
  }
  return messages;
}

/**
 * The effective batonlink tool-name set — canonical/historical matches
 * ({@link PUBLISH_TOOL_NAME_MATCHES}) unioned with the adapter's effective
 * names and auxiliary noise tools. The anchor and noise-span derivations
 * share it so both segment the publish machinery at the same boundary.
 */
function buildPublishToolNameSet(names: ToolNameBindings): Set<string> {
  const toolNames = new Set<string>(PUBLISH_TOOL_NAME_MATCHES);
  if (names.listMessages !== undefined) toolNames.add(names.listMessages);
  if (names.publishBaton !== undefined) toolNames.add(names.publishBaton);
  for (const aux of names.auxiliaryNoiseTools ?? []) toolNames.add(aux);
  return toolNames;
}

/**
 * Compute the publish anchor over the projected event sequence.
 *
 * `publishableEnd` = the number of projected messages before the current
 * publish interaction's *machinery* starts — i.e. one before the final
 * block's {@link computePublishNoiseSpans} span start, so the anchor and the
 * noise spans are measured at the same boundary. The sequence is segmented
 * into blocks at trigger events (kickoff or user message); the final block
 * decides:
 *
 * - **Kickoff block**: the whole block is machinery, so the anchor sits
 *   before the block — the `/batonlink` playbook turn is excluded and
 *   kickoffs never project anyway.
 * - **Natural-language block with real work before its batonlink call**: the
 *   anchor sits before that first call, so the trigger sentence and the
 *   pre-call work in a mixed "fix it then publish" turn stay in the default
 *   publish (dropping work content is worse than leaking a one-line
 *   trigger). Only the tool chatter and baton-URL reply — the span from the
 *   call onward — are excluded.
 * - **Natural-language block whose trigger stands alone** (a bare "publish
 *   this" with nothing between it and the call, or no batonlink call in the
 *   stream yet): the anchor falls back to before the trigger. A lone request
 *   is not publishable content on its own, so a session that is only the
 *   publish turn still raises {@link EmptyContentError} instead of
 *   handing off a one-word baton.
 *
 * Multi-turn publish interactions: the final block is the user's
 * latest reply; the agent's earlier clarifying question sits in the prior
 * kickoff block and is excluded by {@link computePublishNoiseSpans}.
 *
 * Falls back to the full projection length (exclude nothing) when the
 * sequence has no trigger.
 */
export function computePublishableEnd(
  events: readonly BranchEvent[],
  names: ToolNameBindings = {},
): number {
  const toolNames = buildPublishToolNameSet(names);
  let projected = 0;
  let hasTrigger = false;
  let finalIsKickoff = false;
  /** Projected count at the final block's trigger (kickoff / no-call anchor). */
  let finalAnchorBefore = 0;
  /** First batonlink tool-call index in the final NL block, if any. */
  let finalToolSignal: number | null = null;

  for (const event of events) {
    const isKickoff = event.type === "kickoff";
    const isUserTurn =
      event.type === "message" && event.message.role === "user";
    if (isKickoff || isUserTurn) {
      hasTrigger = true;
      finalIsKickoff = isKickoff;
      finalAnchorBefore = projected;
      finalToolSignal = null;
    }
    if (event.type === "message") {
      projected += 1;
      if (
        !finalIsKickoff &&
        finalToolSignal === null &&
        hasTrigger &&
        event.message.role === "assistant" &&
        event.message.content.some(
          (block) => block.type === "toolCall" && toolNames.has(block.name),
        )
      ) {
        finalToolSignal = projected;
      }
    }
  }

  if (!hasTrigger) return projected;
  // The trigger occupies index `finalAnchorBefore + 1`; only move the anchor
  // past it when at least one projected message sits between the trigger and
  // the call (real same-turn work). A lone trigger stays excluded so the lone-request rule
  // holds and no bare-request baton is published.
  if (
    !finalIsKickoff &&
    finalToolSignal !== null &&
    finalToolSignal > finalAnchorBefore + 2
  ) {
    return finalToolSignal - 1;
  }
  return finalAnchorBefore;
}

/**
 * Detect publish-noise spans over the projected event sequence: the
 * messages generated by the publish machinery itself — kickoff playbook
 * turns, batonlink tool chatter, and the agent's baton-URL replies — so they
 * can be excluded from default publishes and flagged in `list_messages`.
 *
 * "Noise", not "round": a span deliberately does NOT cover everything that
 * belongs to a publish round. A natural-language publish request (possibly a
 * mixed "fix it then publish" sentence) and pre-publish work stay unmarked.
 *
 * The sequence is segmented into blocks at trigger events (the same blocks
 * {@link computePublishableEnd} segments on: a kickoff or a user message).
 * Within a block, membership is positional — content is never
 * inspected, because the leaking messages ("Published baton: …") are
 * ordinary text with no reliable signal:
 *
 * - **Kickoff block** (signal A: the trigger is a kickoff): every message in
 *   the block is publish machinery — the whole block is the span.
 * - **Natural-language block** (signal B: some assistant message carries a
 *   toolCall matching a batonlink tool name): the span starts at the first such
 *   assistant message and runs to block end. Messages before it — the user's
 *   own publish request and any real work in a mixed work-then-publish turn —
 *   stay out: silently dropping work content is worse than leaking a
 *   one-line trigger.
 *
 * Spans never straddle `publishableEnd`: the final block's span begins at or
 * after `publishableEnd + 1` (exactly `+1` when that block had same-turn work,
 * later when a lone trigger anchored before itself and left a one-message
 * trigger gap), and every earlier span lies fully within `[1, publishableEnd]`.
 * Known limit: an
 * earlier natural-language round whose first turn had no tool call (the
 * agent only asked a clarifying question) carries neither signal and goes
 * undetected.
 *
 * Matching covers the canonical/historical names
 * ({@link PUBLISH_TOOL_NAME_MATCHES}) unioned with `names` — the same
 * effective {@link PublishToolNames} pair the spec builders take. Harnesses
 * that register the tools under different effective names (MCP prefixes)
 * pass the pair they registered; canonical inclusion is structural, so
 * sessions that saw both forms keep detecting.
 */
export function computePublishNoiseSpans(
  events: readonly BranchEvent[],
  names: ToolNameBindings = {},
): PublishNoiseSpan[] {
  const toolNames = buildPublishToolNameSet(names);

  const spans: PublishNoiseSpan[] = [];
  let projected = 0;
  let inBlock = false;
  let kickoffBlock = false;
  /** First projected index in the current block (span start for kickoffs). */
  let blockStart: number | null = null;
  /** First batonlink tool-call message (span start for NL blocks). */
  let toolSignalStart: number | null = null;

  const closeBlock = () => {
    if (inBlock) {
      const start = kickoffBlock ? blockStart : toolSignalStart;
      if (start !== null) spans.push({ start, end: projected });
    }
    kickoffBlock = false;
    blockStart = null;
    toolSignalStart = null;
  };

  for (const event of events) {
    const isKickoff = event.type === "kickoff";
    const isUserTurn =
      event.type === "message" && event.message.role === "user";
    if (isKickoff || isUserTurn) {
      // Trigger handling precedes projection counting: a user trigger
      // message belongs to the block it opens, never to the previous one.
      closeBlock();
      inBlock = true;
      kickoffBlock = isKickoff;
    }

    if (event.type === "message") {
      projected += 1;
      if (inBlock && blockStart === null) blockStart = projected;
      if (
        toolSignalStart === null &&
        event.message.role === "assistant" &&
        event.message.content.some(
          (block) => block.type === "toolCall" && toolNames.has(block.name),
        )
      ) {
        toolSignalStart = projected;
      }
    }
  }
  closeBlock();
  return spans;
}

/**
 * Adapt the public `{ start, end }` ranges of the tool API to core's
 * `[start, end]` tuples. When ranges are omitted (or empty), the default is
 * the complement of the publish-noise spans within `[1, publishableEnd]`:
 * everything before the current publish interaction, minus earlier publish
 * machinery. Spans never straddle `publishableEnd` (see
 * {@link computePublishNoiseSpans}), so a span either bounds a complement
 * gap or lies entirely beyond the anchor. An empty default region raises
 * {@link EmptyContentError}.
 */
export function resolveRanges(
  ranges: readonly RangeSelection[] | undefined,
  publishableEnd: number,
  publishNoiseSpans: readonly PublishNoiseSpan[],
): ReadonlyArray<Range> {
  if (ranges && ranges.length > 0) {
    return ranges.map(({ start, end }) => [start, end] as const);
  }
  const defaults: Range[] = [];
  let cursor = 1;
  for (const { start, end } of publishNoiseSpans) {
    if (start > publishableEnd) break; // current-round span, beyond the anchor
    if (start > cursor) defaults.push([cursor, start - 1]);
    cursor = Math.max(cursor, end + 1);
  }
  if (cursor <= publishableEnd) defaults.push([cursor, publishableEnd]);
  if (defaults.length === 0) throw new EmptyContentError();
  return defaults;
}
