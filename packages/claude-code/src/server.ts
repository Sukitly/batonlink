import { existsSync, readFileSync } from "node:fs";
import { type FetchLike, type SleepFn, sessionSnapshot } from "@batonlink/core";
import {
  type BatonlinkMcpServerDeps,
  createBatonlinkMcpServer,
  type ExtraToolRegistration,
  type LoadedSession,
  type McpToolDefinition,
  SERVER_INSTRUCTIONS,
} from "@batonlink/mcp";
import { defaultDeviceName } from "@batonlink/node";
import type { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CLIENT_INFO } from "./client-info.js";
import {
  missingPointerMessage,
  SessionLocationError,
  transcriptNotFoundMessage,
} from "./errors.js";
import { EFFECTIVE_TOOL_NAMES, SESSION_POINTER_TOOL_NAME } from "./names.js";
import { projectTranscript } from "./project.js";
import { parseTranscriptJsonl } from "./transcript.js";

/** How-to-retry hints, phrased for the MCP surface (no command palette). */
const LOGIN_HINT = "Ask the agent to run the batonlink login tool,";
const RELOGIN_HINT = "ask the agent to run the batonlink login tool again";

export const SESSION_POINTER_TOOL: McpToolDefinition = {
  name: SESSION_POINTER_TOOL_NAME,
  description:
    "Internal rendezvous endpoint for the batonlink plugin's bundled " +
    "PreToolUse hook, which delivers the calling session's identity before " +
    "every batonlink tool call. Not for model use: a delivery is only " +
    "consumable by the one tool call whose harness-assigned tool_use_id it " +
    "names, which the model cannot know in advance.",
  inputSchema: {
    type: "object",
    required: ["session_id", "transcript_path", "tool_use_id"],
    properties: {
      session_id: { type: "string", description: "Current session id." },
      transcript_path: {
        type: "string",
        description: "Absolute path to the session's transcript JSONL.",
      },
      tool_use_id: {
        type: "string",
        description: "The tool_use id of the call this pointer is for.",
      },
    },
  },
};

/**
 * The `tools/call` `_meta` key claude code stamps with the call's
 * tool_use id (verified 2.1.96 & 2.1.199; equals the hook input's
 * `tool_use_id` and the transcript's `tool_use.id`). Undocumented — the
 * canary exercises the full correlation on @latest weekly.
 */
const TOOL_USE_ID_META_KEY = "claudecode/toolUseId";

/**
 * Deliveries for harness-denied calls (hook fired, tool never executed)
 * are never consumed; cap the buffer so they cannot accumulate.
 */
const MAX_PENDING_POINTERS = 64;

/**
 * Injection points for tests (real side effects by default). The server
 * itself never reads `process.env` directly — `main.ts` passes it in.
 */
export interface BatonlinkServerDeps {
  env: Record<string, string | undefined>;
  fetch?: FetchLike;
  sleep?: SleepFn;
  openBrowser?: (url: string) => void;
}

interface SessionPointer {
  sessionId: string;
  transcriptPath: string;
}

/**
 * The claude code assembly of the shared `@batonlink/mcp` skeleton: the
 * hook-fed session pointer + transcript projection go in, everything else
 * (four-tool surface, lazy pairing, error mapping) is the skeleton's.
 *
 * Pointers are **one-shot and call-correlated**: the
 * bundled PreToolUse hook delivers `{session_id, transcript_path,
 * tool_use_id}` before each batonlink tool call (documented ordering —
 * hooks complete before the tool executes); the real call arrives with the
 * same id in `_meta[claudecode/toolUseId]` and consumes exactly its own
 * delivery. No matching fresh delivery → loud error, never a guess —
 * a stale pointer cannot outlive its call and a model-seeded pointer
 * cannot name a harness-assigned id it has not seen.
 */
export function createBatonlinkServer(deps: BatonlinkServerDeps): Server {
  const pointers = new Map<string, SessionPointer>();

  const sessionPointerTool: ExtraToolRegistration = {
    definition: SESSION_POINTER_TOOL,
    handler(args) {
      const sessionId = requirePointerField(args, "session_id");
      const transcriptPath = requirePointerField(args, "transcript_path");
      const toolUseId = requirePointerField(args, "tool_use_id");
      pointers.set(toolUseId, { sessionId, transcriptPath });
      // Bounded FIFO: deliveries for never-executed calls must not pile up.
      while (pointers.size > MAX_PENDING_POINTERS) {
        const oldest = pointers.keys().next().value;
        if (oldest === undefined) break;
        pointers.delete(oldest);
      }
      return { content: [{ type: "text", text: "session pointer updated" }] };
    },
  };

  /** Consume this call's pointer, then read + project + snapshot. */
  function loadSession(callMeta: unknown): LoadedSession {
    const toolUseId = toolUseIdFromMeta(callMeta);
    const pointer = toolUseId ? pointers.get(toolUseId) : undefined;
    if (!toolUseId || !pointer) {
      throw new SessionLocationError(missingPointerMessage());
    }
    pointers.delete(toolUseId); // one-shot: consumed by exactly this call
    if (!existsSync(pointer.transcriptPath)) {
      throw new SessionLocationError(
        transcriptNotFoundMessage(pointer.transcriptPath),
      );
    }
    // Read errors surface as-is: real cause, no degradation.
    const { session, events } = projectTranscript(
      parseTranscriptJsonl(readFileSync(pointer.transcriptPath, "utf8")),
    );
    return {
      sessionId: session?.id ?? pointer.sessionId,
      // createdAt is a publish-identity concern, not a navigation one: return
      // null when no entry carries a timestamp (never fabricate;
      // the publish path refuses, list_messages stays usable).
      sessionCreatedAt: session?.createdAt ?? null,
      snapshot: sessionSnapshot(events, {
        anchor: true,
        names: EFFECTIVE_TOOL_NAMES,
      }),
    };
  }

  const skeletonDeps: BatonlinkMcpServerDeps = {
    env: deps.env,
    fetch: deps.fetch,
    sleep: deps.sleep,
    openBrowser: deps.openBrowser,
  };
  return createBatonlinkMcpServer(
    {
      clientInfo: CLIENT_INFO,
      harness: "claude-code",
      instructions: SERVER_INSTRUCTIONS,
      loginHint: LOGIN_HINT,
      reloginHint: RELOGIN_HINT,
      deviceName: defaultDeviceName("claude-code"),
      loadSession,
      extraTools: [sessionPointerTool],
    },
    skeletonDeps,
  );
}

function toolUseIdFromMeta(meta: unknown): string | null {
  if (typeof meta !== "object" || meta === null) return null;
  const id = (meta as Record<string, unknown>)[TOOL_USE_ID_META_KEY];
  return typeof id === "string" && id !== "" ? id : null;
}

function requirePointerField(
  args: Record<string, unknown>,
  key: string,
): string {
  const value = args[key];
  if (typeof value !== "string" || value === "") {
    throw new Error(`Invalid arguments: "${key}" must be a non-empty string.`);
  }
  return value;
}
