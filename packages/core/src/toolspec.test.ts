import {
  LIST_MESSAGES_TOOL_NAME,
  listMessagesToolSpec,
  PUBLISH_BATON_TOOL_NAME,
  PUBLISH_TOOL_NAME_MATCHES,
  publishBatonToolSpec,
} from "./toolspec.js";

describe("canonical tool names (session-compat contract)", () => {
  it("keeps the historical literal values frozen", () => {
    expect(LIST_MESSAGES_TOOL_NAME).toBe("list_messages");
    expect(PUBLISH_BATON_TOOL_NAME).toBe("publish_baton");
  });

  it("includes both canonical names in the detection-match set", () => {
    expect(PUBLISH_TOOL_NAME_MATCHES.has("list_messages")).toBe(true);
    expect(PUBLISH_TOOL_NAME_MATCHES.has("publish_baton")).toBe(true);
  });
});

describe("tool specs", () => {
  it("defaults to the canonical names", () => {
    expect(listMessagesToolSpec().name).toBe("list_messages");
    expect(publishBatonToolSpec().name).toBe("publish_baton");
  });

  it("documents the cross-harness index and publishNoise contract", () => {
    const spec = listMessagesToolSpec();
    expect(spec.description).toContain("absolute position");
    expect(spec.description).toContain("publishNoise");
    expect(spec.description).toContain("publishableEnd");
    expect(spec.paramDescriptions.beforeIndex).toContain("Exclusive");
  });

  it("tells the body not to repeat the title as an H1", () => {
    const publish = publishBatonToolSpec();
    expect(publish.paramDescriptions.body).toContain("H1");
    expect(publish.paramDescriptions.body.toLowerCase()).toContain("heading");
  });

  it("exposes references with https-only url guidance", () => {
    const publish = publishBatonToolSpec();
    expect(publish.paramDescriptions.references).toContain("HTTPS");
    expect(publish.paramDescriptions.referenceUrl).toContain("https://");
  });

  it("interpolates effective names into cross-references", () => {
    const names = {
      listMessages: "mcp__batonlink__list_messages",
      publishBaton: "mcp__batonlink__publish_baton",
    };
    const publish = publishBatonToolSpec(names);
    expect(publish.name).toBe("mcp__batonlink__publish_baton");
    expect(publish.description).toContain("mcp__batonlink__list_messages");
    expect(publish.paramDescriptions.ranges).toContain(
      "mcp__batonlink__list_messages",
    );
    expect(publish.paramDescriptions.rangeStart).toContain(
      "mcp__batonlink__list_messages",
    );
    for (const guideline of publish.promptGuidelines) {
      expect(guideline).not.toMatch(/(?<!__)publish_baton/);
    }
    expect(listMessagesToolSpec(names).name).toBe(
      "mcp__batonlink__list_messages",
    );
  });
});
