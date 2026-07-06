import { readFileSync } from "node:fs";
import { homedir as osHomedir } from "node:os";
import { type FetchLike, type SleepFn, sessionSnapshot } from "@batonlink/core";
import {
  type BatonlinkMcpServerDeps,
  createBatonlinkMcpServer,
  type LoadedSession,
} from "@batonlink/mcp";
import { defaultDeviceName } from "@batonlink/node";
import type { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CLIENT_INFO } from "./client-info.js";
import {
  missingTurnMetadataMessage,
  rolloutNotFoundMessage,
  SessionLocationError,
} from "./errors.js";
import { codexHome, locateRolloutFile } from "./locate.js";
import { EFFECTIVE_TOOL_NAMES } from "./names.js";
import { projectRollout } from "./project.js";
import { parseRolloutJsonl } from "./rollout.js";
import { SERVER_INSTRUCTIONS } from "./schema.js";

/**
 * The `_meta` keys carrying the session (thread) identity. `threadId` is
 * primary: codex-rs injects it unconditionally on every MCP tools/call
 * (`with_mcp_tool_call_thread_id_meta`, the single execution path), while
 * `x-codex-turn-metadata.session_id` — the OpenAI telemetry blob reused
 * into MCP _meta — is gated on turn-metadata state and kept as fallback.
 * Both verified on 0.142.5 (equal values; thread id == rollout uuid).
 */
const THREAD_ID_KEY = "threadId";
const TURN_METADATA_KEY = "x-codex-turn-metadata";

/** How-to-retry hints, phrased for the MCP surface (no command palette). */
const LOGIN_HINT = "Ask the agent to run the batonlink login tool,";
const RELOGIN_HINT = "ask the agent to run the batonlink login tool again";

/**
 * Injection points for tests (real side effects by default). The server
 * itself never reads `process.env` directly — `main.ts` passes it in.
 */
export interface BatonlinkServerDeps {
  env: Record<string, string | undefined>;
  homedir?: () => string;
  fetch?: FetchLike;
  sleep?: SleepFn;
  openBrowser?: (url: string) => void;
}

/**
 * The codex assembly of the shared `@batonlink/mcp` skeleton: `_meta`
 * session location + rollout projection go in, everything else (four-tool
 * surface, lazy pairing, error mapping) is the skeleton's.
 */
export function createBatonlinkServer(deps: BatonlinkServerDeps): Server {
  const home = () => codexHome(deps.env, (deps.homedir ?? osHomedir)());

  /** Locate + read + project + snapshot the calling session. */
  function loadSession(meta: unknown): LoadedSession {
    const sessionId = sessionIdFromMeta(meta);
    if (!sessionId) {
      throw new SessionLocationError(missingTurnMetadataMessage());
    }
    const root = home();
    const file = locateRolloutFile(root, sessionId);
    if (!file) {
      throw new SessionLocationError(
        rolloutNotFoundMessage(sessionId, `${root}/sessions`),
      );
    }
    // Read errors surface as-is: real cause, no degradation.
    const { session, events } = projectRollout(
      parseRolloutJsonl(readFileSync(file, "utf8")),
    );
    return {
      sessionId: session?.id ?? sessionId,
      // createdAt is a publish-identity concern, not a navigation one: return
      // null when the rollout carries no session_meta timestamp (never
      // fabricate — the publish path refuses; list_messages stays usable).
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
      harness: "codex",
      instructions: SERVER_INSTRUCTIONS,
      loginHint: LOGIN_HINT,
      reloginHint: RELOGIN_HINT,
      deviceName: defaultDeviceName("codex"),
      loadSession,
    },
    skeletonDeps,
  );
}

function sessionIdFromMeta(meta: unknown): string | null {
  if (typeof meta !== "object" || meta === null) return null;
  const record = meta as Record<string, unknown>;
  const threadId = record[THREAD_ID_KEY];
  if (typeof threadId === "string" && threadId !== "") return threadId;
  const turn = record[TURN_METADATA_KEY];
  if (typeof turn !== "object" || turn === null) return null;
  const id = (turn as Record<string, unknown>).session_id;
  return typeof id === "string" && id !== "" ? id : null;
}
