// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mount, flushPromises, type VueWrapper } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { defineComponent, h, ref } from "vue";
import { useDistilleryTask } from "../composables/useDistilleryTask";
import { useWebDistilleryStore } from "../stores/store";
import type { ToolTaskSnapshot, ToolTaskCommand } from "@/shared/runtime/tools";
const mocks = vi.hoisted(() => ({
  submit: vi.fn(),
  waitForTask: vi.fn(),
  findTask: vi.fn(),
  cancelAndDrain: vi.fn(),
  confirm: vi.fn(),
}));
vi.mock("@/services/backend-tools-client", () => ({
  backendToolsClient: mocks,
}));
vi.mock("element-plus", () => ({ ElMessageBox: { confirm: mocks.confirm } }));
vi.mock("@/utils/logger", () => ({
  createModuleLogger: () => ({ debug() {}, info() {}, warn() {}, error() {} }),
}));
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
const snapshot = (
  id: string,
  status: ToolTaskSnapshot["status"] = "running",
  result?: ToolTaskSnapshot["result"]
): ToolTaskSnapshot => ({
  id,
  toolId: "web-distillery",
  method: "fetchPageData",
  operationId: "fixture-operation",
  status,
  createdAt: 1,
  updatedAt: 1,
  ...(result !== undefined ? { result } : {}),
});
const page = {
  url: "https://example.test/",
  content: "Saved body",
  title: "Saved",
};
const wrappers: VueWrapper[] = [];
const visible = ref(true),
  completed = vi.fn();
const waits: Array<{
  id: string;
  signal: AbortSignal;
  finish(task: ToolTaskSnapshot): void;
}> = [];
function view(slot: "fetch" | "source" = "fetch") {
  let task!: ReturnType<typeof useDistilleryTask<typeof page>>;
  const wrapper = mount(
    defineComponent({
      setup() {
        task = useDistilleryTask(slot, () => visible.value, completed);
        return () => h("div");
      },
    })
  );
  wrappers.push(wrapper);
  return { task, wrapper };
}
beforeEach(() => {
  vi.resetAllMocks();
  sessionStorage.clear();
  setActivePinia(createPinia());
  visible.value = true;
  waits.splice(0);
  mocks.confirm.mockResolvedValue(undefined);
  mocks.submit.mockImplementation(async (command: ToolTaskCommand) => ({
    ...snapshot("task-a"),
    method: command.method,
    operationId: command.operationId,
  }));
  mocks.waitForTask.mockImplementation(
    (id, options) =>
      new Promise<ToolTaskSnapshot>((resolve, reject) => {
        const abort = () => reject(options.signal.reason);
        options.signal.addEventListener("abort", abort, { once: true });
        waits.push({
          id,
          signal: options.signal,
          finish(task) {
            options.signal.removeEventListener("abort", abort);
            resolve(task);
          },
        });
        if (options.signal.aborted) abort();
      })
  );
});
afterEach(() => {
  wrappers.splice(0).forEach((wrapper) => wrapper.unmount());
});
it("retries an uncertain admission with the original input and identity while storing only its lightweight reference", async () => {
  const admission = deferred<ToolTaskSnapshot>();
  mocks.submit.mockReturnValueOnce(admission.promise);
  const { task } = view();
  const input = {
    url: page.url,
    cleanMode: false,
    headers: { Authorization: "fixture-only" },
  };
  const running = task.run("fetchPageData", input);
  input.headers.Authorization = "later-edit";
  admission.reject(Error("receipt lost"));
  await running;
  const command = structuredClone(mocks.submit.mock.calls[0][0]);
  expect(task.pending.value).toBe(true);
  expect(task.reconnectable.value).toBe(true);
  expect(
    JSON.parse(sessionStorage.getItem("aiohub.distillery.task.v1.fetch")!)
  ).toEqual({ operationId: command.operationId, method: "fetchPageData" });
  const reconnect = task.reconnect();
  await flushPromises();
  expect(mocks.submit.mock.calls[1][0]).toEqual(command);
  expect(command.args).toMatchObject({
    options: { cleanMode: false, headers: { Authorization: "fixture-only" } },
  });
  waits[0].finish(snapshot("task-a", "completed", page));
  await reconnect;
  expect(completed).toHaveBeenCalledWith(page, "fetchPageData");
  expect(task.pending.value).toBe(false);
});
it("detaches on navigation and reconnects to the accepted task without cancelling or resubmitting", async () => {
  const { task, wrapper } = view();
  const running = task.run("fetchPageData", { url: page.url });
  await flushPromises();
  visible.value = false;
  await flushPromises();
  await running;
  expect(waits[0].signal.aborted).toBe(true);
  expect(mocks.cancelAndDrain).not.toHaveBeenCalled();
  visible.value = true;
  await flushPromises();
  expect(waits[1].id).toBe("task-a");
  waits[1].finish(snapshot("task-a", "completed", page));
  await flushPromises();
  expect(completed).toHaveBeenCalledOnce();
  wrapper.unmount();
  view();
  await flushPromises();
  expect(mocks.submit).toHaveBeenCalledOnce();
  expect(mocks.waitForTask).toHaveBeenCalledTimes(2);
});
it("retains a late admission after unmount and restores observation after a window refresh", async () => {
  const admission = deferred<ToolTaskSnapshot>();
  mocks.submit.mockReturnValueOnce(admission.promise);
  const { task, wrapper } = view();
  const running = task.run("extractContentData", {
    content: "# private input",
    fileName: "note.md",
  });
  wrapper.unmount();
  admission.resolve({ ...snapshot("task-a"), method: "extractContentData" });
  await running;
  expect(mocks.waitForTask).not.toHaveBeenCalled();
  expect(mocks.cancelAndDrain).not.toHaveBeenCalled();
  setActivePinia(createPinia());
  view();
  await flushPromises();
  expect(waits[0].id).toBe("task-a");
  waits[0].finish(snapshot("task-a", "completed", page));
  await flushPromises();
  expect(completed).toHaveBeenCalledWith(page, "extractContentData");
  expect(mocks.submit).toHaveBeenCalledOnce();
});
it("recovers a lost acceptance receipt from the durable operation identity after refresh", async () => {
  sessionStorage.setItem(
    "aiohub.distillery.task.v1.fetch",
    JSON.stringify({ operationId: "lost-operation", method: "fetchPageData" })
  );
  mocks.findTask.mockResolvedValue({
    ...snapshot("found-task"),
    operationId: "lost-operation",
  });
  view();
  await flushPromises();
  expect(waits[0].id).toBe("found-task");
  expect(mocks.findTask).toHaveBeenCalledExactlyOnceWith("lost-operation");
  expect(mocks.submit).not.toHaveBeenCalled();
  waits[0].finish(snapshot("found-task", "completed", page));
  await flushPromises();
  expect(completed).toHaveBeenCalledWith(page, "fetchPageData");
});
it("honors an explicit stop before acceptance and keeps the workspace busy until physical drain completes", async () => {
  const admission = deferred<ToolTaskSnapshot>(),
    drain = deferred<ToolTaskSnapshot>();
  mocks.submit.mockReturnValueOnce(admission.promise);
  mocks.cancelAndDrain.mockReturnValueOnce(drain.promise);
  const { task } = view();
  const running = task.run("fetchPageData", { url: page.url });
  await task.stop();
  expect(task.stopping.value).toBe(true);
  admission.resolve(snapshot("task-a"));
  await flushPromises();
  expect(mocks.cancelAndDrain).toHaveBeenCalledWith("task-a");
  expect(task.pending.value).toBe(true);
  expect(mocks.waitForTask).not.toHaveBeenCalled();
  drain.resolve(snapshot("task-a", "cancelled"));
  await running;
  expect(task.pending.value).toBe(false);
  expect(task.stopping.value).toBe(false);
  expect(completed).not.toHaveBeenCalled();
});
it("keeps a cancellation receipt uncertain even when a terminal event arrives, then resumes the same drain after refresh", async () => {
  const drain = deferred<ToolTaskSnapshot>();
  mocks.cancelAndDrain.mockReturnValueOnce(drain.promise);
  const { task, wrapper } = view();
  const running = task.run("fetchPageData", { url: page.url });
  await flushPromises();
  const stopping = task.stop();
  waits[0].finish(snapshot("task-a", "cancelled"));
  await running;
  expect(task.pending.value).toBe(true);
  drain.reject(Error("control reply lost"));
  await stopping;
  expect(task.reconnectable.value).toBe(true);
  wrapper.unmount();
  setActivePinia(createPinia());
  mocks.cancelAndDrain.mockResolvedValueOnce(snapshot("task-a", "cancelled"));
  const restored = view();
  await flushPromises();
  expect(mocks.cancelAndDrain).toHaveBeenCalledTimes(2);
  expect(mocks.cancelAndDrain).toHaveBeenLastCalledWith("task-a");
  expect(restored.task.pending.value).toBe(false);
  expect(mocks.submit).toHaveBeenCalledOnce();
});
it("does not let an old dismiss confirmation erase a later task", async () => {
  const confirm = deferred<void>();
  mocks.confirm.mockReturnValueOnce(confirm.promise);
  const { task } = view();
  const first = task.run("fetchPageData", { url: page.url });
  await flushPromises();
  const dismiss = task.dismiss();
  waits[0].finish(snapshot("task-a", "completed", page));
  await first;
  mocks.submit.mockResolvedValueOnce(snapshot("task-b"));
  const second = task.run("fetchPageData", { url: "https://later.test/" });
  await flushPromises();
  confirm.resolve();
  await dismiss;
  expect(task.pending.value).toBe(true);
  expect(useWebDistilleryStore().taskSlots.fetch?.reference.taskId).toBe(
    "task-b"
  );
  expect(waits[1].signal.aborted).toBe(false);
  waits[1].finish(
    snapshot("task-b", "completed", { ...page, url: "https://later.test/" })
  );
  await second;
  expect(completed).toHaveBeenLastCalledWith(
    expect.objectContaining({ url: "https://later.test/" }),
    "fetchPageData"
  );
});

it("keeps the latest body selection when fetch and source finish out of order, including after reload", async () => {
  mocks.submit.mockImplementation(async (command: ToolTaskCommand) => ({
    ...snapshot(
      command.method === "fetchPageData" ? "old-fetch" : "new-source"
    ),
    operationId: command.operationId,
    method: command.method,
  }));
  const fetch = view("fetch");
  const source = view("source");
  const older = fetch.task.run("fetchPageData", { url: page.url });
  await flushPromises();
  const newer = source.task.run("fetchSourceData", {
    url: "https://new.test/",
  });
  await flushPromises();
  const selectedPage = {
    ...page,
    url: "https://new.test/",
    content: "New selection",
  };
  waits[1].finish(snapshot("new-source", "completed", selectedPage));
  await newer;
  waits[0].finish(snapshot("old-fetch", "completed", page));
  await older;
  expect(completed.mock.calls).toEqual([[selectedPage, "fetchSourceData"]]);
  fetch.wrapper.unmount();
  source.wrapper.unmount();
  completed.mockClear();
  waits.splice(0);
  setActivePinia(createPinia());
  view("fetch");
  view("source");
  await flushPromises();
  waits
    .find((wait) => wait.id === "new-source")!
    .finish(snapshot("new-source", "completed", selectedPage));
  waits
    .find((wait) => wait.id === "old-fetch")!
    .finish(snapshot("old-fetch", "completed", page));
  await flushPromises();
  expect(completed.mock.calls).toEqual([[selectedPage, "fetchSourceData"]]);
});

it("discards a late input read after its workbench is hidden", async () => {
  const { task } = view();
  visible.value = false;
  await flushPromises();
  expect(
    await task.run("extractContentData", { content: "late file read" })
  ).toBe(false);
  expect(mocks.submit).not.toHaveBeenCalled();
  expect(useWebDistilleryStore().taskSlots.fetch).toBeUndefined();
});
