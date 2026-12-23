// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import { ref } from "vue";
import type { MediaTask, MediaTaskStatus, MediaTaskType } from "../types";
import { createModuleLogger } from "@/utils/logger";
import { useMediaStorage } from "./useMediaStorage";
import {
  DEFAULT_MEDIA_CONCURRENCY,
  normalizeMediaConcurrency,
} from "../../../shared/runtime/media-concurrency";

export const MEDIA_TASK_AUTO_CLEAN_DELAY_MS = 5 * 60 * 1000;
const RESTART_ERRORS = {
  pending: "应用重启，排队任务未恢复",
  processing: "应用重启，生成中断",
};

export function isRestartInterruptedTask(task: MediaTask): boolean {
  return (
    task.status === "error" &&
    task.error === task.statusText &&
    (task.error === RESTART_ERRORS.pending ||
      task.error === RESTART_ERRORS.processing)
  );
}

export interface MediaTaskRuntimeSettings {
  maxConcurrentTasks: number;
  autoCleanCompleted: boolean;
}

const runtimeSettings: MediaTaskRuntimeSettings = {
  maxConcurrentTasks: DEFAULT_MEDIA_CONCURRENCY,
  autoCleanCompleted: false,
};

const cleanupTimers = new Map<string, ReturnType<typeof setTimeout>>();
let runtimeSettingsListener: (() => void) | null = null;

export function setMediaTaskRuntimeSettingsListener(listener: () => void) {
  runtimeSettingsListener = listener;
}

export function getMediaTaskRuntimeSettings(): MediaTaskRuntimeSettings {
  return { ...runtimeSettings };
}

const logger = createModuleLogger("media-generator/task-manager");

// 这是一个全局单例，确保任务在不同组件间共享
const globalTasks = ref<MediaTask[]>([]);
let initialized = false;

const normalizeTaskType = (task: MediaTask): MediaTaskType => {
  const type = task.type as string;
  if (type !== "audio") return task.type;

  const params = task.input?.params || {};
  const modelText =
    `${task.input?.modelId || ""} ${task.input?.profileId || ""}`.toLowerCase();
  if (
    modelText.includes("suno") ||
    params.suno_mode !== undefined ||
    params.tags ||
    params.make_instrumental !== undefined
  ) {
    return "music";
  }
  return "speech";
};

const normalizeTask = (task: MediaTask): MediaTask => ({
  ...task,
  type: normalizeTaskType(task),
});

const clearCleanupTimer = (taskId: string) => {
  const timer = cleanupTimers.get(taskId);
  if (timer) {
    clearTimeout(timer);
    cleanupTimers.delete(taskId);
  }
};

let manager: ReturnType<typeof createMediaTaskManager> | undefined;
export function useMediaTaskManager() {
  return (manager ??= createMediaTaskManager());
}

function createMediaTaskManager() {
  const storage = useMediaStorage();
  const saveTasks = () => {
    if (initialized) storage.saveTasksDebounced(globalTasks.value);
  };
  let beforeRemove: ((task: MediaTask) => Promise<boolean>) | undefined;

  /**
   * 初始化任务池
   */
  const init = async () => {
    if (initialized) return;
    try {
      const tasks = await storage.loadTasks();
      let recoveredCount = 0;
      globalTasks.value = Array.isArray(tasks)
        ? tasks.map((task) => {
            const normalizedTask = normalizeTask(task);
            // 生成请求不能跨进程恢复。将上次退出时仍在运行或排队的任务
            // 明确落为错误，避免重启后任务池永久显示为 pending/processing。
            if (
              normalizedTask.status === "pending" ||
              normalizedTask.status === "processing"
            ) {
              recoveredCount += 1;
              const error = RESTART_ERRORS[normalizedTask.status];
              return {
                ...normalizedTask,
                status: "error" as const,
                error,
                statusText: error,
              };
            }
            return normalizedTask;
          })
        : [];
      initialized = true;
      if (recoveredCount > 0) {
        await storage.saveTasks(globalTasks.value);
      }
      if (runtimeSettings.autoCleanCompleted) {
        globalTasks.value
          .filter((task) => task.status === "completed")
          .forEach((task) => scheduleCompletedCleanup(task.id));
      }
      logger.info("全局任务池初始化完成", {
        count: globalTasks.value.length,
        recoveredCount,
      });
    } catch (error) {
      logger.error("全局任务池初始化失败", error);
    }
  };

  /**
   * 应用设置页中的任务运行时配置。
   * 任务池是全局单例，因此配置也必须在各个工作区实例之间共享。
   */
  const configureRuntimeSettings = (
    settings: Partial<MediaTaskRuntimeSettings>
  ) => {
    runtimeSettings.maxConcurrentTasks = normalizeMediaConcurrency(
      settings.maxConcurrentTasks,
      runtimeSettings.maxConcurrentTasks
    );
    runtimeSettingsListener?.();
    if (
      settings.autoCleanCompleted === undefined ||
      settings.autoCleanCompleted === runtimeSettings.autoCleanCompleted
    )
      return;
    runtimeSettings.autoCleanCompleted = settings.autoCleanCompleted;
    if (runtimeSettings.autoCleanCompleted) {
      globalTasks.value
        .filter((task) => task.status === "completed")
        .forEach((task) => scheduleCompletedCleanup(task.id));
    } else {
      cleanupTimers.forEach((_, taskId) => clearCleanupTimer(taskId));
    }
  };

  const scheduleCompletedCleanup = (taskId: string, retry = false) => {
    if (!runtimeSettings.autoCleanCompleted || cleanupTimers.has(taskId))
      return;
    cleanupTimers.set(
      taskId,
      setTimeout(async () => {
        cleanupTimers.delete(taskId);
        const task = getTask(taskId);
        if (task?.status !== "completed" || !runtimeSettings.autoCleanCompleted)
          return;
        const removed = await removeTask(taskId, true);
        if (
          !removed &&
          !retry &&
          getTask(taskId) === task &&
          task.status === "completed"
        )
          scheduleCompletedCleanup(taskId, true);
      }, MEDIA_TASK_AUTO_CLEAN_DELAY_MS)
    );
  };

  const addTask = (task: MediaTask) => {
    const normalizedTask = normalizeTask(task);
    // 检查是否已经存在
    if (!globalTasks.value.find((t) => t.id === normalizedTask.id)) {
      globalTasks.value.unshift(normalizedTask);
      saveTasks();
      logger.debug("已添加全局任务到任务池", { taskId: normalizedTask.id });
    }
  };

  /**
   * 更新任务状态
   */
  const updateTaskStatus = (
    taskId: string,
    status: MediaTaskStatus,
    updates?: Partial<MediaTask>
  ) => {
    const task = globalTasks.value.find((t) => t.id === taskId);
    if (task) {
      const completed = task.status === "completed";
      task.status = status;
      if (updates) {
        Object.assign(task, updates);
      }
      if (status === "completed") {
        if (!completed) task.completedAt = Date.now();
        scheduleCompletedCleanup(taskId);
      } else {
        clearCleanupTimer(taskId);
      }
      saveTasks();
      logger.debug("全局任务状态更新", { taskId, status });
    }
  };

  // 自动和手动清理共用同一出口；会话结果先落盘，失败时保留任务。
  const removeTask = async (taskId: string, automatic = false) => {
    const task = getTask(taskId);
    if (!task || !isFinished(task)) return false;
    if (beforeRemove && !(await beforeRemove(task))) return false;
    if (
      automatic &&
      (!runtimeSettings.autoCleanCompleted || task.status !== "completed")
    )
      return false;
    const index = globalTasks.value.indexOf(task);
    if (index < 0 || !isFinished(task)) return false;
    clearCleanupTimer(taskId);
    globalTasks.value.splice(index, 1);
    saveTasks();
    return true;
  };

  /**
   * 获取任务
   */
  const getTask = (taskId: string) => {
    return globalTasks.value.find((t) => t.id === taskId);
  };

  const isFinished = (task: MediaTask) =>
    task.status === "completed" ||
    task.status === "error" ||
    task.status === "cancelled";

  return {
    tasks: globalTasks,
    init,
    setBeforeRemove(handler: NonNullable<typeof beforeRemove>) {
      beforeRemove = handler;
    },
    saveTasks,
    isFinished,
    addTask,
    updateTaskStatus,
    removeTask,
    getTask,
    configureRuntimeSettings,
  };
}
