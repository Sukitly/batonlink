import {
  buildPublishKickoff,
  type FetchLike,
  listMessagesToolSpec,
  parseReferences,
  publishBatonToolSpec,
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
import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { type Static, Type } from "typebox";
import { CLIENT_INFO } from "./client-info.js";
import { KICKOFF_CUSTOM_TYPE } from "./kickoff.js";
import {
  LOGIN_TOOL_NAME,
  LOGOUT_TOOL_NAME,
  TOOL_NAME_BINDINGS,
} from "./names.js";
import { projectBranch } from "./project.js";

/**
 * The harness-agnostic tool contract (names, description prose, per-param
 * wording) comes from core; this module only builds pi's typebox schemas
 * around it and wires registration, the publish command, UI, and
 * `process.env`.
 */
const LIST_SPEC = listMessagesToolSpec();
const PUBLISH_SPEC = publishBatonToolSpec();

/**
 * Login-recovery phrasing (login / logout are tools, invoked on demand — the
 * hints never name a slash command). First publish pairs automatically, so
 * these surface only in the rare no-key / rejected-key paths.
 */
const LOGIN_HINT = "Log in to Batonlink";
const RELOGIN_HINT = "log in to Batonlink again";

const listParams = Type.Object({
  beforeIndex: Type.Optional(
    Type.Integer({ description: LIST_SPEC.paramDescriptions.beforeIndex }),
  ),
  limit: Type.Optional(
    Type.Integer({ description: LIST_SPEC.paramDescriptions.limit }),
  ),
  includeTools: Type.Optional(
    Type.Boolean({ description: LIST_SPEC.paramDescriptions.includeTools }),
  ),
});

const rangeParam = Type.Object({
  start: Type.Integer({
    description: PUBLISH_SPEC.paramDescriptions.rangeStart,
  }),
  end: Type.Integer({ description: PUBLISH_SPEC.paramDescriptions.rangeEnd }),
});

const referenceParam = Type.Object({
  url: Type.String({
    description: PUBLISH_SPEC.paramDescriptions.referenceUrl,
  }),
  title: Type.Optional(
    Type.String({ description: PUBLISH_SPEC.paramDescriptions.referenceTitle }),
  ),
  description: Type.Optional(
    Type.String({
      description: PUBLISH_SPEC.paramDescriptions.referenceDescription,
    }),
  ),
});

const publishParams = Type.Object({
  title: Type.String({ description: PUBLISH_SPEC.paramDescriptions.title }),
  body: Type.String({ description: PUBLISH_SPEC.paramDescriptions.body }),
  ranges: Type.Optional(
    Type.Array(rangeParam, {
      description: PUBLISH_SPEC.paramDescriptions.ranges,
    }),
  ),
  references: Type.Optional(
    Type.Array(referenceParam, {
      description: PUBLISH_SPEC.paramDescriptions.references,
    }),
  ),
});

const noParams = Type.Object({});

export type PublishBatonToolInput = Static<typeof publishParams>;

/**
 * XDG user-level credential file, shared with every Batonlink client on the
 * machine (see `defaultCredentialPath`): one login works across harnesses.
 */
function credentialPath(): string {
  return defaultCredentialPath(process.env);
}

/**
 * `overrides` exists for tests only (the default browser opener would open a
 * real browser and the device endpoints would hit the network); pi itself
 * always calls the factory with the API alone.
 */
export default function (
  pi: ExtensionAPI,
  overrides?: {
    openBrowser?: (url: string) => void;
    fetch?: FetchLike;
    sleep?: SleepFn;
  },
) {
  /**
   * Shared device-flow dependencies for a tool call (explicit login + lazy
   * first-use pairing). The pairing code reaches the user through the tool
   * context's notify channel; the browser pre-fill is the primary approval
   * path, so no interactive dialog is needed.
   */
  const deviceDeps = (
    signal: AbortSignal | undefined,
    ctx: ExtensionContext,
  ) => ({
    env: process.env,
    fetch: overrides?.fetch,
    sleep: overrides?.sleep,
    openBrowser: overrides?.openBrowser,
    credentialPath: credentialPath(),
    deviceName: defaultDeviceName("pi"),
    client: CLIENT_INFO,
    reloginHint: RELOGIN_HINT,
    notify: (message: string) => {
      if (ctx.hasUI) ctx.ui.notify(message, "info");
    },
    signal: signal ?? new AbortController().signal,
  });

  pi.registerTool({
    name: LIST_SPEC.name,
    label: LIST_SPEC.label,
    description: LIST_SPEC.description,
    promptSnippet: LIST_SPEC.promptSnippet,
    parameters: listParams,
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      // Live publishing: the anchor applies (the current publish interaction
      // is excluded). login/logout tool rounds ride along as auxiliary noise.
      const snapshot = sessionSnapshot(
        projectBranch(ctx.sessionManager.getBranch()),
        { anchor: true, names: TOOL_NAME_BINDINGS },
      );
      const result = snapshot.list(params);
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
        details: result,
      };
    },
  });

  pi.registerTool({
    name: PUBLISH_SPEC.name,
    label: PUBLISH_SPEC.label,
    description: PUBLISH_SPEC.description,
    promptSnippet: PUBLISH_SPEC.promptSnippet,
    promptGuidelines: PUBLISH_SPEC.promptGuidelines,
    parameters: publishParams,
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const createdAt = ctx.sessionManager.getHeader()?.timestamp;
      if (!createdAt) {
        // Never fabricate createdAt: it is part of the session's stable
        // identity (repeated publishes must correlate, and "now" changes every
        // publish). Local check, so no bad session costs a browser round.
        throw new Error(noCreationTimeMessage());
      }

      // Local validation (projection + selection) before any pairing side
      // effect: a bad session or empty selection never costs a browser round.
      // resolveSelection throws EmptyContentError, which surfaces with zero
      // requests.
      const snapshot = sessionSnapshot(
        projectBranch(ctx.sessionManager.getBranch()),
        { anchor: true, names: TOOL_NAME_BINDINGS },
      );
      const ranges = snapshot.resolveSelection(params.ranges);
      // Validate links before any pairing side effect (like range selection):
      // a malformed reference never costs a browser round.
      const references = parseReferences(params.references);

      const outcome = await publishWithLazyPairing({
        ...deviceDeps(signal, ctx),
        loginHint: LOGIN_HINT,
        messages: snapshot.messages,
        title: params.title,
        body: params.body,
        ranges,
        references,
        harness: "pi",
        // Real session identity, so repeated publishes of one session
        // correlate server-side.
        sessionId: ctx.sessionManager.getSessionId(),
        sessionCreatedAt: createdAt,
      });
      if (outcome.isError) throw new Error(outcome.text);
      return { content: [{ type: "text", text: outcome.text }], details: null };
    },
  });

  pi.registerTool({
    name: LOGIN_TOOL_NAME,
    label: "Batonlink login",
    description: LOGIN_TOOL_DESCRIPTION,
    parameters: noParams,
    async execute(_toolCallId, _params, signal, _onUpdate, ctx) {
      const outcome = await runLoginFlow(deviceDeps(signal, ctx));
      if (outcome.isError) throw new Error(outcome.text);
      return { content: [{ type: "text", text: outcome.text }], details: null };
    },
  });

  pi.registerTool({
    name: LOGOUT_TOOL_NAME,
    label: "Batonlink logout",
    description: LOGOUT_TOOL_DESCRIPTION,
    parameters: noParams,
    async execute() {
      const outcome = runLogoutFlow(credentialPath());
      if (outcome.isError) throw new Error(outcome.text);
      return { content: [{ type: "text", text: outcome.text }], details: null };
    },
  });

  pi.registerCommand("batonlink", {
    description:
      "Publish this session (or a described slice) as a shareable Batonlink baton URL",
    handler: async (args, ctx) => {
      // The kickoff travels as a custom message, not a user message: the LLM
      // still reads it, but it never projects into a published transcript and
      // the anchor recognizes it as the publish trigger (see kickoff.ts).
      const message = {
        customType: KICKOFF_CUSTOM_TYPE,
        content: buildPublishKickoff(args.trim()),
        display: true,
      };
      if (ctx.isIdle()) {
        pi.sendMessage(message, { triggerTurn: true });
      } else {
        pi.sendMessage(message, { deliverAs: "followUp", triggerTurn: true });
      }
    },
  });
}
