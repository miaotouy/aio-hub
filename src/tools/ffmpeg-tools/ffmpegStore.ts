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

import { defineStore } from "pinia";
import { ref, watch, computed } from "vue";
import type { FFmpegTask, FFmpegConfig, FFmpegPreset } from "./types";
import type { FFmpegParams } from "../../shared/ffmpeg/types";
import { DEFAULT_FFMPEG_CONFIG, BUILTIN_PRESETS } from "./config";
import {
  ffmpegConfigManager,
  ffmpegTasksManager,
  ffmpegPresetsManager,
} from "./utils/persistence";
import {
  isTerminalStatus,
  shouldIgnoreStatusUpdate,
  isPathReserved,
  reservePath,
} from "./utils/lifecycle";
import { createModuleLogger } from "@/utils/logger";

const logger = createModuleLogger("ffmpegStore");

export const useFFmpegStore = defineStore("ffmpeg-tools", () => {
  // 状态
  const tasks = ref<FFmpegTask[]>([]);
  const config = ref<FFmpegConfig>({ ...DEFAULT_FFMPEG_CONFIG });
  const presets = ref<FFmpegPreset[]>([]);
  const isInitialized = ref(false);
  const outputReservations = ref<Record<string, string>>({});

  /** 合并后的预设列表：内置预设 + 用户自定义预设 */
  const allPresets = computed(() => [...BUILTIN_PRESETS, ...presets.value]);

  // 加载配置
  const loadConfig = async () => {
    try {
      config.value = await ffmpegConfigManager.load();
    } catch (e) {
      logger.warn("加载 FFmpeg 配置失败", e);
    }
  };

  // 加载任务
  const loadTasks = async () => {
    try {
      const data = await ffmpegTasksManager.load();
      const list = data.list || [];
      // 处理应用重启后的任务状态
      tasks.value = list.map((task) => {
        if (task.status === "processing" || task.status === "pending") {
          return {
            ...task,
            status: "cancelled",
            error: "应用重启，任务已自动取消",
          };
        }
        return task;
      });
    } catch (e) {
      logger.warn("加载 FFmpeg 任务失败", e);
    }
  };

  /** 加载用户自定义预设 */
  const loadPresets = async () => {
    try {
      const data = await ffmpegPresetsManager.load();
      presets.value = data.list || [];
    } catch (e) {
      logger.warn("加载 FFmpeg 预设失败", e);
    }
  };

  // 保存配置
  const saveConfig = () => {
    ffmpegConfigManager.saveDebounced(config.value);
  };

  // 保存任务
  const saveTasks = () => {
    const tasksToSave = tasks.value.slice(0, 500); // 限制保存数量
    ffmpegTasksManager.saveDebounced({ list: tasksToSave });
  };

  /** 保存用户自定义预设 */
  const savePresets = () => {
    ffmpegPresetsManager.saveDebounced({ list: presets.value });
  };

  // 监听配置变化
  watch(
    config,
    () => {
      if (!isInitialized.value) return;
      saveConfig();
    },
    { deep: true }
  );

  // 监听任务变化
  watch(
    tasks,
    () => {
      if (!isInitialized.value) return;
      saveTasks();
    },
    { deep: true }
  );

  // 监听预设变化
  watch(
    presets,
    () => {
      if (!isInitialized.value) return;
      savePresets();
    },
    { deep: true }
  );

  // Getters
  const pendingTasks = computed(() =>
    tasks.value.filter((t) => t.status === "pending")
  );
  const activeTasks = computed(() =>
    tasks.value.filter((t) => t.status === "processing")
  );
  const completedTasks = computed(() =>
    tasks.value.filter((t) => t.status === "completed")
  );

  // 初始化
  const init = async () => {
    if (isInitialized.value) return;
    await Promise.all([loadConfig(), loadTasks(), loadPresets()]);
    isInitialized.value = true;
    logger.info("FFmpeg Store 初始化完成");
  };

  // Actions
  const addTask = (
    task: Omit<FFmpegTask, "id" | "status" | "progress" | "createdAt">
  ) => {
    const newTask: FFmpegTask = {
      ...task,
      id: crypto.randomUUID(),
      status: "pending",
      progress: {
        percent: 0,
        currentTime: 0,
        speed: "0x",
        bitrate: "0kbps",
        totalDuration: 0,
      },
      createdAt: Date.now(),
    };
    tasks.value.unshift(newTask);
    return newTask;
  };

  const releaseTaskReservation = (id: string) => {
    const reservations = outputReservations.value;
    for (const key of Object.keys(reservations)) {
      if (reservations[key] === id) {
        delete reservations[key];
      }
    }
  };

  const updateTask = (id: string, updates: Partial<FFmpegTask>) => {
    const task = tasks.value.find((t) => t.id === id);
    if (!task) return;
    if (
      updates.status !== undefined &&
      shouldIgnoreStatusUpdate(task.status, updates.status)
    ) {
      return;
    }
    Object.assign(task, updates);
    if (updates.status && isTerminalStatus(updates.status)) {
      task.completedAt = Date.now();
      releaseTaskReservation(id);
    }
  };

  const updateTaskProgress = (
    id: string,
    progress: Partial<FFmpegTask["progress"]>
  ) => {
    const task = tasks.value.find((t) => t.id === id);
    if (task && !isTerminalStatus(task.status)) {
      task.progress = { ...task.progress, ...progress };
    }
  };

  const reserveOutputPath = (taskId: string, path: string): boolean => {
    return reservePath(outputReservations.value, taskId, path);
  };

  const releaseOutputPath = (taskId: string) => {
    releaseTaskReservation(taskId);
  };

  const isOutputPathReserved = (path: string, taskId = ""): boolean => {
    return isPathReserved(outputReservations.value, path, taskId);
  };

  const addTaskLog = (id: string, log: string) => {
    const task = tasks.value.find((t) => t.id === id);
    if (task) {
      if (!task.logs) task.logs = [];
      task.logs.push(log);
      // 限制日志数量，防止内存溢出
      if (task.logs.length > 2000) {
        task.logs.shift();
      }
    }
  };

  const removeTask = (id: string) => {
    releaseTaskReservation(id);
    const index = tasks.value.findIndex((t) => t.id === id);
    if (index !== -1) {
      tasks.value.splice(index, 1);
    }
  };

  const clearCompletedTasks = () => {
    tasks.value = tasks.value.filter((t) => t.status !== "completed");
  };

  const resetConfig = () => {
    config.value = { ...DEFAULT_FFMPEG_CONFIG };
  };

  // --- 预设操作 ---

  /** 将当前参数保存为新预设 */
  const saveAsPreset = (
    name: string,
    description: string,
    params: Partial<FFmpegParams>
  ) => {
    const newPreset: FFmpegPreset = {
      id: crypto.randomUUID(),
      name,
      description,
      params,
      isSystem: false,
      createdAt: Date.now(),
    };
    presets.value.push(newPreset);
    return newPreset;
  };

  /** 删除用户自定义预设 */
  const deletePreset = (presetId: string) => {
    const idx = presets.value.findIndex((p) => p.id === presetId);
    if (idx !== -1) {
      presets.value.splice(idx, 1);
      return true;
    }
    return false;
  };

  /** 重命名预设 */
  const renamePreset = (presetId: string, newName: string) => {
    const preset = presets.value.find((p) => p.id === presetId);
    if (preset) {
      preset.name = newName;
      return true;
    }
    return false;
  };

  // 立即初始化
  init();

  return {
    tasks,
    config,
    presets,
    allPresets,
    isInitialized,
    outputReservations,
    pendingTasks,
    activeTasks,
    completedTasks,
    init,
    addTask,
    updateTask,
    updateTaskProgress,
    addTaskLog,
    removeTask,
    clearCompletedTasks,
    resetConfig,
    reserveOutputPath,
    releaseOutputPath,
    isOutputPathReserved,
    saveAsPreset,
    deletePreset,
    renamePreset,
  };
});
