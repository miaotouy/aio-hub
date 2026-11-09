// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import BackendTaskMonitor from "../components/BackendTaskMonitor.vue";
import type { ToolTaskSnapshot } from "@/shared/runtime/tools";
const mocks = vi.hoisted(() => ({
  taskHistory: vi.fn(),
  read: vi.fn(),
  cancel: vi.fn(),
  resolveApproval: vi.fn(),
  clearTaskResult: vi.fn(),
  confirm: vi.fn(),
}));
vi.mock("element-plus", () => ({ ElMessageBox: { confirm: mocks.confirm } }));
vi.mock("@/services/backend-tools-client", () => ({
  backendToolsClient: mocks,
}));
vi.mock("@/services/tool-catalog", () => ({
  toolCatalog: { get: () => undefined },
}));
vi.mock("@/tools/web-canvas/components/CanvasCandidateDiff.vue", () => ({
  default: { template: "<div />" },
}));
const task = (id: string, result?: string): ToolTaskSnapshot => ({
  id,
  operationId: id,
  toolId: "tool",
  method: "run",
  status: "completed",
  createdAt: 1,
  updatedAt: 2,
  ...(result === undefined ? {} : { result }),
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}
let wrapper: VueWrapper;
beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  mocks.read.mockImplementation(async (id: string) => ({
    snapshot: task(id, id + " output"),
  }));
});
afterEach(() => {
  wrapper?.unmount();
  vi.useRealTimers();
});
function view() {
  wrapper = mount(BackendTaskMonitor, {
    global: {
      stubs: {
        ElButton: { template: "<button><slot /></button>" },
      },
    },
  });
  return wrapper;
}
// Protect the summary/detail transfer boundary and keyset navigation, independent of presentation wording.
it("loads history pages without transferring every result and caches settled selected details across polling", async () => {
  const cursor = { createdAt: 1, id: "a" };
  mocks.taskHistory.mockImplementation(async (query) =>
    query.before
      ? { tasks: [task("older")] }
      : { tasks: [task("a"), task("b")], next: cursor }
  );
  view();
  await flushPromises();
  expect(mocks.taskHistory).toHaveBeenCalledWith({ limit: 50 });
  expect(mocks.read).toHaveBeenCalledExactlyOnceWith("a");
  await vi.advanceTimersByTimeAsync(1000);
  await flushPromises();
  expect(mocks.read).toHaveBeenCalledTimes(1);
  await wrapper.get(".history-more").trigger("click");
  await flushPromises();
  expect(mocks.taskHistory).toHaveBeenLastCalledWith({
    limit: 50,
    before: cursor,
  });
  expect(wrapper.findAll(".task-row")).toHaveLength(3);
  expect(mocks.read).toHaveBeenCalledTimes(1);
  await wrapper.findAll(".task-row")[2].trigger("click");
  await flushPromises();
  expect(mocks.read).toHaveBeenLastCalledWith("older");
  expect(wrapper.get(".task-detail").text()).toContain("older output");
});
it("keeps the chosen result when an earlier detail response arrives late", async () => {
  const first = deferred<{ snapshot: ToolTaskSnapshot }>();
  mocks.taskHistory.mockResolvedValue({ tasks: [task("a"), task("b")] });
  mocks.read.mockReturnValueOnce(first.promise);
  view();
  await flushPromises();
  await wrapper.findAll(".task-row")[1].trigger("click");
  await flushPromises();
  expect(wrapper.get(".task-detail").text()).toContain("b output");
  first.resolve({ snapshot: task("a", "late a output") });
  await flushPromises();
  expect(wrapper.get(".task-detail").text()).toContain("b output");
  expect(wrapper.get(".task-detail").text()).not.toContain("late a output");
});
it("refreshes changed terminal details and retries a failed detail read", async () => {
  mocks.taskHistory.mockResolvedValue({ tasks: [task("a")] });
  mocks.read.mockRejectedValueOnce(new Error("Connection lost"));
  view();
  await flushPromises();
  expect(wrapper.get("[role=alert]").text()).toContain("Connection lost");
  await vi.advanceTimersByTimeAsync(1000);
  await flushPromises();
  expect(wrapper.get(".task-detail").text()).toContain("a output");
  mocks.taskHistory.mockResolvedValue({
    tasks: [{ ...task("a"), updatedAt: 3 }],
  });
  mocks.read.mockResolvedValue({
    snapshot: { ...task("a", "saved output"), updatedAt: 3 },
  });
  await vi.advanceTimersByTimeAsync(1000);
  await flushPromises();
  expect(mocks.read).toHaveBeenCalledTimes(3);
  expect(wrapper.get(".task-detail").text()).toContain("saved output");
});

// Confirmation targets the captured task; selection changes and cross-window clear markers must not restore stale output.
it("clears the confirmed task while preserving a different selected detail", async () => {
  mocks.taskHistory.mockResolvedValue({ tasks: [task("a"), task("b")] });
  const confirmed = deferred<void>();
  mocks.confirm.mockReturnValue(confirmed.promise);
  mocks.clearTaskResult.mockResolvedValue({ ...task("a"), resultClearedAt: 3 });
  view();
  await flushPromises();
  await wrapper.get('[data-testid="task-clear-result"]').trigger("click");
  expect(mocks.clearTaskResult).not.toHaveBeenCalled();
  await wrapper.findAll(".task-row")[1].trigger("click");
  await flushPromises();
  confirmed.resolve();
  await flushPromises();
  expect(mocks.clearTaskResult).toHaveBeenCalledExactlyOnceWith("a");
  expect(wrapper.get(".task-detail").text()).toContain("b output");
  mocks.taskHistory.mockResolvedValue({
    tasks: [task("a"), { ...task("b"), resultClearedAt: 3 }],
  });
  mocks.read.mockResolvedValue({
    snapshot: { ...task("b"), resultClearedAt: 3 },
  });
  await vi.advanceTimersByTimeAsync(1000);
  await flushPromises();
  expect(wrapper.get(".task-detail").text()).not.toContain("b output");
  expect(mocks.read).toHaveBeenLastCalledWith("b");
});
it("keeps a saved result on cancelled confirmation and reports a failed clear without dropping detail", async () => {
  mocks.taskHistory.mockResolvedValue({ tasks: [task("a")] });
  mocks.confirm
    .mockRejectedValueOnce("cancel")
    .mockResolvedValueOnce(undefined);
  mocks.clearTaskResult.mockRejectedValue(Error("Storage unavailable"));
  view();
  await flushPromises();
  await wrapper.get('[data-testid="task-clear-result"]').trigger("click");
  await flushPromises();
  expect(mocks.clearTaskResult).not.toHaveBeenCalled();
  await wrapper.get('[data-testid="task-clear-result"]').trigger("click");
  await flushPromises();
  expect(mocks.clearTaskResult).toHaveBeenCalledExactlyOnceWith("a");
  expect(wrapper.get(".task-detail").text()).toContain("a output");
  expect(wrapper.get('[role="alert"]').text()).toContain("Storage unavailable");
});
