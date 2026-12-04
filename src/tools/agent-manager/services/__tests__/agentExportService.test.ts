// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, it, expect, vi } from "vitest";
import type { ChatAgent } from "../../../../shared/agents/types";
import { exportAgents } from "../agentExportService";
const mocks = vi.hoisted(() => ({
  open: vi.fn(),
  save: vi.fn(),
  submit: vi.fn(),
  findTask: vi.fn(),
  waitForTask: vi.fn(),
  success: vi.fn(),
  info: vi.fn(),
  close: vi.fn(),
  warning: vi.fn(),
  error: vi.fn(),
}));
vi.mock("@/platform/native/dialog", () => ({
  open: mocks.open,
  save: mocks.save,
}));
vi.mock("@/platform/native/path", () => ({
  join: async (...parts: string[]) => parts.join("/"),
}));
vi.mock("@/services/backend-tools-client", () => ({
  backendToolsClient: {
    submit: mocks.submit,
    findTask: mocks.findTask,
    waitForTask: mocks.waitForTask,
  },
}));
vi.mock("@/utils/customMessage", () => ({
  customMessage: {
    success: mocks.success,
    info: mocks.info,
    warning: mocks.warning,
  },
}));
vi.mock("@/utils/errorHandler", () => ({
  createModuleErrorHandler: () => ({ error: mocks.error }),
}));
const agent = {
  id: "one",
  name: "Agent",
  repositoryRevision: 7,
  icon: "avatar.png",
  description: "window draft",
} as ChatAgent;
beforeEach(() => {
  vi.clearAllMocks();
  mocks.info.mockReturnValue({ close: mocks.close });
  mocks.save.mockResolvedValue("C:/exports/result.zip");
  mocks.open.mockResolvedValue("C:/exports");
  mocks.submit.mockResolvedValue({ id: "task" });
  mocks.findTask.mockResolvedValue({ id: "task" });
  mocks.waitForTask.mockResolvedValue({ id: "task", status: "completed" });
});
it("submits only saved identities and observes accepted backend work after destination selection", async () => {
  await exportAgents([agent], {
    includeAssets: true,
    includeWorldbooks: true,
    embedWorldbooks: true,
    format: "yaml",
    exportType: "zip",
  });
  expect(mocks.submit).toHaveBeenCalledWith({
    operationId: expect.any(String),
    toolId: "agent-exports",
    method: "export",
    args: {
      agents: [{ id: "one", expectedRevision: 7 }],
      destination: "C:/exports/result.zip",
      includeAssets: true,
      includeWorldbooks: true,
      embedWorldbooks: true,
      separateFolders: false,
      format: "yaml",
      exportType: "zip",
    },
  });
  expect(mocks.waitForTask).toHaveBeenCalledWith(
    "task",
    expect.objectContaining({ onProgress: expect.any(Function) })
  );
  expect(mocks.success).toHaveBeenCalledOnce();
  expect(mocks.error).not.toHaveBeenCalled();
});
it("recovers a lost acceptance response using the original operation identity", async () => {
  mocks.submit.mockRejectedValueOnce(Error("reply lost"));
  await exportAgents([agent], { includeAssets: true });
  expect(mocks.findTask).toHaveBeenCalledWith(
    mocks.submit.mock.calls[0][0].operationId
  );
  expect(mocks.waitForTask).toHaveBeenCalledWith(
    "task",
    expect.objectContaining({ onProgress: expect.any(Function) })
  );
  expect(mocks.success).toHaveBeenCalledOnce();
  expect(mocks.submit).toHaveBeenCalledOnce();
});
it("updates the visible progress and closes it on both success and failure", async () => {
  mocks.waitForTask.mockImplementationOnce(async (_id, observer) => {
    observer.onProgress({ progress: { message: "packing", value: 0.5 } });
    expect(mocks.info.mock.calls[0][0].message().children).toBe("packing 50%");
    return { status: "completed" };
  });
  await exportAgents([agent], { includeAssets: true });
  expect(mocks.close).toHaveBeenCalledOnce();
  expect(mocks.success).toHaveBeenCalledWith(
    expect.stringContaining("C:/exports/result.zip")
  );
  mocks.waitForTask.mockRejectedValueOnce(Error("disconnected"));
  await exportAgents([agent], { includeAssets: true });
  expect(mocks.close).toHaveBeenCalledTimes(2);
  expect(mocks.error).toHaveBeenCalledOnce();
});
it("keeps cancelled native selection local and reports backend failure without claiming success", async () => {
  mocks.save.mockResolvedValueOnce(null);
  await exportAgents([agent], { includeAssets: true });
  expect(mocks.submit).not.toHaveBeenCalled();
  mocks.waitForTask.mockResolvedValueOnce({
    status: "failed",
    error: { message: "Asset changed" },
  });
  await exportAgents([agent], { includeAssets: true });
  expect(mocks.error.mock.calls[0][0].message).toBe("Asset changed");
  expect(mocks.success).not.toHaveBeenCalled();
});
it("passes private avatars as saved references and custom preview bytes as ephemeral input", async () => {
  await exportAgents([agent], {
    includeAssets: true,
    exportType: "png",
    previewImage: "appdata://agent-manager/agents/one/avatar.png",
  });
  expect(mocks.submit.mock.calls[0][0].args.preview).toEqual({
    kind: "avatar",
    agentId: "one",
  });
  const image = {
    size: 3,
    arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer,
  } as File;
  await exportAgents([agent], {
    includeAssets: true,
    exportType: "png",
    previewImage: image,
  });
  expect(mocks.submit.mock.calls[1][0].args.preview).toEqual({
    kind: "bytes",
    data: "AQID",
  });
  await exportAgents([agent], {
    includeAssets: true,
    exportType: "png",
    previewImage: { size: 17 * 1024 * 1024 } as File,
  });
  expect(mocks.submit).toHaveBeenCalledTimes(2);
  expect(mocks.error).toHaveBeenCalledOnce();
});
