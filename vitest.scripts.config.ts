import { defineConfig } from "vitest/config";

// Config for the repo-level scripts/ tools (release, etc.), referenced
// explicitly via `--config` in the `test:scripts` script. It deliberately
// avoids the default `vitest.config.ts` name so packages without a local
// config (e.g. opencode) don't pick it up through vitest's upward config
// lookup; each package runs its own colocated tests via its own config.
export default defineConfig({
  test: {
    globals: true,
    include: ["scripts/**/*.test.ts"],
  },
});
