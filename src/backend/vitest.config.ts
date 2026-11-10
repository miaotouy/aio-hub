import path from "node:path";
import { defineConfig } from "vitest/config";
export default defineConfig({
  test: {
    environment: "node",
    globalSetup: ["src/backend/file-metadata-test-setup.ts"],
    env: {
      AIO_FILE_METADATA_RUNTIME_ROOT: path.resolve(
        ".tmp/backend-file-metadata",
        String(process.pid)
      ),
    },
    include: [
      "src/backend/**/*.test.ts",
      "scripts/perf/memory/fixture-backend.test.ts",
    ],
    testTimeout: 10000,
  },
});
