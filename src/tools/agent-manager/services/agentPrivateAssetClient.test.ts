// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, it, expect, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  query: vi.fn(),
  submit: vi.fn(),
  findTask: vi.fn(),
  waitForTask: vi.fn(),
  cancelAndDrain: vi.fn(),
}));
const files = vi.hoisted(() => ({
  mkdir: vi.fn(),
  writeFile: vi.fn(),
  remove: vi.fn(),
}));
const log = vi.hoisted(() => ({ warn: vi.fn() }));
vi.mock("@/utils/logger", () => ({ createModuleLogger: () => log }));
vi.mock("@/services/backend-tools-client", () => ({
  backendToolsClient: mocks,
}));
vi.mock("@/platform/native/fs", () => files);
vi.mock("@/platform/native/path", () => ({
  join: async (...parts: string[]) => parts.join("/"),
}));
vi.mock("@/utils/appPath", () => ({ getAppConfigDir: async () => "C:/data" }));

import {
  importAgentPrivateAsset,
  restoreAgentPrivateAssets,
} from "./agentPrivateAssetClient";
const file = () => new File([new Uint8Array([1, 2, 3])], "a.bin");
beforeEach(() => {
  log.warn.mockReset();
  for (const f of [...Object.values(mocks), ...Object.values(files)])
    f.mockReset();
  files.remove.mockResolvedValue(undefined);
  files.mkdir.mockResolvedValue(undefined);
  files.writeFile.mockResolvedValue(undefined);
  mocks.submit.mockResolvedValue({ id: "task" });
  mocks.waitForTask.mockResolvedValue({
    id: "task",
    status: "completed",
    result: { path: "assets/a.bin" },
  });
});
it("writes memory input once and recovers an accepted receipt after a lost response", async () => {
  mocks.submit.mockRejectedValue(Error("lost response"));
  mocks.findTask.mockResolvedValue({ id: "task" });
  await expect(
    importAgentPrivateAsset("one", "a.bin", file())
  ).resolves.toMatchObject({ path: "assets/a.bin" });
  expect(files.writeFile).toHaveBeenCalledOnce();
  expect(mocks.list.mock.invocationCallOrder[0]).toBeLessThan(
    files.writeFile.mock.invocationCallOrder[0]
  );
  const [source, bytes] = files.writeFile.mock.calls[0];
  expect(source).toMatch(/^C:\/data\/tmp\/agent-asset-inputs\/.*\.bin$/);
  expect(Array.from(bytes)).toEqual([1, 2, 3]);
  expect(mocks.submit.mock.calls[0][0].args.source).toEqual({
    kind: "path",
    path: source,
  });
  expect(mocks.findTask).toHaveBeenCalledWith(
    mocks.submit.mock.calls[0][0].operationId
  );
  expect(mocks.submit).toHaveBeenCalledOnce();
  expect(files.remove).not.toHaveBeenCalled();
});
it("stops before submission when the platform write fails", async () => {
  files.writeFile.mockRejectedValue(Error("disk full"));
  await expect(importAgentPrivateAsset("one", "a.bin", file())).rejects.toThrow(
    "disk full"
  );
  expect(mocks.submit).not.toHaveBeenCalled();
});
it("passes an external path directly and refreshes cancelled partial results after draining", async () => {
  mocks.waitForTask
    .mockResolvedValueOnce({
      id: "task",
      status: "cancelled",
      error: { code: "TASK_CANCELLED" },
    })
    .mockResolvedValueOnce({
      id: "task",
      status: "cancelled",
      error: { code: "AGENT_ASSET_SAVED", message: "saved" },
      result: { savedPath: "assets/a.bin" },
    });
  await expect(
    importAgentPrivateAsset("one", "a.bin", "C:/source.bin")
  ).rejects.toMatchObject({
    code: "AGENT_ASSET_SAVED",
    details: { savedPath: "assets/a.bin" },
  });
  expect(mocks.cancelAndDrain).toHaveBeenCalledWith("task");
  expect(files.writeFile).not.toHaveBeenCalled();
  expect(mocks.submit.mock.calls[0][0].args.source).toEqual({
    kind: "path",
    path: "C:/source.bin",
  });
});
it("writes a captured restore bundle once with its original manifest and configuration", async () => {
  const bytes = new Uint8Array(2 * 1024 * 1024 + 3);
  bytes[0] = 17;
  bytes[bytes.length - 1] = 99;
  const config = { icon: "avatar.png" };
  files.mkdir.mockImplementation(async () => {
    config.icon = "new.png";
  });
  mocks.waitForTask.mockResolvedValue({
    status: "completed",
    result: { directory: "assets/batch", changes: [] },
  });
  await restoreAgentPrivateAssets("target", config, {
    "assets\\avatar.png": bytes.buffer,
  });
  expect(files.writeFile).toHaveBeenCalledOnce();
  expect(mocks.list.mock.invocationCallOrder[0]).toBeLessThan(
    files.writeFile.mock.invocationCallOrder[0]
  );
  const written = files.writeFile.mock.calls[0][1] as Uint8Array;
  expect(written.byteLength).toBe(bytes.byteLength);
  expect(written.every((byte, index) => byte === bytes[index])).toBe(true);
  expect(mocks.submit).toHaveBeenCalledWith(
    expect.objectContaining({
      toolId: "agent-assets",
      method: "restore",
      args: {
        agentId: "target",
        config: { icon: "avatar.png" },
        files: [{ path: "assets/avatar.png", offset: 0, size: bytes.length }],
        source: { kind: "path", path: files.writeFile.mock.calls[0][0] },
      },
    })
  );
});

// Protect staging ownership: a rejected call releases only its own input, accepted or uncertain calls retain it.
it.each(["asset", "restore"])(
  "removes its memory input when %s submission is rejected before acceptance",
  async (kind) => {
    const rejection = Error("tool disabled");
    mocks.submit.mockRejectedValue(rejection);
    mocks.findTask.mockResolvedValue(null);
    const task =
      kind === "asset"
        ? importAgentPrivateAsset("one", "a.bin", file())
        : restoreAgentPrivateAssets(
            "one",
            {},
            { "assets/a.bin": new Uint8Array([1]).buffer }
          );
    await expect(task).rejects.toBe(rejection);
    expect(files.remove).toHaveBeenCalledExactlyOnceWith(
      files.writeFile.mock.calls[0][0]
    );
  }
);
it.each(["lookup", "observation"])(
  "retains accepted or uncertain input when %s fails",
  async (phase) => {
    const disconnected = Error("disconnected");
    if (phase === "lookup") {
      mocks.submit.mockRejectedValue(disconnected);
      mocks.findTask.mockRejectedValue(Error("lookup disconnected"));
    } else {
      mocks.waitForTask.mockRejectedValue(disconnected);
    }
    await expect(importAgentPrivateAsset("one", "a.bin", file())).rejects.toBe(
      disconnected
    );
    expect(files.writeFile).toHaveBeenCalledOnce();
    expect(files.remove).not.toHaveBeenCalled();
  }
);
it("preserves external originals and the original rejection if staging cleanup fails", async () => {
  const rejection = Error("invalid request");
  mocks.submit.mockRejectedValue(rejection);
  mocks.findTask.mockResolvedValue(null);
  await expect(
    importAgentPrivateAsset("one", "a.bin", "C:/external/a.bin")
  ).rejects.toBe(rejection);
  expect(files.remove).not.toHaveBeenCalled();
  const cleanupError = Error("access denied");
  files.remove.mockRejectedValue(cleanupError);
  await expect(importAgentPrivateAsset("one", "a.bin", file())).rejects.toBe(
    rejection
  );
  expect(files.remove).toHaveBeenCalledExactlyOnceWith(
    files.writeFile.mock.calls[0][0]
  );
  expect(log.warn).toHaveBeenCalledWith(expect.any(String), cleanupError);
});
