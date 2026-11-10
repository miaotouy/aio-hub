// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { defineStore } from "pinia";
import { onScopeDispose, ref } from "vue";
import { backendToolsClient } from "@/services/backend-tools-client";
import { projectAsyncTask } from "@/shared/runtime/async-task-projection";
import type { AsyncTaskMetadata } from "@/shared/runtime/async-task";
import { createModuleErrorHandler } from "@/utils/errorHandler";
const handler = createModuleErrorHandler("tool-calling/task-projection");
/** Targeted backend observations only; leaving a card releases its observation. */
export const useAsyncTaskStore = defineStore("asyncTask", () => {
  const tasks = ref(new Map<string, AsyncTaskMetadata>());
  const errors = ref(new Map<string, string>());
  const observations = new Map<
    string,
    { count: number; timer?: ReturnType<typeof setTimeout>; stopped: boolean }
  >();
  const missing = new Set<string>();
  const reading = new Map<string, Promise<AsyncTaskMetadata | undefined>>();
  let disposed = false;
  const getTask = (id: string) => tasks.value.get(id);
  function readTask(id: string): Promise<AsyncTaskMetadata | undefined> {
    if (disposed) return Promise.resolve(undefined);
    const current = reading.get(id);
    if (current) return current;
    const request = backendToolsClient
      .read(id)
      .then(({ snapshot }) => {
        const task = projectAsyncTask(snapshot);
        missing.delete(id);
        if (!disposed && observations.has(id)) {
          tasks.value.set(id, task);
          errors.value.delete(id);
        }
        return task;
      })
      .catch((cause) => {
        if ((cause as { code?: string })?.code === "TASK_NOT_FOUND")
          missing.add(id);
        if (!disposed && observations.has(id)) {
          const message =
            cause instanceof Error ? cause.message : "任务暂时无法读取，请重试";
          if (errors.value.get(id) !== message)
            handler.handle(cause, { showToUser: false });
          errors.value.set(id, message);
        }
        return tasks.value.get(id);
      })
      .finally(() => reading.delete(id));
    reading.set(id, request);
    return request;
  }
  function observeTask(id: string) {
    let observation = observations.get(id);
    if (!observation) {
      observation = { count: 0, stopped: false };
      observations.set(id, observation);
      const target = observation;
      const poll = async () => {
        const task = await readTask(id);
        if (disposed || target.stopped || missing.has(id)) return;
        if (
          !task ||
          errors.value.has(id) ||
          ["pending", "running"].includes(task.status)
        )
          target.timer = setTimeout(() => {
            void poll();
          }, 1000);
      };
      void poll();
    }
    observation.count++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (--observation!.count > 0) return;
      observation!.stopped = true;
      clearTimeout(observation!.timer);
      observations.delete(id);
      tasks.value.delete(id);
      errors.value.delete(id);
      missing.delete(id);
    };
  }
  async function cancelTask(id: string) {
    const task = await backendToolsClient.cancel(id);
    if (!disposed && observations.has(id))
      tasks.value.set(id, projectAsyncTask(task));
  }
  onScopeDispose(() => {
    disposed = true;
    for (const observation of observations.values()) {
      observation.stopped = true;
      clearTimeout(observation.timer);
    }
    observations.clear();
    missing.clear();
    tasks.value.clear();
    errors.value.clear();
  });
  return { tasks, errors, getTask, readTask, observeTask, cancelTask };
});
