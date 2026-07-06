import { InvalidReferenceError } from "./errors.js";
import type { PublishReference } from "./wire.js";

/** True only for a well-formed absolute `https:` URL. */
function isHttpsUrl(raw: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return false;
  }
  return parsed.protocol === "https:";
}

/**
 * Parse untrusted `references` tool input into the wire {@link PublishReference}
 * shape, applying the light client-side guardrail the service expects:
 *
 * - the value (when present) must be an array of objects;
 * - each `url` must be a well-formed `https:` URL (the service stores the URL
 *   verbatim and never fetches it, so the check is a fail-fast for typos, not
 *   a security boundary);
 * - `title` / `description` are optional strings and are dropped when absent.
 *
 * Pure: it validates shape and throws {@link InvalidReferenceError} on bad
 * input, never touching the network or echoing the URL. Adapters call it at
 * the tool boundary — before any pairing side effect — so a malformed link
 * never costs the user a browser round. Returns `undefined` when nothing
 * usable was provided, matching the "omit when empty" payload convention.
 */
export function parseReferences(
  value: unknown,
): PublishReference[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) {
    throw new InvalidReferenceError("references must be an array");
  }

  const references: PublishReference[] = [];
  for (const item of value) {
    if (typeof item !== "object" || item === null) {
      throw new InvalidReferenceError(
        "each reference must be an object with an https url",
      );
    }
    const { url, title, description } = item as Record<string, unknown>;
    if (typeof url !== "string" || !isHttpsUrl(url)) {
      throw new InvalidReferenceError();
    }
    if (title !== undefined && title !== null && typeof title !== "string") {
      throw new InvalidReferenceError("reference title must be a string");
    }
    if (
      description !== undefined &&
      description !== null &&
      typeof description !== "string"
    ) {
      throw new InvalidReferenceError("reference description must be a string");
    }
    references.push({
      url,
      ...(typeof title === "string" ? { title } : {}),
      ...(typeof description === "string" ? { description } : {}),
    });
  }

  return references.length > 0 ? references : undefined;
}
