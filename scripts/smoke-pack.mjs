#!/usr/bin/env node
/**
 * Published-artifact smoke test.
 *
 * Users install the packed tarball, not the workspace source — and the
 * workspace layout masks a whole class of publish-time failures (unrewritten
 * `workspace:*` protocols, missing `files`, broken ESM resolution, undeclared
 * dependencies, `client-info.ts` package.json resolution from `dist/`).
 *
 * This script packs all publishable packages with `bun pm pack` (which rewrites
 * `workspace:*` to the concrete version), installs the tarballs into a
 * throwaway npm project (npm >= 7 auto-installs the pi peer deps from the
 * registry, mirroring a real user install), then loads them the way pi would:
 * import the entry and run the extension factory.
 *
 * Requires: bun, npm, network (registry fetch for peer deps). Run after
 * `bun run build`.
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
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const tmp = mkdtempSync(join(tmpdir(), "batonlink-smoke-"));

const run = (cmd, args, cwd) =>
  execFileSync(cmd, args, { cwd, stdio: ["ignore", "inherit", "inherit"] });
const capture = (cmd, args, cwd) =>
  execFileSync(cmd, args, { cwd, encoding: "utf8" });

try {
  // 1. Pack every package (bun rewrites workspace:* -> concrete versions).
  for (const pkg of [
    "core",
    "node",
    "mcp",
    "pi",
    "codex",
    "claude-code",
    "opencode",
  ]) {
    run("bun", ["pm", "pack", "--destination", tmp], join(root, "packages", pkg));
  }
  const tarballs = readdirSync(tmp).filter((f) => f.endsWith(".tgz"));
  if (tarballs.length !== 7) {
    throw new Error(`expected 7 tarballs, got: ${tarballs.join(", ")}`);
  }

  // 2. Guard: no workspace:/file:/link: protocol may survive into a tarball.
  for (const tarball of tarballs) {
    const manifest = capture(
      "tar",
      ["-xzOf", join(tmp, tarball), "package/package.json"],
      tmp,
    );
    const bad = manifest.match(/"(workspace|file|link):[^"]*"/);
    if (bad) {
      throw new Error(`${tarball} leaks a local protocol: ${bad[0]}`);
    }
  }

  // 3. Install the tarballs plus the declared pi peers (the host runtime pi
  // would provide; installing them explicitly keeps the smoke independent of
  // local npm peer-install config).
  const peers = JSON.parse(
    readFileSync(join(root, "packages/pi/package.json"), "utf8"),
  ).peerDependencies;
  writeFileSync(
    join(tmp, "package.json"),
    JSON.stringify({ name: "batonlink-smoke", private: true, type: "module" }),
  );
  run(
    "npm",
    [
      "install",
      "--no-audit",
      "--no-fund",
      "--loglevel=error",
      ...tarballs.map((f) => join(tmp, f)),
      ...Object.entries(peers).map(([name, range]) => `${name}@${range}`),
    ],
    tmp,
  );

  // 4. Load the installed artifacts the way pi would.
  writeFileSync(
    join(tmp, "smoke.mjs"),
    `
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import factory from "@batonlink/pi";
import { DEFAULT_BASE_URL, publishBaton, requestDeviceCode } from "@batonlink/core";
import { defaultCredentialPath, loginWithDeviceFlow } from "@batonlink/node";
import { ALL_TOOLS, createBatonlinkServer, MCP_SERVER_KEY } from "@batonlink/codex";
import { createBatonlinkMcpServer, SERVER_INSTRUCTIONS } from "@batonlink/mcp";
import {
  createBatonlinkServer as createClaudeCodeServer,
  HOOKS_SERVER_REF,
  SESSION_POINTER_TOOL_NAME,
} from "@batonlink/claude-code";
import { BatonlinkOpencode } from "@batonlink/opencode";

assert.equal(typeof publishBaton, "function");
assert.equal(typeof requestDeviceCode, "function");
assert.equal(typeof loginWithDeviceFlow, "function");
assert.match(defaultCredentialPath({ XDG_CONFIG_HOME: "/x" }), /batonlink/);
assert.equal(DEFAULT_BASE_URL, "https://api.batonlink.com");
assert.equal(typeof factory, "function");

// Importing the entry already executed client-info.ts (package.json
// resolution from the published dist/ layout); registering against a fake pi
// proves the runtime surface of the packed artifact.
const tools = [];
const commands = [];
factory({
  registerTool: (d) => tools.push(d.name),
  registerCommand: (name) => commands.push(name),
  sendUserMessage: () => {},
});
assert.deepEqual(tools.sort(), [
  "batonlink_login",
  "batonlink_logout",
  "list_messages",
  "publish_baton",
]);
assert.deepEqual(commands.sort(), ["batonlink"]);

// The installed extension must depend on concrete workspace versions.
const installed = JSON.parse(
  readFileSync(
    new URL(
      "./node_modules/@batonlink/pi/package.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
assert.match(installed.dependencies["@batonlink/core"], /^\\d/);
assert.match(installed.dependencies["@batonlink/node"], /^\\d/);

// The codex MCP server artifact: entry loads (client-info resolution from
// dist/), the factory builds, and all four tools are defined.
assert.equal(MCP_SERVER_KEY, "batonlink");
assert.deepEqual(
  ALL_TOOLS.map((t) => t.name).sort(),
  ["list_messages", "login", "logout", "publish_baton"],
);
const server = createBatonlinkServer({ env: {} });
assert.equal(typeof server.connect, "function");

// The shared MCP skeleton artifact: factory builds from the packed dist.
assert.equal(typeof createBatonlinkMcpServer, "function");
assert.ok(SERVER_INSTRUCTIONS.length > 0);

// The claude code MCP server artifact: entry loads (client-info resolution
// from dist/), the factory builds, hook constants are exported.
assert.equal(HOOKS_SERVER_REF, "plugin:batonlink:batonlink");
assert.equal(SESSION_POINTER_TOOL_NAME, "session_pointer");
const claudeServer = createClaudeCodeServer({ env: {} });
assert.equal(typeof claudeServer.connect, "function");

// The opencode plugin artifact: entry loads (client-info resolution from
// dist/), the factory builds, the four tools register, and the config hook
// injects the single publish command with the kickoff sentinel.
assert.equal(typeof BatonlinkOpencode, "function");
const ocHooks = await BatonlinkOpencode({ client: {} });
assert.deepEqual(Object.keys(ocHooks.tool).sort(), [
  "batonlink_login",
  "batonlink_logout",
  "list_messages",
  "publish_baton",
]);
const ocConfig = {};
await ocHooks.config(ocConfig);
assert.deepEqual(Object.keys(ocConfig.command).sort(), ["batonlink"]);
assert.ok(
  ocConfig.command.batonlink.template.includes("[[batonlink-publish-kickoff]]"),
);

console.log("smoke-pack OK:", tools.join(", "), "/", commands.join(", "));
`,
  );
  run("node", ["smoke.mjs"], tmp);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
