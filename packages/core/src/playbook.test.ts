import {
  buildPublishKickoff,
  buildPublishPlaybook,
  PUBLISH_PLAYBOOK,
} from "./playbook.js";

describe("buildPublishKickoff", () => {
  it("carries the full playbook and steers to both tools", () => {
    const msg = buildPublishKickoff("");
    expect(msg).toContain(PUBLISH_PLAYBOOK);
    expect(msg).toContain("list_messages");
    expect(msg).toContain("publish_baton");
  });

  it("embeds the scope description verbatim when provided", () => {
    const msg = buildPublishKickoff("the auth design discussion");
    expect(msg).toContain("the auth design discussion");
  });

  it("uses whole-session phrasing when scope is empty", () => {
    expect(buildPublishKickoff("").toLowerCase()).toContain("this session");
  });

  it("instructs excluding the publish request and the verbatim transcript rule", () => {
    expect(PUBLISH_PLAYBOOK).toMatch(/exclude/i);
    expect(PUBLISH_PLAYBOOK.toLowerCase()).toContain("verbatim");
  });

  it("instructs a short preview title with the full intent in the body", () => {
    expect(PUBLISH_PLAYBOOK).toContain("title");
    expect(PUBLISH_PLAYBOOK).toContain("body");
    expect(PUBLISH_PLAYBOOK).not.toContain("intent (");
  });

  it("forbids repeating the title as an H1 at the top of the body", () => {
    expect(PUBLISH_PLAYBOOK).toMatch(/heading/i);
    expect(PUBLISH_PLAYBOOK).toContain("H1");
  });

  it("covers first-publish browser approval and the headless env fallback", () => {
    expect(PUBLISH_PLAYBOOK).toMatch(/approv/i);
    expect(PUBLISH_PLAYBOOK).toContain("BATONLINK_API_KEY");
  });

  it("mentions optional references with absolute https links", () => {
    expect(PUBLISH_PLAYBOOK).toContain("references:");
    expect(PUBLISH_PLAYBOOK.toLowerCase()).toContain("https");
  });

  it("instructs object range arguments for publish_baton", () => {
    expect(PUBLISH_PLAYBOOK).toContain("{ start, end }");
    expect(PUBLISH_PLAYBOOK).toContain("ranges: [{ start, end }]");
    expect(PUBLISH_PLAYBOOK).not.toContain("[start, end]");
  });

  it("guides windowed navigation (beforeIndex / publishableEnd)", () => {
    expect(PUBLISH_PLAYBOOK).toContain("beforeIndex");
    expect(PUBLISH_PLAYBOOK).toContain("publishableEnd");
  });

  it("interpolates harness-specific tool names, defaulting to the canonical names", () => {
    const prefixed = buildPublishPlaybook({
      listMessages: "mcp__batonlink__list_messages",
      publishBaton: "mcp__batonlink__publish_baton",
    });
    expect(prefixed).toContain("Call mcp__batonlink__list_messages");
    expect(prefixed).toContain("Call mcp__batonlink__publish_baton");
    expect(buildPublishPlaybook()).toBe(PUBLISH_PLAYBOOK);
    expect(
      buildPublishKickoff("scope", {
        publishBaton: "mcp__batonlink__publish_baton",
      }),
    ).toContain("mcp__batonlink__publish_baton");
  });
});
