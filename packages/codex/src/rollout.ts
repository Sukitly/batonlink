/**
 * Tolerant line-level parsing of codex rollout JSONL
 * (`~/.codex/sessions/YYYY/MM/DD/rollout-<ts>-<uuid>.jsonl`).
 *
 * The transcript format is explicitly not a stable interface, and the file
 * is being appended to while we read it — so parsing never throws: lines
 * that are not valid JSON objects (including a truncated tail mid-write) are dropped, and unknown shapes are preserved for the projection
 * whitelist in `project.ts` to skip.
 */

/** One parsed rollout line; `payload` shape depends on `type`. */
export interface RolloutLine {
  timestamp?: string;
  type: string;
  payload?: unknown;
}

export function parseRolloutJsonl(text: string): RolloutLine[] {
  const lines: RolloutLine[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      continue; // truncated tail or garbage — normal for a live file
    }
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      continue;
    }
    const record = value as Record<string, unknown>;
    if (typeof record.type !== "string") continue;
    lines.push(record as unknown as RolloutLine);
  }
  return lines;
}
