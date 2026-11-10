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
import { importAgentPrivateAsset } from "./agentPrivateAssetClient";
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
