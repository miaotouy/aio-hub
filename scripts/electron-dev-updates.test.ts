// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  compile: vi.fn(),
  publish: vi.fn(),
  backend: vi.fn(),
}));
vi.mock("./electron-host-build", () => ({
  compileElectronHost: mocks.compile,
  publishElectronHost: mocks.publish,
}));
vi.mock("./prepare-background-runtime", () => ({
  buildBackgroundWorkers: mocks.backend,
}));
import { watchElectronDev } from "./electron-dev-updates";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("restarts the changed owner, forces manual restarts, and keeps a failed host build running until corrected", async () => {
  const directory = await mkdtemp(
    path.join(os.tmpdir(), "aio-electron-watch-")
  );
  const source = path.join(directory, "source");
  const output = path.join(directory, "app");
  await mkdir(source);
  await mkdir(path.join(output, "background-runtime"), { recursive: true });
  const entry = path.join(source, "entry.ts");
  const config = path.join(directory, "package.json");
  await writeFile(config, "{}");
  await writeFile(entry, "initial");
  const request = path.join(output, ".dev-restart");
  await writeFile(request, JSON.stringify({ target: "host", id: "expired" }));
  vi.stubGlobal("Bun", {
    file: (filename: string) => ({ text: () => readFile(filename, "utf8") }),
    write: writeFile,
  });
  mocks.compile
    .mockReset()
    .mockResolvedValue({ inputs: [entry, config], outputs: [] });
  mocks.publish.mockReset().mockResolvedValue(false);
  mocks.backend
    .mockReset()
    .mockResolvedValue({ inputs: [entry], changed: true });
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  const restart = vi.fn(async () => {});
  const stop = await watchElectronDev(output, [entry, config], restart);
  try {
    await writeFile(entry, "backend edit");
    const revision = path.join(output, "background-runtime", ".dev-revision");
    const first = await vi.waitFor(() => readFile(revision, "utf8"));
    expect(restart).not.toHaveBeenCalled();
    mocks.backend.mockResolvedValue({ inputs: [entry], changed: false });
    await writeFile(
      request,
      JSON.stringify({ target: "backend", id: "manual-backend" })
    );
    await vi.waitFor(async () =>
      expect(await readFile(revision, "utf8")).not.toBe(first)
    );
    expect(restart).not.toHaveBeenCalled();
    await writeFile(
      request,
      JSON.stringify({ target: "host", id: "manual-host" })
    );
    await vi.waitFor(() => expect(restart).toHaveBeenCalledTimes(1));
    mocks.compile.mockRejectedValueOnce(new Error("syntax error"));
    const backendCalls = mocks.backend.mock.calls.length;
    await writeFile(entry, "broken host import");
    await vi.waitFor(() => expect(errors).toHaveBeenCalled());
    expect(mocks.backend).toHaveBeenCalledTimes(backendCalls);
    expect(restart).toHaveBeenCalledTimes(1);
    mocks.publish.mockResolvedValue(true);
    await writeFile(entry, "corrected host import");
    await vi.waitFor(() => expect(restart).toHaveBeenCalledTimes(2));
  } finally {
    stop();
    await rm(directory, { recursive: true, force: true });
  }
});
