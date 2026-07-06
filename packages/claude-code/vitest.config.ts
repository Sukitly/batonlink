import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      // Run adapter tests against workspace sources, not built dist.
      "@batonlink/core": fileURLToPath(
        new URL("../core/src/index.ts", import.meta.url),
      ),
      "@batonlink/node": fileURLToPath(
        new URL("../node/src/index.ts", import.meta.url),
      ),
      "@batonlink/mcp": fileURLToPath(
        new URL("../mcp/src/index.ts", import.meta.url),
      ),
    },
  },
  test: {
    globals: true,
    passWithNoTests: true,
    coverage: {
      provider: "v8",
      reporter: ["text", "json-summary", "json"],
    },
  },
});
