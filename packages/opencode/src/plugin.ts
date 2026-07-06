import {
  type FetchLike,
  listMessagesToolSpec,
  parseReferences,
  publishBatonToolSpec,
  type SessionSnapshot,
  type SleepFn,
  sessionSnapshot,
} from "@batonlink/core";
import {
  defaultCredentialPath,
  defaultDeviceName,
  LOGIN_TOOL_DESCRIPTION,
  LOGOUT_TOOL_DESCRIPTION,
  noCreationTimeMessage,
  publishWithLazyPairing,
  runLoginFlow,
  runLogoutFlow,
} from "@batonlink/node";
import { type Plugin, tool } from "@opencode-ai/plugin";
import { CLIENT_INFO } from "./client-info.js";
import { buildPublishCommandTemplate } from "./kickoff.js";
import {
  LOGIN_TOOL_NAME,
  LOGOUT_TOOL_NAME,
  PUBLISH_COMMAND_NAME,
  TOOL_NAME_BINDINGS,
} from "./names.js";
import {
  type OpencodeMessage,
  type OpencodeSessionInfo,
  projectSession,
} from "./project.js";

/** Missing-key / re-login hints (login is a tool, invoked on demand). */
const LOGIN_HINT = "Log in to Batonlink";
const RELOGIN_HINT = "log in to Batonlink again";

const LIST_SPEC = listMessagesToolSpec();
const PUBLISH_SPEC = publishBatonToolSpec();

/**
 * The subset of the opencode SDK client the adapter reads. Structural so the
 * plugin can be exercised with a fake client in tests; the real client
 * (`input.client`) is assignable. Responses may be wrapped (`{ data }`) or
 * bare depending on the client's response style — {@link unwrap} handles both.
 */
export interface OpencodeClient {
  session: {
    get(options: { path: { id: string } }): Promise<unknown>;
    messages(options: { path: { id: string } }): Promise<unknown>;
  };
}

export interface LoadedOpencodeSession {
  sessionId: string;
  /**
   * Creation time for publish identity, or null when the session carries none.
   * Navigation (list_messages) does not need it; only publish does (checked in
   * the publish path, never here), so loadSession never blocks list on it.
   */
  sessionCreatedAt: string | null;
  snapshot: SessionSnapshot;
}

/** Test-only side-effect overrides; opencode calls the factory with none. */
export interface PluginOverrides {
  env?: Record<string, string | undefined>;
  fetch?: FetchLike;
  sleep?: SleepFn;
  openBrowser?: (url: string) => void;
}

/**
 * Resolve the calling session to the root session (walking `parentID`), read
 * its messages, project them, and wrap in the core snapshot.
 *
 * The walk to the root is why a subagent's `publish_baton` publishes the main
 * session rather than the subagent's isolated transcript: opencode hands a
 * subagent tool call the *child* `sessionID`, the opposite of claude
 * code — so reaching the root is mandatory, not optional.
 */
export async function loadSession(
  client: OpencodeClient,
  sessionId: string,
): Promise<LoadedOpencodeSession> {
  const rootInfo = await resolveRootSession(client, sessionId);
  const rawMessages = unwrap(
    await client.session.messages({ path: { id: rootInfo.id } }),
  );
  if (!Array.isArray(rawMessages)) {
    // A non-array response is a read failure, not an empty session (which
    // returns `[]`): explicit failure, never a degraded empty publish.
    throw new Error(
      `opencode session ${rootInfo.id} messages could not be read.`,
    );
  }
  const { session, events } = projectSession(
    rootInfo,
    rawMessages as OpencodeMessage[],
  );
  return {
    sessionId: session?.id ?? rootInfo.id,
    // createdAt is a publish-identity concern, not a navigation one: null when
    // the session carries no creation time (never fabricate — the publish path
    // refuses; list_messages stays usable).
    sessionCreatedAt: session?.createdAt ?? null,
    snapshot: sessionSnapshot(events, {
      anchor: true,
      names: TOOL_NAME_BINDINGS,
    }),
  };
}

async function resolveRootSession(
  client: OpencodeClient,
  sessionId: string,
): Promise<OpencodeSessionInfo> {
  let info = unwrap(await client.session.get({ path: { id: sessionId } })) as
    | OpencodeSessionInfo
    | undefined;
  if (!info) {
    // The SDK returned no session (not found / read error): explicit failure,
    // never a fallback to another session.
    throw new Error(`opencode session ${sessionId} could not be read.`);
  }
  const seen = new Set<string>();
  while (info.parentID && !seen.has(info.id)) {
    seen.add(info.id);
    const parent = unwrap(
      await client.session.get({ path: { id: info.parentID } }),
    ) as OpencodeSessionInfo | undefined;
    // A declared parent that cannot be read is an anomaly, not a reason to
    // publish the child (a subagent's isolated transcript, the exact wrong
    // session the root-walk exists to avoid): fail explicitly, never fall back.
    if (!parent) {
      throw new Error(
        `opencode session ${info.id} declares parent ${info.parentID} which could not be read.`,
      );
    }
    info = parent;
  }
  return info;
}

function unwrap(result: unknown): unknown {
  return result && typeof result === "object" && "data" in result
    ? (result as { data: unknown }).data
    : result;
}

/**
 * Build the opencode plugin: register the four tools (via the `tool` hook)
 * and inject the three commands (via the `config` hook). `process.env` is
 * read at the boundary here and passed into node's tool flows; `overrides`
 * exists only so tests can replace real side effects.
 */
export function createBatonlinkPlugin(overrides?: PluginOverrides): Plugin {
  const env = overrides?.env ?? process.env;
  const credentialPath = () => defaultCredentialPath(env);

  return async (input) => {
    const client = input.client as unknown as OpencodeClient;

    // Shared device-flow deps for this tool call (login + lazy pairing).
    const flowDeps = (context: {
      abort: AbortSignal;
      metadata: (input: { title?: string }) => void;
    }) => ({
      env,
      fetch: overrides?.fetch,
      sleep: overrides?.sleep,
      openBrowser: overrides?.openBrowser,
      credentialPath: credentialPath(),
      deviceName: defaultDeviceName("opencode"),
      client: CLIENT_INFO,
      reloginHint: RELOGIN_HINT,
      notify: (message: string) => context.metadata({ title: message }),
      signal: context.abort,
    });

    return {
      config: async (config) => {
        // Inject the single /batonlink publish command. login/logout are
        // agent-invocable tools, not commands.
        config.command = {
          ...(config.command ?? {}),
          [PUBLISH_COMMAND_NAME]: {
            description:
              "Publish this session (or a described slice) as a shareable Batonlink baton URL",
            template: buildPublishCommandTemplate(),
          },
        };
      },
      tool: {
        [LIST_SPEC.name]: tool({
          description: LIST_SPEC.description,
          args: {
            beforeIndex: tool.schema
              .number()
              .int()
              .optional()
              .describe(LIST_SPEC.paramDescriptions.beforeIndex),
            limit: tool.schema
              .number()
              .int()
              .optional()
              .describe(LIST_SPEC.paramDescriptions.limit),
            includeTools: tool.schema
              .boolean()
              .optional()
              .describe(LIST_SPEC.paramDescriptions.includeTools),
          },
          async execute(args, context) {
            const loaded = await loadSession(client, context.sessionID);
            const result = loaded.snapshot.list({
              beforeIndex: args.beforeIndex,
              limit: args.limit,
              includeTools: args.includeTools,
            });
            return JSON.stringify(result, null, 2);
          },
        }),
        [PUBLISH_SPEC.name]: tool({
          description: PUBLISH_SPEC.description,
          args: {
            title: tool.schema
              .string()
              .describe(PUBLISH_SPEC.paramDescriptions.title),
            body: tool.schema
              .string()
              .describe(PUBLISH_SPEC.paramDescriptions.body),
            ranges: tool.schema
              .array(
                tool.schema.object({
                  start: tool.schema
                    .number()
                    .int()
                    .describe(PUBLISH_SPEC.paramDescriptions.rangeStart),
                  end: tool.schema
                    .number()
                    .int()
                    .describe(PUBLISH_SPEC.paramDescriptions.rangeEnd),
                }),
              )
              .optional()
              .describe(PUBLISH_SPEC.paramDescriptions.ranges),
            references: tool.schema
              .array(
                tool.schema.object({
                  url: tool.schema
                    .string()
                    .describe(PUBLISH_SPEC.paramDescriptions.referenceUrl),
                  title: tool.schema
                    .string()
                    .describe(PUBLISH_SPEC.paramDescriptions.referenceTitle)
                    .optional(),
                  description: tool.schema
                    .string()
                    .describe(
                      PUBLISH_SPEC.paramDescriptions.referenceDescription,
                    )
                    .optional(),
                }),
              )
              .optional()
              .describe(PUBLISH_SPEC.paramDescriptions.references),
          },
          async execute(args, context) {
            // Local validation (session load + selection) before any pairing
            // side effect: a bad session or empty selection never costs a
            // browser round. resolveSelection throws EmptyContentError, which
            // surfaces as a tool error with zero requests.
            const loaded = await loadSession(client, context.sessionID);
            // Publish identity needs a real creation time; navigation does not.
            if (loaded.sessionCreatedAt === null) {
              throw new Error(noCreationTimeMessage());
            }
            const ranges = loaded.snapshot.resolveSelection(args.ranges);
            // Validate links before any pairing side effect (like selection):
            // a malformed reference never costs a browser round.
            const references = parseReferences(args.references);
            const outcome = await publishWithLazyPairing({
              ...flowDeps(context),
              loginHint: LOGIN_HINT,
              messages: loaded.snapshot.messages,
              title: args.title,
              body: args.body,
              ranges,
              references,
              harness: "opencode",
              sessionId: loaded.sessionId,
              sessionCreatedAt: loaded.sessionCreatedAt,
            });
            if (outcome.isError) throw new Error(outcome.text);
            return outcome.text;
          },
        }),
        [LOGIN_TOOL_NAME]: tool({
          description: LOGIN_TOOL_DESCRIPTION,
          args: {},
          async execute(_args, context) {
            const outcome = await runLoginFlow(flowDeps(context));
            if (outcome.isError) throw new Error(outcome.text);
            return outcome.text;
          },
        }),
        [LOGOUT_TOOL_NAME]: tool({
          description: LOGOUT_TOOL_DESCRIPTION,
          args: {},
          async execute() {
            // A failed delete throws → tool error (never "not logged in"
            // while the file still exists).
            return runLogoutFlow(credentialPath()).text;
          },
        }),
      },
    };
  };
}
