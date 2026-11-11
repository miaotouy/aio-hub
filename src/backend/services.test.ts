// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { expect, it, vi } from "vitest";
import { BackendServices } from "./services";

it("drains all later owners after shutdown failures and reports the first failure", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-services-close-"));
  const backend = new BackendServices({ root });
  try {
    await backend.initialize();
    const first = Error("archive close failed");
    const archiveClose = backend.repositoryArchives.shutdown.bind(
      backend.repositoryArchives
    );
    const archive = vi
      .spyOn(backend.repositoryArchives, "shutdown")
      .mockImplementation(async () => {
        await archiveClose();
        throw first;
      });
    const executionClose = backend.distilleryExecution.shutdown.bind(
      backend.distilleryExecution
    );
    const execution = vi
      .spyOn(backend.distilleryExecution, "shutdown")
      .mockImplementation(async () => {
        await executionClose();
        throw Error("execution close failed");
      });
    const finalOwner = vi.spyOn(backend.plugins, "shutdown");
    await expect(backend.shutdown()).rejects.toBe(first);
    expect(finalOwner).toHaveBeenCalledOnce();
    await expect(backend.call("tools.list", null)).rejects.toThrow();
    await expect(backend.fileSettings.read()).rejects.toThrow();
    archive.mockRestore();
    execution.mockRestore();
  } finally {
    vi.restoreAllMocks();
    await backend.shutdown();
    await fs.rm(root, { recursive: true, force: true });
  }
});
