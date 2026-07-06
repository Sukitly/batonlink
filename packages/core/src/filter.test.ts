import { filterMvp, isPublishable } from "./filter.js";
import type { Message } from "./wire.js";

describe("filterMvp", () => {
  it("keeps a plain-string user message", () => {
    const input: Message[] = [{ role: "user", content: "hello" }];
    expect(filterMvp(input)).toEqual([{ role: "user", content: "hello" }]);
  });

  it("drops toolResult messages entirely", () => {
    const input: Message[] = [
      {
        role: "toolResult",
        toolCallId: "t1",
        toolName: "bash",
        content: [{ type: "text", text: "output" }],
        isError: false,
      },
    ];
    expect(filterMvp(input)).toEqual([]);
  });

  it("drops toolCall blocks from assistant content, keeping text", () => {
    const input: Message[] = [
      {
        role: "assistant",
        content: [
          { type: "text", text: "let me run it" },
          {
            type: "toolCall",
            id: "t1",
            name: "bash",
            arguments: { command: "ls" },
          },
        ],
      },
    ];
    expect(filterMvp(input)).toEqual([
      { role: "assistant", content: [{ type: "text", text: "let me run it" }] },
    ]);
  });

  it("drops an assistant message that becomes empty after dropping tool calls", () => {
    const input: Message[] = [
      {
        role: "assistant",
        content: [{ type: "toolCall", id: "t1", name: "bash", arguments: {} }],
      },
    ];
    expect(filterMvp(input)).toEqual([]);
  });

  it("replaces a user image block with a mimeType placeholder", () => {
    const input: Message[] = [
      {
        role: "user",
        content: [
          { type: "text", text: "see this" },
          { type: "image", data: "AAAA", mimeType: "image/png" },
        ],
      },
    ];
    expect(filterMvp(input)).toEqual([
      {
        role: "user",
        content: [
          { type: "text", text: "see this" },
          { type: "text", text: "[image: image/png]" },
        ],
      },
    ]);
  });

  it("collapses a run of consecutive images into a single placeholder", () => {
    const input: Message[] = [
      {
        role: "user",
        content: [
          { type: "image", data: "A", mimeType: "image/png" },
          { type: "image", data: "B", mimeType: "image/jpeg" },
          { type: "text", text: "and" },
          { type: "image", data: "C", mimeType: "image/gif" },
        ],
      },
    ];
    expect(filterMvp(input)).toEqual([
      {
        role: "user",
        content: [
          { type: "text", text: "[image: image/png]" },
          { type: "text", text: "and" },
          { type: "text", text: "[image: image/gif]" },
        ],
      },
    ]);
  });

  it("keeps an all-image message as a placeholder", () => {
    const input: Message[] = [
      {
        role: "user",
        content: [{ type: "image", data: "A", mimeType: "image/webp" }],
      },
    ];
    expect(filterMvp(input)).toEqual([
      {
        role: "user",
        content: [{ type: "text", text: "[image: image/webp]" }],
      },
    ]);
  });

  it("drops an empty-string user message", () => {
    const input: Message[] = [{ role: "user", content: "" }];
    expect(filterMvp(input)).toEqual([]);
  });

  it("drops a whitespace-only user message (no publishable text)", () => {
    const input: Message[] = [{ role: "user", content: "   " }];
    expect(filterMvp(input)).toEqual([]);
  });

  it("drops an assistant turn whose text blocks are all empty (provider-emitted empty text + toolCall)", () => {
    // Providers emit empty text blocks alongside tool calls; such a turn is
    // a purely tool-calling turn and must disappear like one.
    const input: Message[] = [
      {
        role: "assistant",
        content: [
          { type: "text", text: "" },
          { type: "toolCall", id: "t1", name: "bash", arguments: {} },
        ],
      },
    ];
    expect(filterMvp(input)).toEqual([]);
  });

  it("drops a whitespace-only assistant message", () => {
    const input: Message[] = [
      { role: "assistant", content: [{ type: "text", text: "   " }] },
    ];
    expect(filterMvp(input)).toEqual([]);
  });

  it("keeps whitespace blocks verbatim when the message carries real text", () => {
    // The emptiness check is message-level; kept messages stay verbatim.
    const input: Message[] = [
      {
        role: "assistant",
        content: [
          { type: "text", text: " " },
          { type: "text", text: "real" },
        ],
      },
    ];
    expect(filterMvp(input)).toEqual([
      {
        role: "assistant",
        content: [
          { type: "text", text: " " },
          { type: "text", text: "real" },
        ],
      },
    ]);
  });

  it("yields empty when the selection is only tool content", () => {
    const input: Message[] = [
      {
        role: "assistant",
        content: [{ type: "toolCall", id: "t1", name: "bash", arguments: {} }],
      },
      {
        role: "toolResult",
        toolCallId: "t1",
        toolName: "bash",
        content: [{ type: "text", text: "out" }],
        isError: false,
      },
    ];
    expect(filterMvp(input)).toEqual([]);
  });
});

describe("isPublishable (single predicate, derived from filterMvp)", () => {
  const cases: Array<[string, Message, boolean]> = [
    ["plain-text user message", { role: "user", content: "hi" }, true],
    ["empty-string user message", { role: "user", content: "" }, false],
    ["whitespace-only user message", { role: "user", content: "  " }, false],
    [
      "assistant with an empty text block and a tool call",
      {
        role: "assistant",
        content: [
          { type: "text", text: "" },
          { type: "toolCall", id: "t", name: "bash", arguments: {} },
        ],
      },
      false,
    ],
    [
      "image-only user message (survives as placeholder)",
      {
        role: "user",
        content: [{ type: "image", data: "A", mimeType: "image/png" }],
      },
      true,
    ],
    [
      "assistant with text",
      { role: "assistant", content: [{ type: "text", text: "ok" }] },
      true,
    ],
    [
      "assistant with only tool calls",
      {
        role: "assistant",
        content: [{ type: "toolCall", id: "t", name: "bash", arguments: {} }],
      },
      false,
    ],
    [
      "toolResult message",
      {
        role: "toolResult",
        toolCallId: "t",
        toolName: "bash",
        content: [{ type: "text", text: "out" }],
        isError: false,
      },
      false,
    ],
  ];

  it.each(cases)("%s → %s", (_name, message, expected) => {
    expect(isPublishable(message)).toBe(expected);
    // Derivation guard: the predicate must agree with filterMvp itself.
    expect(filterMvp([message]).length > 0).toBe(expected);
  });
});
