// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  mkdtemp,
  mkdir,
  writeFile,
  rm,
  readdir,
  utimes,
  readFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
const build = vi.hoisted(() => vi.fn());
vi.mock("./prepare-background-runtime", () => ({
  buildBackgroundWorkers: build,
}));
import { watchBackgroundRuntime } from "./watch-background-runtime";

it("rebuilds new nested source dependencies after a failed build and ignores output data", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "aio-runtime-watch-"));
  const source = path.join(root, "source");
  const output = path.join(root, "output");
  await mkdir(source);
  await mkdir(output);
  await mkdir(path.join(source, "existing"));
  const entry = path.join(source, "entry.ts");
  const config = path.join(root, "package.json");
  await writeFile(config, "{}");
  await writeFile(entry, "export const value = 1;");
  build
    .mockReset()
    .mockRejectedValueOnce(new Error("missing dependency"))
    .mockResolvedValueOnce({ inputs: [entry, config], changed: true })
    .mockResolvedValue({ inputs: [entry, config], changed: false });
  vi.stubGlobal("Bun", { write: writeFile });
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const stop = watchBackgroundRuntime(output, [entry, config]);
  try {
    const existing = path.join(source, "existing");
    await readdir(existing);
    // Also deliver a directory change on filesystems where reads do not emit one.
    await utimes(existing, new Date(), new Date());
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(build).not.toHaveBeenCalled();
    await writeFile(entry, 'export { value } from "./new/value";');
    await vi.waitFor(() => expect(build).toHaveBeenCalledTimes(1), {
      timeout: 4000,
    });
    await vi.waitFor(() => expect(log).toHaveBeenCalled(), { timeout: 4000 });
    await mkdir(path.join(source, "new"));
    await writeFile(
      path.join(source, "new", "value.ts"),
      "export const value = 2;"
    );
    await vi.waitFor(() => expect(build).toHaveBeenCalledTimes(2), {
      timeout: 4000,
    });
    const revisionPath = path.join(output, ".dev-revision");
    const revision = await vi.waitFor(() => readFile(revisionPath, "utf8"));
    await writeFile(
      entry,
      '// comment only\nexport { value } from "./new/value";'
    );
    await vi.waitFor(() => expect(build).toHaveBeenCalledTimes(3));
    await writeFile(path.join(output, "state.json"), "{}");
    await writeFile(path.join(source, "run.log"), "runtime data");
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(build).toHaveBeenCalledTimes(3);
    expect(await readFile(revisionPath, "utf8")).toBe(revision);
  } finally {
    stop();
    log.mockRestore();
    vi.unstubAllGlobals();
    await rm(root, { recursive: true, force: true });
  }
});
