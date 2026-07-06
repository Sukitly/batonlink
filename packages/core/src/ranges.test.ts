import { resolveIndices } from "./ranges.js";

describe("resolveIndices", () => {
  it("selects nothing for an empty ranges array (no implicit select-all)", () => {
    // Default-selection policy (omitted ranges → noise-span complement) is
    // owned by session.ts resolveRanges; resolveIndices only materializes an
    // explicit selection.
    expect(resolveIndices([], 3)).toEqual([]);
  });

  it("maps a 1-based inclusive range to 0-based indices", () => {
    expect(resolveIndices([[2, 4]], 5)).toEqual([1, 2, 3]);
  });

  it("unions overlapping/contained ranges and collapses holes", () => {
    expect(
      resolveIndices(
        [
          [1, 7],
          [11, 14],
          [12, 13],
        ],
        20,
      ),
    ).toEqual([0, 1, 2, 3, 4, 5, 6, 10, 11, 12, 13]);
  });

  it("clamps an out-of-range upper bound to the list length", () => {
    expect(resolveIndices([[3, 99]], 5)).toEqual([2, 3, 4]);
  });

  it("drops a fully out-of-range selection, yielding empty", () => {
    expect(resolveIndices([[8, 12]], 5)).toEqual([]);
  });

  it("normalizes a reversed range defensively", () => {
    expect(resolveIndices([[4, 2]], 5)).toEqual([1, 2, 3]);
  });

  it("returns [] for an empty list", () => {
    expect(resolveIndices([[1, 3]], 0)).toEqual([]);
  });
});
