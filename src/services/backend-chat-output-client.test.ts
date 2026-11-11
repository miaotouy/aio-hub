// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  list: vi.fn(),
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
vi.mock("./backend-tools-client", () => ({ backendToolsClient: mocks }));
vi.mock("@/platform/native/fs", () => files);
vi.mock("@/platform/native/path", () => ({
  join: async (...parts: string[]) => parts.join("/"),
}));
vi.mock("@/utils/appPath", () => ({
  getAppConfigDir: async () => "C:/isolated",
}));
vi.mock("@/utils/logger", () => ({
  createModuleLogger: () => ({ warn: vi.fn() }),
}));
import {
  saveChatOutput,
  saveChatCorruptionDiagnostics,
} from "./backend-chat-output-client";
beforeEach(() => {
  for (const mock of [...Object.values(mocks), ...Object.values(files)])
    mock.mockReset();
  mocks.submit.mockResolvedValue({ id: "task" });
  mocks.waitForTask.mockResolvedValue({
    id: "task",
    status: "completed",
    result: { path: "C:/out", bytes: 3 },
  });
});
// Receipt uncertainty controls private input ownership; implementation can change independently of these outcomes.
it("snapshots bytes before asynchronous startup and recovers lost acceptance without resubmitting", async () => {
  const bytes = new Uint8Array([1, 2, 255]);
  mocks.submit.mockRejectedValue(Error("response lost"));
  mocks.findTask.mockResolvedValue({ id: "task" });
  const saving = saveChatOutput("C:/out", bytes);
  bytes.fill(0);
  await expect(saving).resolves.toMatchObject({ path: "C:/out" });
  expect([...files.writeFile.mock.calls[0][1]]).toEqual([1, 2, 255]);
  expect(mocks.list.mock.invocationCallOrder[0]).toBeLessThan(
    files.writeFile.mock.invocationCallOrder[0]
  );
  expect(mocks.submit).toHaveBeenCalledOnce();
  expect(mocks.findTask).toHaveBeenCalledWith(
    mocks.submit.mock.calls[0][0].operationId
  );
  expect(files.remove).not.toHaveBeenCalled();
});
it("cleans confirmed unaccepted input, retains uncertain input and stops on failed staging", async () => {
  mocks.submit.mockRejectedValue(Error("disconnected"));
  mocks.findTask.mockResolvedValue(null);
  await expect(saveChatOutput("C:/out", "草稿")).rejects.toThrow(
    "disconnected"
  );
  expect(files.remove).toHaveBeenCalledExactlyOnceWith(
    files.writeFile.mock.calls[0][0]
  );
  files.remove.mockClear();
  mocks.findTask.mockRejectedValue(Error("lookup lost"));
  await expect(saveChatOutput("C:/out", "草稿")).rejects.toThrow(
    "disconnected"
  );
  expect(files.remove).not.toHaveBeenCalled();
  mocks.submit.mockClear();
  files.writeFile.mockRejectedValue(Error("disk full"));
  await expect(saveChatOutput("C:/out", "草稿")).rejects.toThrow("disk full");
  expect(mocks.submit).not.toHaveBeenCalled();
});
it("requests diagnostics from their backend owner without preparing report bytes in the window", async () => {
  await saveChatCorruptionDiagnostics("C:/diagnostics.json");
  expect(mocks.submit.mock.calls[0][0]).toMatchObject({
    toolId: "chat-outputs",
    method: "diagnostics",
    args: { destination: "C:/diagnostics.json" },
  });
  expect(files.writeFile).not.toHaveBeenCalled();
});
