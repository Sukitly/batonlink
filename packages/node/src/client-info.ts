import { createRequire } from "node:module";
import type { ClientInfo } from "@batonlink/core";

/**
 * Read a client package's provenance identity ({@link ClientInfo}) from its
 * own `package.json`, keeping name and version single-sourced.
 *
 * `importMetaUrl` is the caller's `import.meta.url`; the manifest is resolved
 * relative to the calling module, so the same call works from `src/` (tests)
 * and `dist/` (published layout) under the workspace convention that both sit
 * one level below the package root.
 */
export function readClientInfo(
  importMetaUrl: string,
  manifestPath = "../package.json",
): ClientInfo {
  const pkg = createRequire(importMetaUrl)(manifestPath) as {
    name: string;
    version: string;
  };
  return { name: pkg.name, version: pkg.version };
}
