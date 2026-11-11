// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { defineStore } from "pinia";
import { computed, onScopeDispose, ref, watch } from "vue";
import type { Asset } from "@/types/asset-management";
import type {
  TranscriptionConfig,
  TranscriptionTask,
} from "../../../shared/transcription/types";
import {
  transcriptionConfig,
  ensureTranscriptionConfig,
  saveTranscriptionConfig,
  saveTranscriptionConfigDebounced,
} from "../settings-state";
import { backendTranscriptionClient } from "@/services/backend-transcription-client";
import { TranscriptionTaskProjection } from "@/services/transcription-task-projection";
import {
  toTranscriptionTask,
  type TranscriptionSubmit,
} from "@/shared/transcription/runtime";
import { createConfigManager } from "@/utils/configManager";
import { getCurrentWindow } from "@/platform/native/window";
import { createModuleLogger } from "@/utils/logger";
const logger = createModuleLogger("transcription/store");
export const useTranscriptionStore = defineStore("transcription", () => {
  const storage = createConfigManager<{ entries: TranscriptionSubmit[] }>({
    moduleName: "transcription",
    atomicSave: true,
    fileName:
      "submissions-" + encodeURIComponent(getCurrentWindow().label) + ".json",
    createDefault: () => ({ entries: [] }),
  });
  const projection = new TranscriptionTaskProjection(
    backendTranscriptionClient,
    {
      load: async () => (await storage.load({ throwOnError: true })).entries,
      save: (entries) => storage.save({ entries }),
    }
  );
  const tasks = ref<TranscriptionTask[]>([]),
    taskError = ref(""),
    pendingSubmissions = ref(0),
    loadingTasks = ref(false),
    isInitialized = ref(false);
  const config = transcriptionConfig;
  const pendingWorkbenchAssetId = ref<string | null>(null);
  const refreshProjection = () => {
    const previous = new Map(tasks.value.map((task) => [task.id, task]));
    tasks.value = projection.listTasks().map((record) => {
      const next = toTranscriptionTask(record),
        old = previous.get(next.id);
      return old &&
        JSON.stringify({ ...old, resultText: undefined }) ===
          JSON.stringify({ ...next, resultText: undefined })
        ? old
        : next;
    });
    taskError.value = projection.error;
    pendingSubmissions.value = projection.pendingCount;
  };
  const unsubscribe = projection.subscribe(refreshProjection);
  onScopeDispose(unsubscribe);
  const processingCount = computed(
    () => tasks.value.filter((task) => task.status === "processing").length
  );
  watch(
    config,
    () => {
      if (isInitialized.value) saveTranscriptionConfigDebounced();
    },
    { deep: true }
  );
  let initialization: Promise<void> | undefined;
  const init = () =>
    (initialization ??= (async () => {
      try {
        await ensureTranscriptionConfig();
      } catch (error) {
        logger.warn("转写配置暂时无法读取", error);
      }
      try {
        await projection.recover();
      } catch {
        /* Pending identity and actionable error stay in the projection. */
      }
      try {
        await projection.refresh();
      } catch {
        /* Keep the last accepted view. */
      }
      isInitialized.value = true;
    })().finally(() => {
      initialization = undefined;
    }));
  const refreshTasks = async () => {
    loadingTasks.value = true;
    try {
      await projection.refresh();
    } catch {
      /* The projection reports errors inline. */
    } finally {
      loadingTasks.value = false;
    }
  };
  const recoverSubmissions = async () => {
    try {
      await projection.recover();
      await projection.refresh();
    } catch {
      /* The projection retains the original submission. */
    }
  };
  const submitTask = async (
    asset: Asset,
    overrideConfig?: Partial<TranscriptionConfig>
  ) => {
    if (
      asset.path.startsWith("blob:") ||
      asset.importStatus === "pending" ||
      asset.importStatus === "importing"
    )
      throw Error("请等待资产导入完成后再开始转写");
    return toTranscriptionTask(
      await projection.submit(asset.id, overrideConfig)
    );
  };
  const getTaskByAssetId = (assetId: string) =>
    tasks.value.find(
      (task) =>
        task.assetId === assetId &&
        (task.status === "pending" || task.status === "processing")
    ) ?? tasks.value.find((task) => task.assetId === assetId);
  const cancelTask = async (assetId: string) => {
    const task = getTaskByAssetId(assetId);
    if (task) return projection.cancel(task.id);
  };
  const removeTask = (id: string) => projection.hide([id]);
  const clearFinishedTasks = () =>
    projection.hide(
      tasks.value
        .filter((task) => !["pending", "processing"].includes(task.status))
        .map((task) => task.id)
    );
  void init();
  return {
    tasks,
    config,
    processingCount,
    isInitialized,
    pendingWorkbenchAssetId,
    taskError,
    pendingSubmissions,
    loadingTasks,
    init,
    refreshTasks,
    recoverSubmissions,
    submitTask,
    cancelTask,
    removeTask,
    clearFinishedTasks,
    getTaskByAssetId,
    readTask: projection.detail.bind(projection),
    saveConfig: saveTranscriptionConfig,
  };
});
