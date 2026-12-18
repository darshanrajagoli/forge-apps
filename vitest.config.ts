import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { include: ["test/**/*.test.ts", "packages/**/*.test.ts", "apps/*/test/**/*.test.ts", "apps/*/src/**/*.test.ts"], environment: "node" },
});
