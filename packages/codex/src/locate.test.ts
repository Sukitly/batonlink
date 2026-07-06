/**
 * Deterministic rollout-file location from the `_meta` session id: the id is
 * a uuidv7, so its embedded timestamp derives the local date directory
 * directly; a bounded walk of the sessions tree is the fallback (midnight /
 * timezone edges, non-v7 ids). Never guesses: no hit → null (the caller
 * raises `SessionLocationError` with the searched root).
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { codexHome, locateRolloutFile } from "./locate.js";

/** Build a uuidv7-shaped id whose 48-bit prefix encodes `ms`. */
function uuidAt(ms: number, suffix = "7412-8a0f-d9c9c4a49471"): string {
  const hex = ms.toString(16).padStart(12, "0");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${suffix}`;
}

/** The local date parts codex uses for its YYYY/MM/DD session dirs. */
function localDateParts(ms: number): [string, string, string] {
  const d = new Date(ms);
  return [
    String(d.getFullYear()),
    String(d.getMonth() + 1).padStart(2, "0"),
    String(d.getDate()).padStart(2, "0"),
  ];
}

describe("codexHome", () => {
  it("prefers CODEX_HOME over the default ~/.codex", () => {
    expect(codexHome({ CODEX_HOME: "/custom" }, "/home/u")).toBe("/custom");
    expect(codexHome({}, "/home/u")).toBe(join("/home/u", ".codex"));
    expect(codexHome({ CODEX_HOME: "  " }, "/home/u")).toBe(
      join("/home/u", ".codex"),
    );
  });
});

describe("locateRolloutFile", () => {
  let home: string;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "blk-locate-"));
  });
  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
  });

  function plant(ms: number, id: string, dateParts?: [string, string, string]) {
    const [y, m, d] = dateParts ?? localDateParts(ms);
    const dir = join(home, "sessions", y, m, d);
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `rollout-2026-07-03T11-48-58-${id}.jsonl`);
    writeFileSync(file, "{}\n");
    return file;
  }

  it("finds the file in the uuidv7-derived date directory", () => {
    const ms = Date.UTC(2026, 6, 3, 3, 48, 58);
    const id = uuidAt(ms);
    const file = plant(ms, id);
    expect(locateRolloutFile(home, id)).toBe(file);
  });

  it("falls back to walking the sessions tree when the date dir misses", () => {
    const ms = Date.UTC(2026, 6, 3, 3, 48, 58);
    const id = uuidAt(ms);
    // Planted under a different date than the uuid timestamp implies.
    const file = plant(ms, id, ["2026", "01", "15"]);
    expect(locateRolloutFile(home, id)).toBe(file);
  });

  it("locates non-uuidv7 ids via the walk", () => {
    const id = "not-a-uuid-but-a-session-id";
    const file = plant(Date.now(), id, ["2025", "12", "31"]);
    expect(locateRolloutFile(home, id)).toBe(file);
  });

  it("returns null when nothing matches (caller reports, never guesses)", () => {
    plant(Date.now(), uuidAt(Date.now()));
    expect(locateRolloutFile(home, uuidAt(Date.now() + 999999))).toBeNull();
  });

  it("returns null when the sessions root does not exist", () => {
    expect(
      locateRolloutFile(join(home, "nope"), uuidAt(Date.now())),
    ).toBeNull();
  });
});
