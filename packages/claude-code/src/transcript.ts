/**
 * One line of a claude code transcript (`~/.claude/projects/<slug>/<id>.jsonl`).
 * The format is explicitly not a stable interface, so only the fields the
 * projector consumes are typed; everything else rides along untyped and the
 * whitelist ignores it.
 */
export interface TranscriptEntry {
  type: string;
  uuid?: string;
  parentUuid?: string | null;
  /** Set on `system/compact_boundary`: the pre-compact chain bridge. */
  logicalParentUuid?: string;
  sessionId?: string;
  timestamp?: string;
  /** Harness-injected content (caveats, skill expansions) — never user input. */
  isMeta?: boolean;
  /** Legacy in-file subagent lines. */
  isSidechain?: boolean;
  /** The machine-generated compaction summary. */
  isCompactSummary?: boolean;
  subtype?: string;
  /** The Anthropic-API-shaped message for user/assistant entries. */
  message?: unknown;
  [key: string]: unknown;
}

/**
 * Parse transcript JSONL tolerantly: blank/unparseable lines are skipped
 * (the tail line of a live file is routinely mid-write), as is anything
 * that is not an object with a string `type`. Unknown types are kept — the
 * projector's whitelist is the single place that decides what matters.
 */
export function parseTranscriptJsonl(text: string): TranscriptEntry[] {
  const entries: TranscriptEntry[] = [];
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (trimmed === "") continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      continue; // truncated tail / corrupt line: tolerate, never throw
    }
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      !Array.isArray(parsed) &&
      typeof (parsed as Record<string, unknown>).type === "string"
    ) {
      entries.push(parsed as TranscriptEntry);
    }
  }
  return entries;
}
