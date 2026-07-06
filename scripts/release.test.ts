import { describe, expect, it } from "vitest";
import {
  checkLockstep,
  type DepSite,
  lockfileWorkspaceVersions,
  nextVersion,
  replaceVersion,
  syncLockfileVersions,
  type VersionSite,
} from "./release.js";

describe("nextVersion", () => {
  it("bumps patch, minor, and major", () => {
    expect(nextVersion("0.1.0", "patch")).toBe("0.1.1");
    expect(nextVersion("0.1.0", "minor")).toBe("0.2.0");
    expect(nextVersion("0.1.0", "major")).toBe("1.0.0");
  });

  it("resets lower components on minor/major bumps", () => {
    expect(nextVersion("1.4.7", "minor")).toBe("1.5.0");
    expect(nextVersion("1.4.7", "major")).toBe("2.0.0");
  });

  it("accepts an explicit target version", () => {
    expect(nextVersion("0.1.0", "2.3.4")).toBe("2.3.4");
    // Explicit form works even when the current version is unparseable.
    expect(nextVersion("garbage", "2.3.4")).toBe("2.3.4");
  });

  it("rejects an unknown bump token", () => {
    expect(() => nextVersion("0.1.0", "huge")).toThrow(/invalid bump/);
  });

  it("rejects a relative bump off a non-semver current version", () => {
    expect(() => nextVersion("0.1", "patch")).toThrow(/not X\.Y\.Z/);
  });
});

describe("checkLockstep", () => {
  const okSites: VersionSite[] = [
    { path: "packages/core/package.json", version: "0.1.0" },
    { path: "plugins/codex/.codex-plugin/plugin.json", version: "0.1.0" },
  ];
  const okDeps: DepSite[] = [
    { path: "packages/node/package.json", dep: "@batonlink/core", spec: "workspace:*" },
    { path: "packages/mcp/package.json", dep: "@batonlink/node", spec: "workspace:*" },
  ];

  it("passes when versions match and deps are workspace:*", () => {
    expect(checkLockstep(okSites, okDeps)).toEqual([]);
  });

  it("flags a version mismatch across sites", () => {
    const drifted = [...okSites, {
      path: "packages/pi/package.json",
      version: "0.2.0",
    }];
    const problems = checkLockstep(drifted, okDeps);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/version mismatch/);
  });

  it("flags an internal dependency that is not workspace:*", () => {
    const badDeps: DepSite[] = [
      { path: "packages/mcp/package.json", dep: "@batonlink/core", spec: "^0.1.0" },
    ];
    const problems = checkLockstep(okSites, badDeps);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/must be "workspace:\*".*\^0\.1\.0/);
  });

  it("reports both kinds of problem together", () => {
    const drifted = [...okSites, {
      path: "packages/pi/package.json",
      version: "0.2.0",
    }];
    const badDeps: DepSite[] = [
      { path: "packages/mcp/package.json", dep: "@batonlink/core", spec: "0.1.0" },
    ];
    expect(checkLockstep(drifted, badDeps)).toHaveLength(2);
  });

  it("passes when the lockfile snapshots match the site version", () => {
    expect(checkLockstep(okSites, okDeps, ["0.1.0", "0.1.0"])).toEqual([]);
  });

  it("flags a stale lockfile snapshot (the bun pm pack rewrite trap)", () => {
    const problems = checkLockstep(okSites, okDeps, ["0.1.0", "0.0.9"]);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/bun\.lock records workspace version "0\.0\.9"/);
  });

  it("dedupes repeated stale snapshots into one problem", () => {
    const problems = checkLockstep(okSites, okDeps, ["0.0.9", "0.0.9"]);
    expect(problems).toHaveLength(1);
  });
});

const LOCK = [
  "{",
  '  "workspaces": {',
  '    "packages/core": { "name": "@batonlink/core", "version": "0.1.0" },',
  '    "packages/node": { "name": "@batonlink/node", "version": "0.1.0" }',
  "  }",
  "}",
].join("\n");

describe("lockfileWorkspaceVersions", () => {
  it("extracts every workspace version snapshot", () => {
    expect(lockfileWorkspaceVersions(LOCK)).toEqual(["0.1.0", "0.1.0"]);
  });
});

describe("syncLockfileVersions", () => {
  it("rewrites every snapshot and leaves names untouched", () => {
    const out = syncLockfileVersions(LOCK, "0.1.0", "0.2.0", 2);
    expect(lockfileWorkspaceVersions(out)).toEqual(["0.2.0", "0.2.0"]);
    expect(out).toContain('"name": "@batonlink/core"');
    expect(out).not.toContain('"0.1.0"');
  });

  it("refuses when the field count does not match (lockfile shape changed)", () => {
    expect(() => syncLockfileVersions(LOCK, "0.1.0", "0.2.0", 3)).toThrow(
      /expected 3/,
    );
  });

  it("refuses when a snapshot is not at the current version", () => {
    const drifted = LOCK.replace('"version": "0.1.0" }', '"version": "9.9.9" }');
    expect(() => syncLockfileVersions(drifted, "0.1.0", "0.2.0", 2)).toThrow(
      /not all "0\.1\.0": found 9\.9\.9/,
    );
  });
});

describe("replaceVersion", () => {
  it("replaces the sole version field and returns the previous value", () => {
    const text = '{\n  "name": "x",\n  "version": "0.1.0"\n}\n';
    const { text: out, previous } = replaceVersion(text, "0.2.0");
    expect(previous).toBe("0.1.0");
    expect(out).toContain('"version": "0.2.0"');
  });

  it("leaves other formatting (single-line arrays) untouched", () => {
    const text =
      '{\n  "version": "0.1.0",\n  "keywords": ["a", "b"]\n}\n';
    const { text: out } = replaceVersion(text, "1.0.0");
    expect(out).toContain('"keywords": ["a", "b"]');
    expect(out).toContain('"version": "1.0.0"');
  });

  it("throws when there is no version field", () => {
    expect(() => replaceVersion('{"name":"x"}', "1.0.0")).toThrow(
      /no "version" field/,
    );
  });

  it("throws rather than guess when multiple version fields exist", () => {
    const text = '{"version":"0.1.0","nested":{"version":"9.9.9"}}';
    expect(() => replaceVersion(text, "1.0.0")).toThrow(/refusing to guess/);
  });
});
