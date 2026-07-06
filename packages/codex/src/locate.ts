import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

/**
 * Resolve the codex home directory: `CODEX_HOME` (forwarded into the MCP
 * server via the plugin's `env_vars`, whose default child env carries
 * almost nothing) falling back to `~/.codex`.
 */
export function codexHome(
  env: Record<string, string | undefined>,
  homedir: string,
): string {
  const custom = env.CODEX_HOME?.trim();
  return custom ? custom : join(homedir, ".codex");
}

/**
 * Locate the rollout file for a session id under `<home>/sessions`.
 *
 * Fast path: session ids are uuidv7, whose 48-bit prefix is the creation
 * time in ms — that derives the local `YYYY/MM/DD` directory codex files
 * sessions under. The day before/after cover midnight and timezone edges;
 * a bounded walk of the sessions tree is the last resort (also the non-v7
 * path). Filenames end with `-<sessionId>.jsonl`, so a match is exact —
 * this never selects "some other" session; no hit returns null.
 */
export function locateRolloutFile(
  home: string,
  sessionId: string,
): string | null {
  const root = join(home, "sessions");
  if (!existsSync(root)) return null;
  const suffix = `-${sessionId}.jsonl`;

  const ms = uuidv7Millis(sessionId);
  if (ms !== null) {
    for (const dayOffset of [0, -1, 1]) {
      const date = new Date(ms + dayOffset * 86_400_000);
      const dir = join(
        root,
        String(date.getFullYear()),
        String(date.getMonth() + 1).padStart(2, "0"),
        String(date.getDate()).padStart(2, "0"),
      );
      const hit = findInDir(dir, suffix);
      if (hit) return hit;
    }
  }

  return walk(root, suffix, 0);
}

function findInDir(dir: string, suffix: string): string | null {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return null;
  }
  for (const entry of entries) {
    if (entry.endsWith(suffix)) return join(dir, entry);
  }
  return null;
}

/** sessions/YYYY/MM/DD is 3 levels deep; cap the walk accordingly. */
function walk(dir: string, suffix: string, depth: number): string | null {
  let entries: import("node:fs").Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isFile() && entry.name.endsWith(suffix)) return path;
    if (entry.isDirectory() && depth < 3) {
      const hit = walk(path, suffix, depth + 1);
      if (hit) return hit;
    }
  }
  return null;
}

/** Extract the ms timestamp of a uuidv7, or null when the shape is off. */
function uuidv7Millis(id: string): number | null {
  const match = /^([0-9a-f]{8})-([0-9a-f]{4})-7/i.exec(id);
  if (!match) return null;
  return Number.parseInt(match[1] + match[2], 16);
}
