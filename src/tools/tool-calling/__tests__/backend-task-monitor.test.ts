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
  resolveFileRecovery: vi.fn(),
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
// Results may contain line breaks and separate streams even when the runtime reports a timeout.
it("waits for execution to start, then shows a timed-out command's partial streams separately", async () => {
  vi.setSystemTime(10_000);
  const pending: ToolTaskSnapshot = {
    ...task("build"),
    toolId: "process",
    status: "waitingApproval",
  };
  let snapshot = pending;
  mocks.taskHistory.mockImplementation(async () => ({ tasks: [snapshot] }));
  mocks.read.mockImplementation(async () => ({ snapshot }));
  view();
  await flushPromises();
  expect(wrapper.get(".task-detail").text()).not.toContain("已运行");
  snapshot = {
    ...pending,
    status: "running",
    progress: { message: "正在运行命令", data: { startedAt: Date.now() } },
  };
  await vi.advanceTimersByTimeAsync(1000);
  await flushPromises();
  expect(wrapper.get(".task-detail").text()).toContain("已运行 1 秒");
  snapshot = {
    ...snapshot,
    status: "failed",
    updatedAt: 12_000,
    error: { code: "PROCESS_TIMEOUT", message: "执行超时" },
    result: {
      stdout: "准备\n编译\n",
      stderr: "回收进程\n",
      exitCode: null,
      durationMs: 2000,
      truncated: true,
    },
  };
  await vi.advanceTimersByTimeAsync(1000);
  await flushPromises();
  expect(wrapper.get('pre[aria-label="标准输出"]').element.textContent).toBe(
    "准备\n编译\n"
  );
  expect(wrapper.get('pre[aria-label="标准错误"]').element.textContent).toBe(
    "回收进程\n"
  );
  expect(wrapper.get(".task-detail").text()).not.toContain("已运行");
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

const recoveryTask = (id = "recovery"): ToolTaskSnapshot => ({
  ...task(id, "Inspect retained files"),
  toolId: "aio-file-operator",
  method: "move_file",
  status: "interrupted",
  error: {
    code: "FILE_TRANSFER_RECOVERY_REQUIRED",
    message: "Check the retained paths",
  },
});
// Review and clearing are separate actions; cancelling the dialog must preserve both files and the recovery report.
it("keeps recovery protected on cancellation and enables a separate clear after review", async () => {
  const pending = recoveryTask(),
    saved = { ...pending, fileRecoveryResolvedAt: 10 };
  mocks.taskHistory.mockResolvedValue({ tasks: [pending] });
  mocks.read.mockResolvedValue({
    snapshot: pending,
    fileRecoveryVersion: "version-a",
  });
  mocks.confirm.mockRejectedValueOnce("cancel").mockResolvedValue(undefined);
  mocks.resolveFileRecovery.mockResolvedValue(saved);
  view();
  await flushPromises();
  expect(
    wrapper.get('[data-testid="task-clear-result"]').attributes("disabled")
  ).toBeDefined();
  await wrapper.get('[data-testid="task-resolve-recovery"]').trigger("click");
  await flushPromises();
  expect(mocks.resolveFileRecovery).not.toHaveBeenCalled();
  await wrapper.get('[data-testid="task-resolve-recovery"]').trigger("click");
  await flushPromises();
  expect(mocks.resolveFileRecovery).toHaveBeenCalledExactlyOnceWith(
    pending.id,
    "version-a"
  );
  expect(mocks.clearTaskResult).not.toHaveBeenCalled();
  expect(wrapper.get(".task-detail").text()).toContain(
    "Inspect retained files"
  );
  expect(
    wrapper.get('[data-testid="task-clear-result"]').attributes("disabled")
  ).toBeUndefined();
});
it.each([
  ["aio-file-operator", "apply_diff"],
  ["aio-file-operator", "create_directory"],
  ["process", "run"],
])(
  "reviews the captured %s/%s recovery version without replacing a newly selected task",
  async (toolId, method) => {
    const pending = { ...recoveryTask(), toolId, method },
      dialog = deferred<void>();
    mocks.taskHistory.mockResolvedValue({ tasks: [pending, task("other")] });
    mocks.read.mockImplementation(async (id) =>
      id === pending.id
        ? { snapshot: pending, fileRecoveryVersion: "captured-version" }
        : { snapshot: task(id, "other output") }
    );
    mocks.confirm.mockReturnValue(dialog.promise);
    mocks.resolveFileRecovery.mockResolvedValue({
      ...pending,
      fileRecoveryResolvedAt: 10,
    });
    view();
    await flushPromises();
    await wrapper.get('[data-testid="task-resolve-recovery"]').trigger("click");
    await wrapper.findAll(".task-row")[1].trigger("click");
    await flushPromises();
    dialog.resolve();
    await flushPromises();
    expect(mocks.resolveFileRecovery).toHaveBeenCalledExactlyOnceWith(
      pending.id,
      "captured-version"
    );
    expect(wrapper.get(".task-detail").text()).toContain("other output");
  }
);
it("refreshes changed recovery bodies and cross-window review markers while preserving failed confirmation", async () => {
  const pending = recoveryTask();
  mocks.taskHistory.mockResolvedValue({ tasks: [pending] });
  mocks.read.mockResolvedValue({
    snapshot: pending,
    fileRecoveryVersion: "old",
  });
  mocks.confirm.mockResolvedValue(undefined);
  mocks.resolveFileRecovery.mockRejectedValue(
    new Error("Recovery changed; refresh")
  );
  view();
  await flushPromises();
  await wrapper.get('[data-testid="task-resolve-recovery"]').trigger("click");
  await flushPromises();
  expect(wrapper.get('[role="alert"]').text()).toContain(
    "Recovery changed; refresh"
  );
  expect(
    wrapper.get('[data-testid="task-clear-result"]').attributes("disabled")
  ).toBeDefined();
  const changed = { ...pending, result: "Current retained files" };
  mocks.read.mockResolvedValue({
    snapshot: changed,
    fileRecoveryVersion: "current",
  });
  await vi.advanceTimersByTimeAsync(1000);
  await flushPromises();
  expect(wrapper.get(".task-detail").text()).toContain(
    "Current retained files"
  );
  mocks.resolveFileRecovery.mockResolvedValue({
    ...changed,
    fileRecoveryResolvedAt: 10,
  });
  await wrapper.get('[data-testid="task-resolve-recovery"]').trigger("click");
  await flushPromises();
  expect(mocks.resolveFileRecovery).toHaveBeenLastCalledWith(
    pending.id,
    "current"
  );
  // A result cleared in another window invalidates the settled cache without changing execution time.
  const cleared = {
    ...changed,
    result: undefined,
    fileRecoveryResolvedAt: 10,
    resultClearedAt: 11,
  };
  mocks.taskHistory.mockResolvedValue({ tasks: [cleared] });
  mocks.read.mockResolvedValue({ snapshot: cleared });
  await vi.advanceTimersByTimeAsync(1000);
  await flushPromises();
  expect(wrapper.get(".task-detail").text()).not.toContain(
    "Current retained files"
  );
  expect(wrapper.find('[data-testid="task-clear-result"]').exists()).toBe(
    false
  );
});
