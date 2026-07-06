#!/usr/bin/env bun
/**
 * Lockstep release tool for the seven @batonlink/* packages.
 *
 * Versioning is fixed (lockstep): every publishable package plus the two
 * marketplace plugin manifests share one version and ship together. Internal
 * dependencies stay pinned as "workspace:*"; `bun pm pack` rewrites them to the
 * concrete current version, so bumping never has to touch a
 * dependency range — the whole job is moving nine version fields in lockstep
 * (plus bun.lock's workspace snapshots, which `bun pm pack` reads to rewrite
 * `workspace:*`) and guarding the invariant that keeps that safe.
 *
 * Subcommands:
 *   start <patch|minor|major|X.Y.Z>     Bump on a release/* branch, open a PR
 *                                       (the one command a developer runs).
 *   version <patch|minor|major|X.Y.Z>   Bump all nine version sites (and
 *                                       bun.lock's snapshots) in place.
 *   publish [--dry-run] [--otp=CODE]    Gate, then for each package pack
 *           [--skip-ci]                 (rewriting workspace:*) and npm-publish
 *                                       the tarball in topological order. In
 *                                       CI, OIDC adds trusted publishing +
 *                                       provenance.
 *   check                               Verify the lockstep invariant only.
 */
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const ROOT = join(import.meta.dirname, "..");

/** Publishable packages (also the version-bearing package.json set). */
const PACKAGES = [
  "core",
  "node",
  "mcp",
  "pi",
  "codex",
  "claude-code",
  "opencode",
] as const;

/**
 * Publish order: a dependency is always published before its dependents.
 * core → node → mcp → { codex, claude-code }; pi and opencode need only
 * core + node, so they trail.
 */
const PUBLISH_ORDER = [
  "core",
  "node",
  "mcp",
  "codex",
  "claude-code",
  "pi",
  "opencode",
] as const;

/** Marketplace manifests that carry their own version and must stay in step. */
const PLUGIN_MANIFESTS = [
  "plugins/claude-code/.claude-plugin/plugin.json",
  "plugins/codex/.codex-plugin/plugin.json",
] as const;

/** Failure the CLI reports cleanly (no stack) and exits non-zero on. */
class ReleaseError extends Error {}

export interface VersionSite {
  /** Repo-relative path, for messages. */
  path: string;
  version: string;
}

export interface DepSite {
  path: string;
  dep: string;
  spec: string;
}

/** Resolve the next version from the current one and a bump token. */
export function nextVersion(current: string, bump: string): string {
  if (/^\d+\.\d+\.\d+$/.test(bump)) return bump;
  const m = current.match(/^(\d+)\.(\d+)\.(\d+)$/);
  if (!m) {
    throw new ReleaseError(
      `current version "${current}" is not X.Y.Z; pass an explicit version`,
    );
  }
  const [major, minor, patch] = [Number(m[1]), Number(m[2]), Number(m[3])];
  switch (bump) {
    case "major":
      return `${major + 1}.0.0`;
    case "minor":
      return `${major}.${minor + 1}.0`;
    case "patch":
      return `${major}.${minor}.${patch + 1}`;
    default:
      throw new ReleaseError(
        `invalid bump "${bump}" (expected patch | minor | major | X.Y.Z)`,
      );
  }
}

/**
 * Return the list of lockstep violations (empty means healthy): every version
 * site must share one version, every internal dependency must be pinned as
 * "workspace:*" so bun rewrites it to that shared version at publish time, and
 * every bun.lock workspace snapshot (`lockVersions`) must match that version —
 * `bun pm pack` reads the snapshot to rewrite `workspace:*`, so a stale one
 * silently pins a bumped package to the previous (registry-resolved) version.
 */
export function checkLockstep(
  versions: VersionSite[],
  deps: DepSite[],
  lockVersions: string[] = [],
): string[] {
  const problems: string[] = [];
  const distinct = [...new Set(versions.map((v) => v.version))];
  if (distinct.length > 1) {
    problems.push(
      `version mismatch: ${versions
        .map((v) => `${v.path}=${v.version}`)
        .join(", ")}`,
    );
  }
  // Only meaningful when the sites agree; a site mismatch is the headline.
  const expected = distinct.length === 1 ? distinct[0] : undefined;
  if (expected !== undefined) {
    for (const stale of [
      ...new Set(lockVersions.filter((v) => v !== expected)),
    ]) {
      problems.push(
        `bun.lock records workspace version "${stale}", not ${expected} ` +
          "(stale snapshot — bun pm pack would rewrite workspace:* to it)",
      );
    }
  }
  for (const d of deps) {
    if (d.spec !== "workspace:*") {
      problems.push(
        `${d.path}: internal dependency "${d.dep}" must be "workspace:*", ` +
          `found "${d.spec}"`,
      );
    }
  }
  return problems;
}

/**
 * Replace the single top-level `"version": "..."` field in a manifest's text,
 * leaving all other formatting (single-line arrays, key order) untouched. A
 * count other than exactly one is an error rather than a silent guess.
 */
export function replaceVersion(
  text: string,
  next: string,
): { text: string; previous: string } {
  const re = /"version":\s*"([^"]*)"/g;
  const matches = [...text.matchAll(re)];
  if (matches.length === 0) {
    throw new ReleaseError('no "version" field found');
  }
  if (matches.length > 1) {
    throw new ReleaseError(
      `found ${matches.length} "version" fields; refusing to guess which`,
    );
  }
  const previous = matches[0][1];
  return { text: text.replace(re, `"version": "${next}"`), previous };
}

/** Every workspace "version" snapshot recorded in bun's text lockfile. */
export function lockfileWorkspaceVersions(lockText: string): string[] {
  return [...lockText.matchAll(/"version":\s*"([^"]*)"/g)].map((m) => m[1]);
}

/**
 * Rewrite the workspace "version" snapshots in bun's text lockfile from
 * `current` to `next`. bun records each workspace package's version here and
 * `bun pm pack` rewrites its "workspace:*" dependencies using THIS value — so a
 * snapshot left at the previous version makes a freshly bumped package depend
 * on the old version (which npm then resolves from the registry, not the
 * sibling tarball). Only the workspace packages carry a "version" field and
 * lockstep keeps them identical, so exactly `expectedCount` fields must all
 * read `current`; any other shape means the lockfile format changed and we
 * refuse to guess rather than corrupt it.
 */
export function syncLockfileVersions(
  lockText: string,
  current: string,
  next: string,
  expectedCount: number,
): string {
  const found = lockfileWorkspaceVersions(lockText);
  if (found.length !== expectedCount) {
    throw new ReleaseError(
      `bun.lock has ${found.length} "version" fields; expected ${expectedCount}`,
    );
  }
  const stale = [...new Set(found.filter((v) => v !== current))];
  if (stale.length > 0) {
    throw new ReleaseError(
      `bun.lock version snapshots are not all "${current}": found ${stale.join(", ")}`,
    );
  }
  return lockText.replace(
    /("version":\s*")[^"]*(")/g,
    (_m, lead, tail) => `${lead}${next}${tail}`,
  );
}

// --- IO helpers (kept out of the pure functions above) ---------------------

const run = (cmd: string, args: string[], cwd: string): void => {
  execFileSync(cmd, args, { cwd, stdio: ["ignore", "inherit", "inherit"] });
};

const capture = (cmd: string, args: string[]): string =>
  execFileSync(cmd, args, { cwd: ROOT, encoding: "utf8" });

const packageJsonPath = (name: string): string =>
  join(ROOT, "packages", name, "package.json");

const lockfilePath = join(ROOT, "bun.lock");

/** Bump bun.lock's workspace "version" snapshots in lockstep with the sites. */
function syncLockfile(current: string, next: string): void {
  writeFileSync(
    lockfilePath,
    syncLockfileVersions(
      readFileSync(lockfilePath, "utf8"),
      current,
      next,
      PACKAGES.length,
    ),
  );
}

function readJson(abs: string): Record<string, unknown> {
  return JSON.parse(readFileSync(abs, "utf8")) as Record<string, unknown>;
}

interface FileSite extends VersionSite {
  abs: string;
}

function readVersionSites(): FileSite[] {
  const sites: FileSite[] = [];
  for (const name of PACKAGES) {
    const abs = packageJsonPath(name);
    sites.push({
      path: `packages/${name}/package.json`,
      abs,
      version: String(readJson(abs).version),
    });
  }
  for (const rel of PLUGIN_MANIFESTS) {
    const abs = join(ROOT, rel);
    sites.push({ path: rel, abs, version: String(readJson(abs).version) });
  }
  return sites;
}

function readDepSites(): DepSite[] {
  const deps: DepSite[] = [];
  for (const name of PACKAGES) {
    const path = `packages/${name}/package.json`;
    const raw = (readJson(packageJsonPath(name)).dependencies ?? {}) as Record<
      string,
      string
    >;
    for (const [dep, spec] of Object.entries(raw)) {
      if (dep.startsWith("@batonlink/")) deps.push({ path, dep, spec });
    }
  }
  return deps;
}

function assertLockstep(sites: VersionSite[], deps: DepSite[]): void {
  const lockVersions = lockfileWorkspaceVersions(
    readFileSync(lockfilePath, "utf8"),
  );
  const problems = checkLockstep(sites, deps, lockVersions);
  if (problems.length > 0) {
    for (const p of problems) console.error(`✗ ${p}`);
    throw new ReleaseError("lockstep invariant violated (see above)");
  }
}

function isPublished(name: string, version: string): boolean {
  try {
    return capture("npm", ["view", `${name}@${version}`, "version"]).trim() ===
      version;
  } catch {
    // `npm view` exits non-zero when the package or version is absent.
    return false;
  }
}

/**
 * Pack one package with bun (which rewrites workspace:* to the concrete
 * version) into `dest`, returning the tarball it created. The before/after
 * diff isolates this package's tarball when several are packed into one dir.
 */
function packTarball(name: string, dest: string): string {
  const before = new Set(readdirSync(dest));
  run("bun", ["pm", "pack", "--destination", dest], join(ROOT, "packages", name));
  const created = readdirSync(dest).filter(
    (f) => f.endsWith(".tgz") && !before.has(f),
  );
  if (created.length !== 1) {
    throw new ReleaseError(
      `expected one new tarball for ${name}, got: ${
        created.join(", ") || "none"
      }`,
    );
  }
  return join(dest, created[0]);
}

function ensureCommand(cmd: string): void {
  try {
    execFileSync(cmd, ["--version"], { stdio: "ignore" });
  } catch {
    throw new ReleaseError(`required command "${cmd}" not found on PATH`);
  }
}

function branchExists(name: string): boolean {
  try {
    execFileSync(
      "git",
      ["show-ref", "--verify", "--quiet", `refs/heads/${name}`],
      { cwd: ROOT, stdio: "ignore" },
    );
    return true;
  } catch {
    // not a local branch; fall through to the remote check
  }
  try {
    return capture("git", ["ls-remote", "--heads", "origin", name]).trim() !== "";
  } catch {
    return false;
  }
}

// --- Subcommands -----------------------------------------------------------

/**
 * The one command a developer runs: bump every version site on a fresh
 * release/vX.Y.Z branch, commit, push, and open a PR. Merging that PR is what
 * triggers the CI publish — nothing is published from a workstation.
 */
function startCmd(args: string[]): void {
  const bump = args.find((a) => !a.startsWith("--"));
  if (!bump) {
    throw new ReleaseError(
      "usage: release start <patch | minor | major | X.Y.Z>",
    );
  }
  ensureCommand("gh");

  const branch = capture("git", ["rev-parse", "--abbrev-ref", "HEAD"]).trim();
  if (branch !== "main") {
    throw new ReleaseError(
      `must be on "main" to start a release (on "${branch}")`,
    );
  }
  if (capture("git", ["status", "--porcelain"]).trim()) {
    throw new ReleaseError("working tree is not clean; commit or stash first");
  }
  run("git", ["fetch", "origin", "main"], ROOT);
  if (
    capture("git", ["rev-parse", "HEAD"]).trim() !==
    capture("git", ["rev-parse", "origin/main"]).trim()
  ) {
    throw new ReleaseError(
      "local main is out of sync with origin/main; pull first",
    );
  }

  const sites = readVersionSites();
  assertLockstep(sites, readDepSites());
  const current = sites[0].version;
  const next = nextVersion(current, bump);
  if (next === current) {
    throw new ReleaseError(`already at ${current}; nothing to release`);
  }
  const tag = `v${next}`;
  const releaseBranch = `release/${tag}`;
  if (branchExists(releaseBranch)) {
    throw new ReleaseError(`branch "${releaseBranch}" already exists`);
  }

  run("git", ["switch", "-c", releaseBranch], ROOT);
  for (const site of sites) {
    const { text } = replaceVersion(readFileSync(site.abs, "utf8"), next);
    writeFileSync(site.abs, text);
  }
  syncLockfile(current, next);
  run("git", ["commit", "-am", `chore: release ${tag}`], ROOT);
  run("git", ["push", "-u", "origin", releaseBranch], ROOT);
  const body =
    `Lockstep release ${tag}: bumps all ${sites.length} version sites from ` +
    `${current}. Merging this PR runs .github/workflows/release.yml, which ` +
    "publishes the seven @batonlink/* packages in topological order and tags " +
    `${tag}.`;
  run(
    "gh",
    [
      "pr",
      "create",
      "--base",
      "main",
      "--head",
      releaseBranch,
      "--title",
      `chore: release ${tag}`,
      "--body",
      body,
    ],
    ROOT,
  );
  run("git", ["switch", "main"], ROOT);
  console.log(`\nOpened release PR for ${tag}. Review and merge to publish.`);
}

function versionCmd(args: string[]): void {
  const bump = args.find((a) => !a.startsWith("--"));
  if (!bump) {
    throw new ReleaseError(
      "usage: release version <patch | minor | major | X.Y.Z>",
    );
  }
  const sites = readVersionSites();
  assertLockstep(sites, readDepSites());
  const current = sites[0].version;
  const next = nextVersion(current, bump);
  if (next === current) {
    console.log(`Already at ${current}; nothing to do.`);
    return;
  }
  for (const site of sites) {
    const { text } = replaceVersion(readFileSync(site.abs, "utf8"), next);
    writeFileSync(site.abs, text);
  }
  syncLockfile(current, next);
  console.log(`Bumped ${current} → ${next} across ${sites.length} sites:`);
  for (const site of sites) console.log(`  ${site.path}`);
  console.log(
    '\nInternal deps stay "workspace:*" (rewritten to this version at ' +
      "publish time; bun.lock's snapshots were synced so the rewrite pins the " +
      "new version). Commit on a feature branch.",
  );
}

function publishCmd(args: string[]): void {
  const dryRun = args.includes("--dry-run");
  const skipCi = args.includes("--skip-ci");
  const otp = args
    .find((a) => a.startsWith("--otp="))
    ?.slice("--otp=".length);

  const dirty = capture("git", ["status", "--porcelain"]).trim();
  if (dirty) {
    throw new ReleaseError(
      "working tree is not clean; commit or stash before publishing",
    );
  }

  const sites = readVersionSites();
  const deps = readDepSites();
  assertLockstep(sites, deps);
  const version = sites[0].version;

  if (skipCi) {
    console.warn("⚠ skipping `bun run ci` (--skip-ci)");
  } else {
    console.log("Running `bun run ci` …");
    run("bun", ["run", "ci"], ROOT);
  }

  const tmp = mkdtempSync(join(tmpdir(), "batonlink-release-"));
  try {
    const published: string[] = [];
    const skipped: string[] = [];
    for (const name of PUBLISH_ORDER) {
      const full = `@batonlink/${name}`;
      // npm has no --tolerate-republish, so check first: a re-run after a
      // mid-list failure skips what already shipped instead of erroring.
      if (!dryRun && isPublished(full, version)) {
        skipped.push(full);
        console.log(`- skip ${full}@${version} (already on registry)`);
        continue;
      }
      const tarball = packTarball(name, tmp);
      const pubArgs = ["publish", tarball, "--access", "public"];
      if (dryRun) pubArgs.push("--dry-run");
      if (otp) pubArgs.push("--otp", otp);
      console.log(`\n▶ (${full}@${version}) npm ${pubArgs.join(" ")}`);
      run("npm", pubArgs, ROOT);
      published.push(full);
    }

    const prefix = dryRun ? "[dry-run] " : "";
    console.log(`\n${prefix}published: ${published.join(", ") || "(none)"}`);
    if (skipped.length > 0) console.log(`skipped: ${skipped.join(", ")}`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

function checkCmd(): void {
  const sites = readVersionSites();
  const deps = readDepSites();
  assertLockstep(sites, deps);
  console.log(
    `✅ lockstep OK — ${sites.length} sites at ${sites[0].version}, ` +
      `${deps.length} internal deps pinned "workspace:*"`,
  );
}

function main(argv: string[]): void {
  const [sub, ...rest] = argv;
  switch (sub) {
    case "start":
      startCmd(rest);
      break;
    case "version":
      versionCmd(rest);
      break;
    case "publish":
      publishCmd(rest);
      break;
    case "check":
      checkCmd();
      break;
    default:
      console.error(
        "usage: release <start <bump> | version <bump> | " +
          "publish [--dry-run] [--otp=CODE] [--skip-ci] | check>",
      );
      process.exit(1);
  }
}

// Run only when invoked directly, so tests can import the pure functions.
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    main(process.argv.slice(2));
  } catch (err) {
    if (err instanceof ReleaseError) {
      console.error(`✗ ${err.message}`);
      process.exit(1);
    }
    throw err;
  }
}
