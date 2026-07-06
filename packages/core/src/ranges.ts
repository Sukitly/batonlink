/** A 1-based inclusive selection range `[start, end]`. */
export type Range = readonly [number, number];

/**
 * Materialize explicit 1-based inclusive ranges into a sorted, deduplicated
 * list of 0-based indices into a message list of `length` items.
 *
 * This is pure selection math — it has no default-selection policy. "What to
 * select when the caller provided no ranges" (the noise-span complement up
 * to `publishableEnd`) is a cross-harness product contract owned solely by
 * `session.ts` {@link resolveRanges}; an empty `ranges` here simply selects
 * nothing.
 *
 * - Each range is normalized (reversed bounds swapped) and clamped to
 *   `[1, length]`; fully out-of-range ranges contribute nothing.
 * - Overlapping or contained ranges union; holes between selected ranges
 *   collapse naturally because the result is a flat index set.
 */
export function resolveIndices(
  ranges: ReadonlyArray<Range>,
  length: number,
): number[] {
  if (length <= 0) return [];

  const selected = new Set<number>();
  for (const [a, b] of ranges) {
    const lo = Math.max(1, Math.min(a, b));
    const hi = Math.min(length, Math.max(a, b));
    for (let i = lo; i <= hi; i++) {
      selected.add(i - 1);
    }
  }

  return [...selected].sort((x, y) => x - y);
}
