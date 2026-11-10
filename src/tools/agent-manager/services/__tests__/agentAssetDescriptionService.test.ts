// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, it, expect, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  submit: vi.fn(),
  waitForTask: vi.fn(),
  cancel: vi.fn(),
  findTask: vi.fn(),
}));
vi.mock("@/services/backend-tools-client", () => ({
  backendToolsClient: mocks,
}));
import { generateAssetDescriptions } from "../agentAssetDescriptionService";
const asset = {
  id: "draft",
  path: "assets/file.txt",
  filename: "file.txt",
  type: "file" as const,
  description: "人工描述",
};
beforeEach(() => {
  vi.clearAllMocks();
  mocks.submit.mockResolvedValue({ id: "accepted" });
  mocks.waitForTask.mockResolvedValue({
    id: "accepted",
    status: "completed",
    result: { jobs: [{ index: 0, status: "succeeded", description: "描述" }] },
  });
});
it("submits only draft metadata and keeps observation abort distinct from task cancellation", async () => {
  const controller = new AbortController(),
    progress = vi.fn();
  const task = generateAssetDescriptions(
    "draft-agent",
    [asset],
    [],
    controller.signal,
    progress
  );
  expect(await task.result).toMatchObject({ jobs: [{ description: "描述" }] });
  expect(mocks.submit.mock.calls[0][0].args).toEqual({
    agentId: "draft-agent",
    assets: [
      {
        id: "draft",
        path: "assets/file.txt",
        filename: "file.txt",
        type: "file",
      },
    ],
    groups: [],
  });
  controller.abort();
  expect(mocks.cancel).not.toHaveBeenCalled();
  await task.cancel();
  expect(mocks.cancel).toHaveBeenCalledWith("accepted");
});
it("recovers an accepted task after a lost submission reply using the original operation identity", async () => {
  mocks.submit.mockRejectedValue(Error("回执丢失"));
  mocks.findTask.mockResolvedValue({ id: "recovered" });
  const task = generateAssetDescriptions(
    "draft-agent",
    [asset],
    [],
    new AbortController().signal
  );
  await task.result;
  expect(mocks.findTask).toHaveBeenCalledWith(
    mocks.submit.mock.calls[0][0].operationId
  );
  expect(mocks.waitForTask.mock.calls[0][0]).toBe("recovered");
});
it("cancels a late acceptance even when the observer detached first", async () => {
  let accept!: (value: { id: string }) => void;
  mocks.submit.mockReturnValue(
    new Promise((done) => {
      accept = done;
    })
  );
  mocks.waitForTask.mockRejectedValue(Error("detached"));
  const controller = new AbortController(),
    task = generateAssetDescriptions(
      "draft-agent",
      [asset],
      [],
      controller.signal
    );
  const result = task.result.catch(() => null),
    cancel = task.cancel();
  controller.abort();
  accept({ id: "late" });
  await Promise.all([cancel, result]);
  expect(mocks.cancel).toHaveBeenCalledWith("late");
});
