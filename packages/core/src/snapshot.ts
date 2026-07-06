import {
  type ListMessagesOptions,
  type ListMessagesResult,
  listMessages,
} from "./navigation.js";
import type { Range } from "./ranges.js";
import {
  type BranchEvent,
  computePublishableEnd,
  computePublishNoiseSpans,
  type PublishNoiseSpan,
  projectedMessages,
  type RangeSelection,
  resolveRanges,
  type ToolNameBindings,
} from "./session.js";
import type { Message } from "./wire.js";

export interface SessionSnapshotOptions {
  /**
   * The effective registered batonlink tool names in this harness — the
   * single injection point for name-dependent derivations (noise detection).
   * Adapters pass the same names they registered the tool specs with; omit
   * for the canonical names (pi).
   */
  names?: ToolNameBindings;
  /**
   * Whether the publish anchor applies. `true` for live publishing (the
   * current publish interaction is excluded — every adapter tool call);
   * `false` for archive-style consumers where nothing is "the current
   * interaction" and anchoring would silently eat the session tail.
   * Deliberately required: either default would be silently wrong for the
   * other consumer.
   */
  anchor: boolean;
}

/**
 * Everything the two tools need, bound to one projection: `list` and
 * `resolveSelection` cannot be fed a different snapshot than `messages` /
 * `publishableEnd` / `noiseSpans` were derived from, and the effective tool
 * names cannot diverge between derivations.
 */
export interface SessionSnapshot {
  /** The projected messages (kickoffs excluded), in absolute index order. */
  messages: readonly Message[];
  /** The publish anchor, or the projection length when `anchor: false`. */
  publishableEnd: number;
  /** Publish-machinery spans (kickoff rounds, batonlink tool chatter). */
  noiseSpans: readonly PublishNoiseSpan[];
  /** Windowed navigation over this snapshot (`list_messages`). */
  list(options: ListMessagesOptions): ListMessagesResult;
  /**
   * The `publish_baton` selection semantics over this snapshot: explicit
   * `{ start, end }` ranges pass through; omitted ranges default to the
   * noise-span complement up to the anchor (empty → `EmptyContentError`).
   */
  resolveSelection(
    ranges?: readonly RangeSelection[] | undefined,
  ): ReadonlyArray<Range>;
}

/**
 * Build the composition facade over one `BranchEvent[]` snapshot. This is
 * the adapter-facing entry point; the underlying derivations stay exported
 * for SDK consumers, but adapters go through here so the "same events, same
 * names everywhere" invariants hold structurally.
 */
export function sessionSnapshot(
  events: readonly BranchEvent[],
  options: SessionSnapshotOptions,
): SessionSnapshot {
  const messages = projectedMessages(events);
  const publishableEnd = options.anchor
    ? computePublishableEnd(events, options.names)
    : messages.length;
  const noiseSpans = computePublishNoiseSpans(events, options.names);
  return {
    messages,
    publishableEnd,
    noiseSpans,
    list: (listOptions) =>
      listMessages(messages, listOptions, publishableEnd, noiseSpans),
    resolveSelection: (ranges) =>
      resolveRanges(ranges, publishableEnd, noiseSpans),
  };
}
