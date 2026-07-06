/**
 * Tolerant JSONL parsing over live rollout files: unknown shapes are kept
 * as-is for the projection whitelist to skip; unparseable lines (a truncated
 * tail is normal while codex is writing) are dropped without error.
 */
import { describe, expect, it } from "vitest";
import { parseRolloutJsonl } from "./rollout.js";

describe("parseRolloutJsonl", () => {
  it("parses one object per line", () => {
    const text = [
      '{"timestamp":"t1","type":"session_meta","payload":{"id":"s1"}}',
      '{"timestamp":"t2","type":"response_item","payload":{"type":"message"}}',
    ].join("\n");
    const lines = parseRolloutJsonl(text);
    expect(lines).toHaveLength(2);
    expect(lines[0].type).toBe("session_meta");
  });

  it("skips blank lines and a truncated trailing line", () => {
    const text = [
      '{"type":"session_meta","payload":{"id":"s1"}}',
      "",
      '{"type":"response_item","payload":{"type":"message"',
    ].join("\n");
    const lines = parseRolloutJsonl(text);
    expect(lines).toHaveLength(1);
  });

  it("skips lines that are valid JSON but not objects", () => {
    const lines = parseRolloutJsonl('42\n"str"\nnull\n{"type":"x"}');
    expect(lines).toHaveLength(1);
    expect(lines[0].type).toBe("x");
  });

  it("returns [] for empty input", () => {
    expect(parseRolloutJsonl("")).toEqual([]);
  });
});
