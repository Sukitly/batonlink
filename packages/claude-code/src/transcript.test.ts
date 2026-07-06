import { describe, expect, it } from "vitest";
import { parseTranscriptJsonl } from "./transcript.js";

describe("parseTranscriptJsonl", () => {
  it("parses one entry per line, keyed by type", () => {
    const text = [
      JSON.stringify({ type: "user", uuid: "u1", message: { role: "user" } }),
      JSON.stringify({ type: "assistant", uuid: "a1" }),
    ].join("\n");
    const entries = parseTranscriptJsonl(text);
    expect(entries.map((e) => e.type)).toEqual(["user", "assistant"]);
    expect(entries[0].uuid).toBe("u1");
  });

  it("tolerates a truncated trailing line (live concurrent write)", () => {
    const text = `${JSON.stringify({ type: "user", uuid: "u1" })}\n{"type":"assist`;
    const entries = parseTranscriptJsonl(text);
    expect(entries).toHaveLength(1);
  });

  it("skips blank lines, non-object lines, and entries without a type", () => {
    const text = [
      "",
      "42",
      '"string"',
      JSON.stringify({ notype: true }),
      JSON.stringify({ type: "progress" }),
      "  ",
    ].join("\n");
    const entries = parseTranscriptJsonl(text);
    expect(entries).toHaveLength(1);
    expect(entries[0].type).toBe("progress");
  });

  it("keeps unknown entry types for the projector's whitelist to skip", () => {
    const text = JSON.stringify({ type: "brand-new-thing", uuid: "x" });
    expect(parseTranscriptJsonl(text)).toHaveLength(1);
  });
});
