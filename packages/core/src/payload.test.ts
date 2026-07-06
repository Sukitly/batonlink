import { assemblePayload } from "./payload.js";
import type { PublishEntry } from "./wire.js";

describe("assemblePayload", () => {
  const entries: PublishEntry[] = [
    { id: "e0", parentId: null, message: { role: "user", content: "hi" } },
  ];

  it("wraps entries into a single-session create-baton payload", () => {
    const payload = assemblePayload({
      title: "ship it",
      body: "## brief\n...",
      entries,
      harness: "pi",
      sessionId: "sess-1",
      createdAt: "2026-06-30T00:00:00.000Z",
    });

    expect(payload).toEqual({
      title: "ship it",
      body: "## brief\n...",
      sessions: [
        {
          id: "sess-1",
          harness: "pi",
          createdAt: "2026-06-30T00:00:00.000Z",
          entries,
        },
      ],
    });
    // Optional wire fields are omitted, not sent as null/empty.
    expect("client" in payload).toBe(false);
    expect("references" in payload).toBe(false);
  });

  it("carries client provenance and references through when provided", () => {
    const payload = assemblePayload({
      title: "t",
      body: "b",
      entries,
      harness: "pi",
      sessionId: "sess-1",
      createdAt: "2026-06-30T00:00:00.000Z",
      client: { name: "@batonlink/pi", version: "0.1.0" },
      references: [{ url: "https://example.com/doc", title: "Doc" }],
    });

    expect(payload.client).toEqual({
      name: "@batonlink/pi",
      version: "0.1.0",
    });
    expect(payload.references).toEqual([
      { url: "https://example.com/doc", title: "Doc" },
    ]);
  });

  it("omits references when the provided list is empty", () => {
    const payload = assemblePayload({
      title: "t",
      body: "b",
      entries,
      harness: "pi",
      sessionId: "sess-1",
      createdAt: "2026-06-30T00:00:00.000Z",
      references: [],
    });
    expect("references" in payload).toBe(false);
  });
});
