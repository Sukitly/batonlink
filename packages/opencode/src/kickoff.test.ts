import { describe, expect, it } from "vitest";
import { buildPublishCommandTemplate, KICKOFF_SENTINEL } from "./kickoff.js";

describe("buildPublishCommandTemplate", () => {
  const template = buildPublishCommandTemplate();

  it("leads with the kickoff sentinel on its own line", () => {
    expect(template.startsWith(`${KICKOFF_SENTINEL}\n`)).toBe(true);
  });

  it("carries the $ARGUMENTS scope placeholder", () => {
    expect(template).toContain("$ARGUMENTS");
  });

  it("carries the core playbook body", () => {
    expect(template).toContain("Batonlink baton");
    expect(template).toContain("list_messages");
    expect(template).toContain("publish_baton");
  });

  // opencode's command-template processor executes `!`cmd``, inlines
  // `@file`, and expands `$1..$9`. This freezes the constraint that the
  // playbook is free of every such sequence, so a future playbook edit that
  // reintroduces one fails here instead of shipping a shell injection.
  it("contains no opencode template-processor injection sequences", () => {
    expect(template).not.toMatch(/!`/); // shell injection
    expect(template).not.toMatch(/\$[1-9]/); // positional args
    expect(template).not.toMatch(/(^|\s)@[\w./-]/); // file reference
    const dollarSeqs = template.match(/\$[A-Za-z_][A-Za-z0-9_]*/g) ?? [];
    expect(new Set(dollarSeqs)).toEqual(new Set(["$ARGUMENTS"]));
  });
});
