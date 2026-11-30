import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runTypecheck } from "./typecheck";

const directories: string[] = [];

function createCache() {
  const directory = mkdtempSync(path.join(os.tmpdir(), "aiohub-typecheck-"));
  directories.push(directory);
  const cache = path.join(directory, "vue-tsc.tsbuildinfo");
  writeFileSync(cache, "old cache");
  return cache;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("typecheck cache recovery", () => {
  it.each([0, 1])(
    "returns the clean retry's exit code %i and rebuilds the cache",
    async (code) => {
      const cache = createCache();
      const args = ["--noEmit", "--incremental", "--tsBuildInfoFile", cache];
      const spawn = vi
        .fn()
        .mockImplementationOnce(() => ({ exited: Promise.resolve(1) }))
        .mockImplementationOnce(() => {
          expect(existsSync(cache)).toBe(false);
          writeFileSync(cache, "fresh cache");
          return { exited: Promise.resolve(code) };
        });
      vi.stubGlobal("Bun", { spawn });
      vi.spyOn(console, "warn").mockImplementation(() => {});

      expect(await runTypecheck(args)).toBe(code);
      expect(spawn).toHaveBeenCalledTimes(2);
      expect(spawn.mock.calls[1][0].slice(2)).toEqual(args);
      expect(readFileSync(cache, "utf8")).toBe("fresh cache");
    }
  );

  it.each([0, 130])(
    "preserves existing cache on success or interruption (%i)",
    async (code) => {
      const cache = createCache();
      const spawn = vi.fn(() => ({ exited: Promise.resolve(code) }));
      vi.stubGlobal("Bun", { spawn });

      expect(
        await runTypecheck(["--incremental", "--tsBuildInfoFile", cache])
      ).toBe(code);
      expect(spawn).toHaveBeenCalledTimes(1);
      expect(readFileSync(cache, "utf8")).toBe("old cache");
    }
  );

  it("returns a fresh check failure without retrying its newly written cache", async () => {
    const cache = createCache();
    rmSync(cache);
    const spawn = vi.fn(() => {
      writeFileSync(cache, "failed fresh check");
      return { exited: Promise.resolve(1) };
    });
    vi.stubGlobal("Bun", { spawn });

    expect(
      await runTypecheck(["--incremental", "--tsBuildInfoFile", cache])
    ).toBe(1);
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it("returns a nonincremental failure directly", async () => {
    const spawn = vi.fn(() => ({ exited: Promise.resolve(1) }));
    vi.stubGlobal("Bun", { spawn });

    expect(await runTypecheck(["--noEmit"])).toBe(1);
    expect(spawn).toHaveBeenCalledTimes(1);
  });
});
