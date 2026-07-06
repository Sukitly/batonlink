import type {
  ClientInfo,
  CreateBatonPayload,
  PublishEntry,
  PublishReference,
} from "./wire.js";

/** Wrap a built chain into a single-session create-baton payload. */
export function assemblePayload(input: {
  title: string;
  body: string;
  entries: PublishEntry[];
  harness: string;
  sessionId: string;
  createdAt: string;
  client?: ClientInfo;
  references?: PublishReference[];
}): CreateBatonPayload {
  return {
    title: input.title,
    body: input.body,
    ...(input.client ? { client: input.client } : {}),
    ...(input.references && input.references.length > 0
      ? { references: input.references }
      : {}),
    sessions: [
      {
        id: input.sessionId,
        harness: input.harness,
        createdAt: input.createdAt,
        entries: input.entries,
      },
    ],
  };
}
