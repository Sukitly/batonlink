import { buildChain } from "./chain.js";
import { type FetchLike, postBaton, type SleepFn } from "./client.js";
import { EmptyContentError, MissingApiKeyError } from "./errors.js";
import { filterMvp } from "./filter.js";
import { assemblePayload } from "./payload.js";
import { type Range, resolveIndices } from "./ranges.js";
import type {
  ClientInfo,
  CreateBatonResult,
  Message,
  PublishReference,
} from "./wire.js";

export interface PublishBatonInput {
  /** Normalized, time-ordered messages projected from the harness session. */
  messages: readonly Message[];
  /** Short preview label (max 200 chars); the full purpose lives in `body`. */
  title: string;
  /** The brief body as markdown. */
  body: string;
  /**
   * Explicit 1-based inclusive selection ranges. Required on purpose: the
   * "no ranges given" default (everything before the publish trigger, minus
   * publish-noise spans) is a cross-harness tool contract that needs the
   * anchor and spans — adapters resolve it via `resolveRanges` and pass the
   * result here. A silent select-all default would republish the publish
   * machinery the contract promises to exclude.
   */
  ranges: ReadonlyArray<Range>;
  /** Producing harness, e.g. "pi". */
  harness: string;
  /**
   * The harness's own session identity, passed through verbatim so repeated
   * publishes of one session correlate server-side. Core never fabricates
   * it — only the adapter knows the real session.
   */
  sessionId: string;
  /** ISO 8601 creation time of the harness session (not the publish time). */
  sessionCreatedAt: string;
  /** Producing client identity (provenance), e.g. the extension package. */
  client?: ClientInfo;
  /** External HTTPS URL pointers to attach to the baton. */
  references?: PublishReference[];
  apiKey: string;
  baseUrl: string;
  signal?: AbortSignal;
  /** Per-request timeout override (defaults in the transport layer). */
  timeoutMs?: number;
  // Injection points (tests / determinism).
  fetch?: FetchLike;
  /**
   * Id source for chain entry ids only (payload-internal identity;
   * deterministic fakes are fine). The wire `Idempotency-Key` is minted by
   * the transport from its own random source — never from this hook.
   */
  newEntryId?: () => string;
  /** Backoff timer for the transport's bounded retry. */
  sleep?: SleepFn;
}

/**
 * Orchestrate a publish: select ranges → MVP filter → rebuild chain → assemble
 * payload → POST. Refuses before any request when the key is missing
 * ({@link MissingApiKeyError}) or nothing publishable remains
 * ({@link EmptyContentError}).
 */
export async function publishBaton(
  input: PublishBatonInput,
): Promise<CreateBatonResult> {
  if (!input.apiKey) {
    throw new MissingApiKeyError();
  }

  const indices = resolveIndices(input.ranges, input.messages.length);
  const selected = indices.map((i) => input.messages[i]);
  const filtered = filterMvp(selected);
  if (filtered.length === 0) {
    throw new EmptyContentError();
  }

  const entries = buildChain(filtered, input.newEntryId);
  const payload = assemblePayload({
    title: input.title,
    body: input.body,
    entries,
    harness: input.harness,
    sessionId: input.sessionId,
    createdAt: input.sessionCreatedAt,
    client: input.client,
    references: input.references,
  });

  // postBaton derives the User-Agent from payload.client (single provenance
  // source) and mints its own Idempotency-Key — deliberately NOT from
  // newEntryId: a deterministic entry-id fake must never control the wire
  // dedup token (server contract).
  return postBaton(payload, {
    apiKey: input.apiKey,
    baseUrl: input.baseUrl,
    fetch: input.fetch,
    signal: input.signal,
    timeoutMs: input.timeoutMs,
    sleep: input.sleep,
  });
}
