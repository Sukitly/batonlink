import type { Message, PublishEntry } from "./wire.js";

/**
 * Default id source: the WebCrypto global (Node ≥ 19, browsers, workers).
 * Deliberately not `node:crypto` — this package is pure protocol and must
 * not carry the SDK's only Node runtime coupling.
 */
export const defaultNewId = (): string => globalThis.crypto.randomUUID();

/**
 * Rebuild a linear publish chain from time-ordered messages: the first entry is
 * the root (`parentId=null`), each subsequent entry points at its predecessor.
 *
 * Ids are freshly generated; pi's original ids/parentIds are not reused because
 * filtering breaks the source tree.
 */
export function buildChain(
  messages: readonly Message[],
  newId: () => string = defaultNewId,
): PublishEntry[] {
  const entries: PublishEntry[] = [];
  let parentId: string | null = null;

  for (const message of messages) {
    const id = newId();
    entries.push({ id, parentId, message });
    parentId = id;
  }

  return entries;
}
