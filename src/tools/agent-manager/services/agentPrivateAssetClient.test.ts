// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, it, expect, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  submit: vi.fn(),
  findTask: vi.fn(),
  waitForTask: vi.fn(),
  cancelAndDrain: vi.fn(),
}));
vi.mock("@/services/backend-tools-client", () => ({
  backendToolsClient: mocks,
}));
import {
  importAgentPrivateAsset,
  restoreAgentPrivateAssets,
} from "./agentPrivateAssetClient";
const file = () =>
  ({
    size: 3,
    slice: () => ({
      arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer,
    }),
  }) as File;
beforeEach(() => {
  for (const f of Object.values(mocks)) f.mockReset();
  mocks.query.mockImplementation(async (_t, m) =>
    m === "beginUpload"
      ? { token: "token", offset: 0 }
      : m === "appendUpload"
        ? { offset: 3 }
        : null
  );
  mocks.submit.mockResolvedValue({ id: "task" });
  mocks.waitForTask.mockResolvedValue({
    id: "task",
    status: "completed",
    result: { path: "assets/a.bin" },
  });
});
it("reuses an accepted receipt after a lost response without resubmitting the upload", async () => {
  mocks.submit.mockRejectedValue(Error("lost response"));
  mocks.findTask.mockResolvedValue({ id: "task" });
  await expect(
    importAgentPrivateAsset("one", "a.bin", file())
  ).resolves.toMatchObject({ path: "assets/a.bin" });
  expect(mocks.findTask).toHaveBeenCalledWith(
    mocks.submit.mock.calls[0][0].operationId
  );
  expect(mocks.submit).toHaveBeenCalledTimes(1);
  expect(mocks.query.mock.calls.map((c) => c[1])).toEqual([
    "beginUpload",
    "appendUpload",
  ]);
});
it("keeps possibly accepted input on uncertain acceptance and releases pre-submit failures", async () => {
  mocks.submit.mockRejectedValue(Error("offline"));
  mocks.findTask.mockRejectedValue(Error("offline"));
  await expect(importAgentPrivateAsset("one", "a.bin", file())).rejects.toThrow(
    "offline"
  );
  expect(mocks.query.mock.calls.some((c) => c[1] === "discardUpload")).toBe(
    false
  );
  mocks.query.mockClear();
  mocks.query.mockImplementation(async (_t, m) => {
    if (m === "beginUpload") return { token: "token" };
    if (m === "appendUpload") throw Error("transfer failed");
    return null;
  });
  await expect(importAgentPrivateAsset("one", "a.bin", file())).rejects.toThrow(
    "transfer failed"
  );
  expect(mocks.query.mock.calls.slice(-1)[0]?.[1]).toBe("discardUpload");
});

it("refreshes cancelled results after draining so partial effects reach the editor", async () => {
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
});

it("streams a restore bundle in bounded chunks and hands its captured manifest to one durable task", async () => {
  const bytes = new Uint8Array(2 * 1024 * 1024 + 3);
  bytes[0] = 17;
  bytes[bytes.length - 1] = 99;
  const config = { icon: "avatar.png" };
  mocks.query.mockImplementation(async (_tool, method, args) => {
    if (method === "beginUpload") {
      config.icon = "new.png";
      return { token: "bundle", offset: 0 };
    }
    if (method === "appendUpload")
      return { offset: args.offset + atob(args.data).length };
    return null;
  });
  mocks.waitForTask.mockResolvedValue({
    status: "completed",
    result: { directory: "assets/batch", changes: [] },
  });
  await restoreAgentPrivateAssets("target", config, {
    "assets\\avatar.png": bytes.buffer,
  });
  const chunks = mocks.query.mock.calls
    .filter((c) => c[1] === "appendUpload")
    .map((c) => c[2]);
  expect(chunks.map((c) => atob(c.data).length)).toEqual([2 * 1024 * 1024, 3]);
  expect(atob(chunks[0].data).charCodeAt(0)).toBe(17);
  expect(atob(chunks[1].data).charCodeAt(2)).toBe(99);
  expect(mocks.submit).toHaveBeenCalledWith(
    expect.objectContaining({
      toolId: "agent-assets",
      method: "restore",
      args: {
        agentId: "target",
        config: { icon: "avatar.png" },
        files: [{ path: "assets/avatar.png", offset: 0, size: bytes.length }],
        source: { kind: "upload", token: "bundle" },
      },
    })
  );
});
