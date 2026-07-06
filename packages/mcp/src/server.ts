import {
  type ClientInfo,
  type FetchLike,
  parseReferences,
  type RangeSelection,
  type SessionSnapshot,
  type SleepFn,
} from "@batonlink/core";
import {
  defaultCredentialPath,
  noCreationTimeMessage,
  publishWithLazyPairing,
  runLoginFlow,
  runLogoutFlow,
  type ToolFlowResult,
} from "@batonlink/node";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import {
  CallToolRequestSchema,
  type CallToolResult,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import {
  ALL_TOOLS,
  LIST_MESSAGES_TOOL,
  LOGIN_TOOL_NAME,
  LOGOUT_TOOL_NAME,
  type McpToolDefinition,
  PUBLISH_BATON_TOOL,
} from "./toolset.js";

/** What an adapter's `loadSession` resolves the calling session to. */
export interface LoadedSession {
  /** The harness's own session identifier (publish `sessions[].id`). */
  sessionId: string;
  /**
   * ISO 8601 creation time of the harness session, or null when it carries
   * none. Navigation still works; only publish requires it (checked in the
   * publish path, never in `loadSession`, so `list_messages` is never blocked
   * by a publish precondition).
   */
  sessionCreatedAt: string | null;
  /** The core composition facade over the projected events. */
  snapshot: SessionSnapshot;
}

/**
 * An adapter-specific tool registered alongside the shared four (e.g.
 * claude code's `session_pointer` hook rendezvous). Handlers are trusted
 * adapter code; thrown errors surface as MCP tool errors like everywhere
 * else.
 */
export interface ExtraToolRegistration {
  definition: McpToolDefinition;
  handler(
    args: Record<string, unknown>,
  ): CallToolResult | Promise<CallToolResult>;
}

/**
 * Everything harness-specific about a Batonlink MCP server, injected once.
 * The skeleton owns the shared behavior: the four-tool surface,
 * lazy first-use pairing inside publish, login terminal states, 401
 * mapping, cancellation, progress, and argument validation.
 */
export interface BatonlinkMcpServerConfig {
  /** Provenance identity (`serverInfo` + publish payload `client`). */
  clientInfo: ClientInfo;
  /** The publish payload `harness` string, e.g. "codex" / "claude-code". */
  harness: string;
  /** Server-level instructions sent at initialize. */
  instructions: string;
  /** Harness phrasing for "how to log in" in the missing-key message. */
  loginHint: string;
  /** Harness phrasing for "how to re-login" in the invalid-key message. */
  reloginHint: string;
  /** Device name shown on the pairing approval page. */
  deviceName: string;
  /**
   * Resolve the calling session: locate it from the call's context
   * (`_meta` for codex, the hook-fed pointer for claude code), read and
   * project it, and wrap it in the core snapshot. Throwing is the only
   * failure mode — the skeleton never falls back to another session.
   */
  loadSession(callMeta: unknown): LoadedSession;
  /** Adapter-specific tools registered alongside the shared four. */
  extraTools?: readonly ExtraToolRegistration[];
}

/**
 * Injection points for tests (real side effects by default). The server
 * itself never reads `process.env` directly — adapters' entry points pass
 * it in.
 */
export interface BatonlinkMcpServerDeps {
  env: Record<string, string | undefined>;
  fetch?: FetchLike;
  sleep?: SleepFn;
  openBrowser?: (url: string) => void;
}

export function createBatonlinkMcpServer(
  config: BatonlinkMcpServerConfig,
  deps: BatonlinkMcpServerDeps,
): Server {
  const env = deps.env;
  const credentialPath = () => defaultCredentialPath(env);
  const extraTools = config.extraTools ?? [];

  const server = new Server(
    {
      name: config.clientInfo.name,
      version: config.clientInfo.version ?? "0.0.0",
    },
    {
      capabilities: { tools: {} },
      instructions: config.instructions,
    },
  );

  server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: [...ALL_TOOLS, ...extraTools.map((t) => t.definition)].map(
      ({ name, description, inputSchema }) => ({
        name,
        description,
        inputSchema,
      }),
    ),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    const { name } = request.params;
    const args = request.params.arguments ?? {};
    try {
      switch (name) {
        case LIST_MESSAGES_TOOL.name:
          return listMessagesTool(request.params._meta, args);
        case PUBLISH_BATON_TOOL.name:
          return await publishBatonTool(
            request.params._meta,
            args,
            extra.signal,
            (message) => sendProgress(extra, request.params._meta, message),
          );
        case LOGIN_TOOL_NAME:
          return await loginTool(extra.signal, (message) =>
            sendProgress(extra, request.params._meta, message),
          );
        case LOGOUT_TOOL_NAME:
          return logoutTool();
        default: {
          const extraTool = extraTools.find((t) => t.definition.name === name);
          if (extraTool) return await extraTool.handler(args);
          return errorResult(`Unknown tool: ${name}`);
        }
      }
    } catch (err) {
      if (isAbortError(err)) throw err; // cancellation is protocol-level
      return errorResult(errorMessage(err));
    }
  });

  function listMessagesTool(
    meta: unknown,
    args: Record<string, unknown>,
  ): CallToolResult {
    const options = {
      beforeIndex: optionalInt(args, "beforeIndex"),
      limit: optionalInt(args, "limit"),
      includeTools: optionalBool(args, "includeTools"),
    };
    const { snapshot } = config.loadSession(meta);
    const result = snapshot.list(options);
    return textResult(JSON.stringify(result, null, 2));
  }

  async function publishBatonTool(
    meta: unknown,
    args: Record<string, unknown>,
    signal: AbortSignal,
    notify: (message: string) => void,
  ): Promise<CallToolResult> {
    const title = requireString(args, "title");
    const body = requireString(args, "body");
    const ranges = optionalRanges(args);
    // Parse links before any pairing side effect: a malformed reference must
    // never cost the user a browser round.
    const references = parseReferences(args.references);

    // Every local validation happens before any pairing side effect: a bad
    // session or an empty selection must never cost the user a browser round.
    const { sessionId, sessionCreatedAt, snapshot } = config.loadSession(meta);
    // Publish identity requires a real creation time; navigation does not, so
    // the check lives here, not in loadSession (list_messages stays usable).
    if (sessionCreatedAt === null) return errorResult(noCreationTimeMessage());
    const resolvedRanges = snapshot.resolveSelection(ranges);

    // Lazy first-time pairing + publish + 401 mapping is the shared node
    // tool flow; the skeleton keeps only the CallToolResult wrapping.
    return wrap(
      await publishWithLazyPairing({
        ...flowOptions(signal, notify),
        loginHint: config.loginHint,
        messages: snapshot.messages,
        title,
        body,
        ranges: resolvedRanges,
        references,
        harness: config.harness,
        sessionId,
        sessionCreatedAt,
      }),
    );
  }

  /** The shared device-flow options for this call (login + lazy pairing). */
  function flowOptions(signal: AbortSignal, notify: (message: string) => void) {
    return {
      env,
      fetch: deps.fetch,
      sleep: deps.sleep,
      openBrowser: deps.openBrowser,
      credentialPath: credentialPath(),
      deviceName: config.deviceName,
      client: config.clientInfo,
      reloginHint: config.reloginHint,
      notify,
      signal,
    };
  }

  async function loginTool(
    signal: AbortSignal,
    notify: (message: string) => void,
  ): Promise<CallToolResult> {
    return wrap(await runLoginFlow(flowOptions(signal, notify)));
  }

  function logoutTool(): CallToolResult {
    // A failed delete propagates to the generic handler: real cause, never
    // "was not logged in" while the file still exists.
    return wrap(runLogoutFlow(credentialPath()));
  }

  return server;
}

function sendProgress(
  extra: { sendNotification: (n: never) => Promise<void> },
  meta: unknown,
  message: string,
): void {
  const progressToken =
    typeof meta === "object" && meta !== null
      ? (meta as Record<string, unknown>).progressToken
      : undefined;
  if (progressToken === undefined) return;
  void extra
    .sendNotification({
      method: "notifications/progress",
      params: { progressToken, progress: 0, message },
    } as never)
    .catch(() => {
      // Display is best-effort; the login itself must not fail over it.
    });
}

function wrap(result: ToolFlowResult): CallToolResult {
  return result.isError ? errorResult(result.text) : textResult(result.text);
}

function textResult(text: string): CallToolResult {
  return { content: [{ type: "text", text }] };
}

function errorResult(text: string): CallToolResult {
  return { content: [{ type: "text", text }], isError: true };
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === "AbortError";
}

function requireString(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== "string" || value === "") {
    throw new Error(`Invalid arguments: "${key}" must be a non-empty string.`);
  }
  return value;
}

function optionalInt(
  args: Record<string, unknown>,
  key: string,
): number | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw new Error(`Invalid arguments: "${key}" must be an integer.`);
  }
  return value;
}

function optionalBool(
  args: Record<string, unknown>,
  key: string,
): boolean | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "boolean") {
    throw new Error(`Invalid arguments: "${key}" must be a boolean.`);
  }
  return value;
}

function optionalRanges(
  args: Record<string, unknown>,
): RangeSelection[] | undefined {
  const value = args.ranges;
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) {
    throw new Error('Invalid arguments: "ranges" must be an array.');
  }
  return value.map((item) => {
    const record =
      typeof item === "object" && item !== null
        ? (item as Record<string, unknown>)
        : {};
    const { start, end } = record;
    if (
      typeof start !== "number" ||
      !Number.isInteger(start) ||
      typeof end !== "number" ||
      !Number.isInteger(end)
    ) {
      throw new Error(
        'Invalid arguments: each range needs integer "start" and "end".',
      );
    }
    return { start, end };
  });
}
