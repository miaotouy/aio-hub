// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { computed, onActivated, onDeactivated, onUnmounted, watch } from "vue";
import { ElMessageBox } from "element-plus";
import { backendToolsClient } from "@/services/backend-tools-client";
import { createModuleLogger } from "@/utils/logger";
import type { ToolTaskSnapshot } from "@/shared/runtime/tools";
import { useWebDistilleryStore } from "../stores/store";
import {
  distilleryTaskParameters,
  distilleryTaskFinished,
  type DistilleryDataMethod,
  type DistilleryTaskReference,
  type DistilleryTaskSlot,
  type DistilleryTaskState,
} from "../task-state";
const logger = createModuleLogger("web-distillery/task-view");
const prefix = "aiohub.distillery.task.v1.";
function restore(
  slot: DistilleryTaskSlot
): DistilleryTaskReference | undefined {
  try {
    const value = JSON.parse(sessionStorage.getItem(prefix + slot) || "null");
    if (
      !value ||
      typeof value.operationId !== "string" ||
      value.operationId.length > 160 ||
      !Object.prototype.hasOwnProperty.call(
        distilleryTaskParameters,
        value.method
      ) ||
      (value.taskId !== undefined && typeof value.taskId !== "string")
    )
      return;
    return {
      operationId: value.operationId,
      method: value.method,
      ...(value.taskId ? { taskId: value.taskId } : {}),
      ...(value.stopRequested === true ? { stopRequested: true } : {}),
    };
  } catch {
    logger.debug("网页任务观察引用暂时无法恢复");
  }
}
/** Window-only projection. Detachment never owns cancellation; only an explicit stop drains the task. */
export function useDistilleryTask<T>(
  slot: DistilleryTaskSlot,
  visible: () => boolean,
  completed: (result: T, method: DistilleryDataMethod) => void
) {
  const store = useWebDistilleryStore();
  if (!store.taskSlots[slot]) {
    const reference = restore(slot);
    if (reference)
      store.taskSlots[slot] = { reference, error: "", applied: false };
  }
  if (!store.resultOperationId) {
    try {
      store.resultOperationId =
        sessionStorage.getItem(prefix + "result-owner") || "";
    } catch {
      logger.debug("网页结果选择暂时无法恢复");
    }
  }
  const state = computed(() => store.taskSlots[slot]);
  const pending = computed(
    () =>
      !!state.value &&
      (!!state.value.reference.stopRequested ||
        !distilleryTaskFinished(state.value.snapshot))
  );
  const error = computed(() => state.value?.error || "");
  const stopping = computed(() => !!state.value?.reference.stopRequested);
  const reconnectable = computed(
    () =>
      !!error.value && !!state.value && (pending.value || !state.value.applied)
  );
  const message = computed(() => {
    if (!state.value) return "";
    if (stopping.value) return "正在停止并清理任务…";
    if (state.value.snapshot?.status === "cancelled") return "已停止";
    if (!pending.value) return "";
    return (
      state.value.snapshot?.progress?.message ||
      (state.value.reference.taskId ? "正在读取任务进度…" : "正在确认任务提交…")
    );
  });
  let suspended = false;
  let observer: AbortController | undefined;
  let cancellation: { operationId: string; promise: Promise<void> } | undefined;
  const current = (entry: DistilleryTaskState) =>
    state.value?.reference.operationId === entry.reference.operationId;
  function persist(entry?: DistilleryTaskState) {
    if (entry && !current(entry)) return;
    try {
      if (entry)
        sessionStorage.setItem(prefix + slot, JSON.stringify(entry.reference));
      else sessionStorage.removeItem(prefix + slot);
    } catch {
      logger.debug("网页任务观察引用暂时无法保存");
    }
  }
  const projection = (task: ToolTaskSnapshot) => ({
    id: task.id,
    status: task.status,
    error: task.error,
    ...(task.progress ? { progress: { message: task.progress.message } } : {}),
  });
  function apply(
    entry: DistilleryTaskState,
    snapshot: ToolTaskSnapshot,
    drained = false
  ) {
    if (!current(entry)) return;
    entry.snapshot = projection(snapshot);
    if (entry.reference.stopRequested && !drained) return;
    if (drained) {
      delete entry.reference.stopRequested;
      persist(entry);
    }
    if (!distilleryTaskFinished(snapshot)) return;
    entry.command = undefined;
    entry.error =
      snapshot.status === "completed" || snapshot.status === "cancelled"
        ? ""
        : snapshot.error?.message || "任务已中断，请重新提交";
    if (
      snapshot.status === "completed" &&
      !entry.applied &&
      !suspended &&
      visible()
    ) {
      // A newer body selection owns the preview even when an older slot finishes later.
      if (
        entry.reference.method === "searchWebData" ||
        !store.resultOperationId ||
        store.resultOperationId === entry.reference.operationId
      )
        completed(snapshot.result as T, entry.reference.method);
      entry.applied = true;
    } else if (snapshot.status !== "completed") entry.applied = true;
  }
  async function cancel(entry: DistilleryTaskState) {
    if (!entry.reference.taskId || !current(entry)) return;
    if (cancellation?.operationId === entry.reference.operationId)
      return cancellation.promise;
    const promise = (async () => {
      try {
        const snapshot = await backendToolsClient.cancelAndDrain(
          entry.reference.taskId!
        );
        // A detached window can settle its control receipt while leaving presentation to reattachment.
        apply(entry, snapshot, true);
      } catch (cause) {
        if (current(entry))
          entry.error =
            cause instanceof Error
              ? cause.message
              : "停止结果尚未确认，请重新连接";
      }
    })();
    cancellation = { operationId: entry.reference.operationId, promise };
    try {
      await promise;
    } finally {
      if (cancellation?.promise === promise) cancellation = undefined;
    }
  }
  function detach() {
    observer?.abort(new DOMException("观察已分离", "AbortError"));
    observer = undefined;
  }
  async function reconnect() {
    const entry = state.value;
    if (
      !entry ||
      suspended ||
      !visible() ||
      observer ||
      (entry.applied &&
        distilleryTaskFinished(entry.snapshot) &&
        !entry.reference.stopRequested)
    )
      return;
    const controller = new AbortController();
    observer = controller;
    entry.error = "";
    try {
      if (!entry.reference.taskId) {
        const receipt = entry.command
          ? await backendToolsClient.submit(JSON.parse(entry.command))
          : (await backendToolsClient.listTasks()).find(
              (task) =>
                task.toolId === "web-distillery" &&
                task.operationId === entry.reference.operationId &&
                task.method === entry.reference.method
            );
        if (!current(entry)) return;
        if (!receipt)
          throw Error(
            "尚未找到任务回执，请重新连接；也可结束本次观察后重新操作"
          );
        entry.reference.taskId = receipt.id;
        entry.command = undefined;
        persist(entry);
      }
      if (!current(entry)) return;
      if (entry.reference.stopRequested) {
        await cancel(entry);
        return;
      }
      controller.signal.throwIfAborted();
      const snapshot = await backendToolsClient.waitForTask(
        entry.reference.taskId,
        {
          signal: controller.signal,
          onProgress(task) {
            if (
              !controller.signal.aborted &&
              current(entry) &&
              !distilleryTaskFinished(task)
            )
              entry.snapshot = projection(task);
          },
        }
      );
      if (!controller.signal.aborted) apply(entry, snapshot);
    } catch (cause) {
      if (!controller.signal.aborted && current(entry))
        entry.error =
          cause instanceof Error
            ? cause.message
            : "任务观察暂时中断，请重新连接";
    } finally {
      if (observer === controller) observer = undefined;
    }
  }
  async function run(method: DistilleryDataMethod, value: unknown) {
    if (pending.value || suspended || !visible()) return false;
    detach();
    const operationId = crypto.randomUUID();
    const command = JSON.stringify({
      operationId,
      toolId: "web-distillery",
      method,
      args: { [distilleryTaskParameters[method]]: value },
    });
    store.taskSlots[slot] = {
      reference: { operationId, method },
      command,
      error: "",
      applied: false,
    };
    if (method !== "searchWebData") {
      store.resultOperationId = operationId;
      try {
        sessionStorage.setItem(prefix + "result-owner", operationId);
      } catch {
        logger.debug("网页结果选择暂时无法保存");
      }
    }
    const entry = state.value!;
    persist(entry);
    await reconnect();
    return current(entry) && entry.snapshot?.status === "completed";
  }
  async function stop() {
    const entry = state.value;
    if (!entry || !pending.value) return;
    entry.reference.stopRequested = true;
    entry.error = "";
    persist(entry);
    if (entry.reference.taskId) await cancel(entry);
    else await reconnect();
  }
  async function dismiss() {
    const entry = state.value;
    if (!entry) return;
    try {
      await ElMessageBox.confirm(
        "结束本次观察后，可在工具任务中查看已提交任务。",
        "结束观察",
        {
          type: "warning",
          lockScroll: false,
          confirmButtonText: "结束观察",
          cancelButtonText: "继续观察",
        }
      );
    } catch {
      return;
    }
    if (!current(entry)) return;
    detach();
    delete store.taskSlots[slot];
    persist();
  }
  watch(
    visible,
    (active) => {
      if (active && !suspended) void reconnect();
      else detach();
    },
    { immediate: true }
  );
  onActivated(() => {
    suspended = false;
    void reconnect();
  });
  onDeactivated(() => {
    suspended = true;
    detach();
  });
  onUnmounted(() => {
    suspended = true;
    detach();
  });
  return {
    pending,
    error,
    stopping,
    reconnectable,
    message,
    run,
    reconnect,
    stop,
    dismiss,
  };
}
