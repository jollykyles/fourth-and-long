import { defineConfig } from "vitest/config";
import path from "node:path";

// Mirrors tsconfig.json's own "@/*" path alias exactly — the pure decision
// modules under test import lib/espn/client.ts via that alias, so Vitest
// needs the identical mapping or those imports fail to resolve.
export default defineConfig({
  test: {
    include: ["**/*.test.ts"],
    exclude: ["node_modules", "extension/node_modules", ".next"],
  },
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "."),
    },
  },
});
