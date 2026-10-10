import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const src = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  resolve: {
    // Tests run against TypeScript source, so no build step is needed first.
    // More specific aliases first.
    alias: [
      { find: "@a1/core/client", replacement: src("./packages/core/src/client.ts") },
      { find: "@a1/core", replacement: src("./packages/core/src/index.ts") },
      { find: "@a1/theme", replacement: src("./packages/theme/src/index.ts") },
      { find: "@a1/client", replacement: src("./packages/client/src/index.ts") },
    ],
  },
  test: {
    include: ["packages/*/test/**/*.test.ts", "apps/*/test/**/*.test.ts"],
    environment: "node",
  },
});
