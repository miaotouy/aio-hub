// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  load: vi.fn(),
  get: vi.fn(),
  save: vi.fn(),
  submit: vi.fn(),
  find: vi.fn(),
  wait: vi.fn(),
  drain: vi.fn(),
  info: vi.fn(),
  success: vi.fn(),
  warning: vi.fn(),
  error: vi.fn(),
  handle: vi.fn(),
}));
vi.mock("../../stores/quickActionStore", () => ({
  useQuickActionStore: () => ({
    loadQuickActions: mocks.load,
    getQuickActionSet: mocks.get,
  }),
}));
vi.mock("@/platform/native/dialog", () => ({ save: mocks.save }));
vi.mock("@/services/backend-tools-client", () => ({
  backendToolsClient: {
    submit: mocks.submit,
    findTask: mocks.find,
    waitForTask: mocks.wait,
    cancelAndDrain: mocks.drain,
  },
}));
vi.mock("@/utils/customMessage", () => ({
  customMessage: {
    info: mocks.info,
    success: mocks.success,
    warning: mocks.warning,
  },
}));
vi.mock("@/utils/errorHandler", () => ({
  createModuleErrorHandler: () => ({
    error: mocks.error,
    handle: mocks.handle,
  }),
}));
import {
  importQuickActionSet,
  importQuickActionFromPath,
} from "../quickActionImportService";
import {
  exportQuickActionSet,
  exportQuickActionSetsBatch,
} from "../quickActionExportService";
import { executeQuickActionTransfer } from "../quickActionTransferClient";
import { QUICK_ACTION_TRANSFER_TOOL } from "@/shared/runtime/quick-action-transfers";
const selected = {
  id: "one",
  name: "My Set",
  repositoryRevision: "11111111-1111-1111-1111-111111111111",
  actions: [
    {
      id: "action",
      label: "操作",
      content: "unsaved window body",
      autoSend: false,
    },
  ],
  updatedAt: "2026-11-11T00:00:00Z",
  isEnabled: true,
};
beforeEach(() => {
  vi.resetAllMocks();
  mocks.get.mockResolvedValue(structuredClone(selected));
  mocks.save.mockResolvedValue("E:/exports/result.json");
  mocks.submit.mockResolvedValue({ id: "task" });
  mocks.load.mockResolvedValue(undefined);
  mocks.wait.mockResolvedValue({
    id: "task",
    status: "completed",
    result: {
      id: "imported",
      name: "Imported",
      revision: "revision",
      count: 1,
      path: "E:/exports/result.json",
    },
  });
});
it("delegates selected input parsing to the backend and reloads only after its saved result", async () => {
  const text = JSON.stringify({ name: "input", actions: [] }),
    bytes = new TextEncoder().encode(text);
  let done!: (value: unknown) => void;
  mocks.wait.mockReturnValueOnce(new Promise((resolve) => (done = resolve)));
  const input = {
    name: "input.json",
    size: bytes.length,
    arrayBuffer: async () => bytes.buffer,
  } as File;
  const importing = importQuickActionSet(input);
  await vi.waitFor(() => expect(mocks.wait).toHaveBeenCalled());
  expect(mocks.load).not.toHaveBeenCalled();
  expect(mocks.submit).toHaveBeenCalledWith({
    operationId: expect.any(String),
    toolId: QUICK_ACTION_TRANSFER_TOOL,
    method: "import",
    args: { text, filename: "input.json" },
  });
  done({
    status: "completed",
    result: { id: "saved", name: "input", revision: "revision" },
  });
  expect(await importing).toBe("saved");
  expect(mocks.load).toHaveBeenCalledOnce();
});
it("delegates native path reads and reports saved-result refresh failures accurately", async () => {
  expect(await importQuickActionFromPath("E:/selected/one.json")).toBe(
    "imported"
  );
  expect(mocks.submit.mock.calls[0][0].args).toEqual({
    path: "E:/selected/one.json",
  });
  mocks.load.mockRejectedValueOnce(Error("window projection failed"));
  expect(await importQuickActionFromPath("E:/selected/two.json")).toBeNull();
  expect(mocks.handle.mock.calls[0][0].message).toContain("已保存");
});
it("exports saved references for JSON and ZIP without sending mutable window contents", async () => {
  await exportQuickActionSet("one");
  expect(mocks.submit.mock.calls[0][0]).toMatchObject({
    toolId: QUICK_ACTION_TRANSFER_TOOL,
    method: "export",
    args: {
      sets: [{ id: "one", expectedRevision: selected.repositoryRevision }],
      destination: "E:/exports/result.json",
      format: "json",
    },
  });
  expect(mocks.submit.mock.calls[0][0].args).toEqual({
    sets: [{ id: "one", expectedRevision: selected.repositoryRevision }],
    destination: "E:/exports/result.json",
    format: "json",
  });
  mocks.get.mockImplementation(async (id: string) => ({ ...selected, id }));
  mocks.save.mockResolvedValueOnce("E:/exports/batch.zip");
  await exportQuickActionSetsBatch(["one", "two"]);
  expect(mocks.submit.mock.calls[1][0].args).toEqual({
    sets: [
      { id: "one", expectedRevision: selected.repositoryRevision },
      { id: "two", expectedRevision: selected.repositoryRevision },
    ],
    destination: "E:/exports/batch.zip",
    format: "zip",
  });
});
it("stops at a cancelled destination and surfaces stale selection errors from the accepted task", async () => {
  mocks.save.mockResolvedValueOnce(null);
  await exportQuickActionSet("one");
  expect(mocks.submit).not.toHaveBeenCalled();
  mocks.wait.mockResolvedValueOnce({
    status: "failed",
    error: { code: "QUICK_ACTION_CONFLICT", message: "请重新加载后导出" },
  });
  await exportQuickActionSet("one");
  expect(mocks.error).toHaveBeenCalledOnce();
  expect(mocks.error.mock.calls[0][0]).toMatchObject({
    code: "QUICK_ACTION_CONFLICT",
    message: "请重新加载后导出",
  });
});
it("recovers an uncertain acceptance by operation identity and drains a cancelled result before reporting it", async () => {
  mocks.submit.mockRejectedValueOnce(Error("reply lost"));
  mocks.find.mockResolvedValueOnce({ id: "accepted" });
  mocks.wait
    .mockResolvedValueOnce({ status: "cancelled" })
    .mockResolvedValueOnce({
      status: "cancelled",
      error: { code: "QUICK_ACTION_IMPORT_SAVED", message: "快捷操作组已保存" },
      result: { id: "saved" },
    });
  await expect(
    executeQuickActionTransfer("import", { text: "{}", filename: "one.json" })
  ).rejects.toMatchObject({
    code: "QUICK_ACTION_IMPORT_SAVED",
    details: { id: "saved" },
  });
  expect(mocks.submit).toHaveBeenCalledOnce();
  expect(mocks.find).toHaveBeenCalledWith(
    mocks.submit.mock.calls[0][0].operationId
  );
  expect(mocks.drain).toHaveBeenCalledWith("accepted");
});
