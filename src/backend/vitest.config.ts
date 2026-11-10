import { defineConfig } from "vitest/config";
export default defineConfig({
  test: {
    environment: "node",
    include: [
      "src/backend/**/*.test.ts",
      "scripts/perf/memory/fixture-backend.test.ts",
    ],
    testTimeout: 10000,
  },
});
