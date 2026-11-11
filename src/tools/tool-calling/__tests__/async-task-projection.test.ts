// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
const bridge = vi.hoisted(() => ({ read: vi.fn(), cancel: vi.fn() }));
vi.mock("@/services/backend-tools-client", () => ({
  backendToolsClient: bridge,
}));
vi.mock("@/utils/errorHandler", () => ({
  createModuleErrorHandler: () => ({ handle: vi.fn() }),
}));
import { useAsyncTaskStore } from "../stores/asyncTaskStore";
let store: ReturnType<typeof useAsyncTaskStore>;
const snapshot = (status = "running", result?: string) => ({
  id: "old-task",
  operationId: "op",
  toolId: "tool",
  method: "run",
  createdAt: 1,
  updatedAt: 2,
  status,
  result,
});
const tick = async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
};
beforeEach(() => {
  vi.useFakeTimers();
  bridge.read.mockReset();
  bridge.cancel.mockReset();
  setActivePinia(createPinia());
  store = useAsyncTaskStore();
});
afterEach(() => {
  store.$dispose();
  vi.useRealTimers();
});
it("shares one targeted observation and releases it only after the last card leaves", async () => {
  bridge.read.mockResolvedValue({ snapshot: snapshot() });
  const first = store.observeTask("old-task"),
    second = store.observeTask("old-task");
  await tick();
  expect(bridge.read).toHaveBeenCalledTimes(1);
  expect(store.getTask("old-task")?.status).toBe("running");
  first();
  await vi.advanceTimersByTimeAsync(1000);
  expect(bridge.read).toHaveBeenCalledTimes(2);
  second();
  await vi.advanceTimersByTimeAsync(3000);
  expect(bridge.read).toHaveBeenCalledTimes(2);
  expect(store.getTask("old-task")).toBeUndefined();
});
it("reads terminal cold results directly, stops polling, and never retains a disposed card reply", async () => {
  let resolve!: (value: unknown) => void;
  bridge.read.mockImplementationOnce(
    () => new Promise((done) => (resolve = done))
  );
  const stop = store.observeTask("old-task");
  stop();
  resolve({ snapshot: snapshot("completed", "late") });
  await tick();
  expect(store.getTask("old-task")).toBeUndefined();
  bridge.read.mockResolvedValue({
    snapshot: snapshot("completed", "cold result"),
  });
  const release = store.observeTask("old-task");
  await tick();
  expect(store.getTask("old-task")?.result).toBe("cold result");
  await vi.advanceTimersByTimeAsync(4000);
  expect(bridge.read).toHaveBeenCalledTimes(2);
  release();
});
it("keeps an observed result on a transient read failure and recovers through reload", async () => {
  bridge.read
    .mockResolvedValueOnce({ snapshot: snapshot() })
    .mockRejectedValueOnce(new Error("暂时失联"))
    .mockResolvedValue({ snapshot: snapshot("completed", "recovered") });
  const stop = store.observeTask("old-task");
  await tick();
  await vi.advanceTimersByTimeAsync(1000);
  expect(store.errors.get("old-task")).toBe("暂时失联");
  expect(store.getTask("old-task")?.status).toBe("running");
  await store.readTask("old-task");
  expect(store.errors.has("old-task")).toBe(false);
  expect(store.getTask("old-task")?.result).toBe("recovered");
  stop();
});

it("leaves a missing saved task actionable without polling its stale reference forever", async () => {
  bridge.read.mockRejectedValueOnce(
    Object.assign(new Error("工具任务不存在"), { code: "TASK_NOT_FOUND" })
  );
  const stop = store.observeTask("old-task");
  await tick();
  await vi.advanceTimersByTimeAsync(5000);
  expect(bridge.read).toHaveBeenCalledTimes(1);
  expect(store.errors.get("old-task")).toBe("工具任务不存在");
  bridge.read.mockResolvedValue({
    snapshot: snapshot("completed", "found after restore"),
  });
  await store.readTask("old-task");
  expect(store.getTask("old-task")?.result).toBe("found after restore");
  stop();
});

it("extracts only bounded string identities from untrusted saved tool content", async () => {
  const { extractTaskId } = await import("../../../shared/tool-calling/task-id-extractor");
  expect(extractTaskId(JSON.stringify({ taskId: "task_saved" }))).toBe(
    "task_saved"
  );
  for (const taskId of [null, 12, {}, "", "x".repeat(129)])
    expect(extractTaskId(JSON.stringify({ taskId }))).toBeNull();
  expect(extractTaskId('prefix {"taskId":"task_saved"} suffix')).toBe(
    "task_saved"
  );
});
