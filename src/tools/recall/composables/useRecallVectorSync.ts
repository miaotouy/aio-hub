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

import { useLlmProfiles } from "@/composables/useLlmProfiles";
import { useLlmRequest } from "@/composables/useLlmRequest";
import { useNotification } from "@/composables/useNotification";
import { customMessage } from "@/utils/customMessage";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { createModuleLogger } from "@/utils/logger";
import { useRecallCollectionStore } from "../stores/recallCollectionStore";
import { recallStorage } from "../utils/recallStorage";
import {
  getPureModelId,
  getProfileId,
  parseModelCombo,
} from "@/utils/modelIdUtils";
import { performGenerateTags, mergeTags } from "../core/tagGenerator";
import { IndexingOrchestrator, VectorSyncManager } from "../logic/orchestrator";
import { invoke } from "@/platform/native/core";
import type { RecallCollectionMeta } from "../../../shared/recall/types/recall-collection";
import type { RecallEntry } from "../../../shared/recall/types/recall-entry";

const errorHandler = createModuleErrorHandler("useRecallVectorSync");
const logger = createModuleLogger("useRecallVectorSync");

export function useRecallVectorSync() {
  const store = useRecallCollectionStore();
  const notify = useNotification();
  const orchestrator = new IndexingOrchestrator({
    requestSettings: store.config.embeddingRequestSettings,
  });
  const syncManager = new VectorSyncManager(orchestrator);

  /**
   * 批量更新向量
   */
  async function updateVectors(
    recallIds?: string[],
    entryIds?: string[],
    options: { customComboId?: string } = {}
  ) {
    const comboId = options.customComboId || store.config.defaultEmbeddingModel;
    if (!comboId) {
      customMessage.warning("请先在设置中配置默认 Embedding 模型");
      return;
    }

    const [profileId, pureModelId] = parseModelCombo(comboId);
    const { profiles } = useLlmProfiles();
    const profile = profiles.value.find((p) => p.id === profileId);
    if (!profile) {
      customMessage.error("未找到对应的模型配置 Profile");
      return;
    }

    // 1. 收集任务 (使用 Logic 层能力)
    let missingMap: [string, string][] = [];
    if (entryIds && store.activeBaseId) {
      missingMap = entryIds.map((id) => [store.activeBaseId!, id]);
    } else {
      const targetRecallIds =
        recallIds || (store.activeBaseId ? [store.activeBaseId] : []);
      if (targetRecallIds.length === 0) return;
      const coverage = await syncManager.checkCoverage({
        recallIds: targetRecallIds,
        modelId: pureModelId,
      });
      missingMap = coverage.missingMap;
    }

    if (missingMap.length === 0) {
      if (!entryIds) customMessage.info("所有条目已是最新向量化状态");
      return;
    }

    store.indexingProgress = {
      total: missingMap.length,
      current: 0,
      isIndexing: true,
      shouldStop: false,
      failedDetails: new Map(),
    };

    try {
      await syncManager.syncMissingVectors({
        missingMap,
        modelId: pureModelId,
        profile,
        onProgress: (p) => {
          store.indexingProgress.current = p.current;
        },
        shouldStop: () => store.indexingProgress.shouldStop,
      });

      if (store.indexingProgress.shouldStop) {
        notify.warning(
          "进度已手动停止",
          `共处理 ${store.indexingProgress.current} 项`
        );
      } else {
        notify.success(
          "向量化任务全部完成",
          `成功补齐了 ${store.indexingProgress.total} 项索引。`,
          {
            source: "recall",
          }
        );
      }
    } catch (e) {
      errorHandler.error(e, "向量同步任务执行异常");
    } finally {
      store.indexingProgress.isIndexing = false;
      await store.validateVectorStatus();
      await store.updateGlobalStats(true);
    }
  }

  /**
   * 一键同步所有思绪集
   */
  async function syncAllBases() {
    if (store.indexingProgress.isIndexing) return;
    const recallIds = store.bases.map((b) => b.id);
    await updateVectors(recallIds);
  }

  /**
   * 批量向量化标签
   */
  async function batchVectorizeTags(recallIds: string[]) {
    if (recallIds.length === 0) return;
    const comboId = store.config.defaultEmbeddingModel;
    if (!comboId) return;

    const [profileId] = comboId.split(":");
    const { profiles } = useLlmProfiles();
    const profile = profiles.value.find((p) => p.id === profileId);
    if (!profile) return;

    const allTags = new Set<string>();
    const pureModelId = getPureModelId(comboId);

    // 收集所有标签
    for (const id of recallIds) {
      const meta = await invoke<RecallCollectionMeta | null>(
        "recall_load_base_meta",
        {
          recallId: id,
          modelId: pureModelId,
        }
      );
      if (!meta) continue;
      meta.entries.forEach((e) => e.tags?.forEach((t) => allTags.add(t)));
    }

    if (allTags.size === 0) return;

    store.indexingProgress = {
      total: allTags.size,
      current: 0,
      isIndexing: true,
      shouldStop: false,
      failedDetails: new Map(),
    };

    try {
      await orchestrator.syncTags({
        tags: Array.from(allTags),
        modelId: pureModelId,
        profile,
        shouldStop: () => store.indexingProgress.shouldStop,
        onProgress: (processed) => {
          store.indexingProgress.current += processed;
        },
      });
      customMessage.success("标签池向量同步任务已完成");
    } finally {
      store.indexingProgress.isIndexing = false;
      await store.updateGlobalStats(true);
    }
  }

  /**
   * 批量生成标签
   */
  async function batchGenerateTags(
    entryIds: string[],
    options: { force?: boolean } = {}
  ) {
    if (!store.activeBaseId || !store.activeBaseMeta || entryIds.length === 0)
      return;

    const config = store.config.tagGeneration;
    if (!config.enabled || !config.modelId) {
      customMessage.warning("请先在设置中启用标签生成并配置模型");
      return;
    }

    const { profiles } = useLlmProfiles();
    const { sendRequest } = useLlmRequest();
    const profile = profiles.value.find(
      (p) => p.id === getProfileId(config.modelId)
    );
    if (!profile) return;

    const tasks = entryIds.filter((id) => {
      const entry = store.activeBaseMeta!.entries.find((e) => e.id === id);
      return entry && (options.force || !entry.tags || entry.tags.length === 0);
    });

    if (tasks.length === 0) return;

    store.indexingProgress = {
      total: tasks.length,
      current: 0,
      isIndexing: true,
      shouldStop: false,
      failedDetails: new Map(),
    };

    const maxConcurrent = config.requestSettings?.maxConcurrent ?? 3;
    const queue = [...tasks];

    try {
      const workers = Array(Math.min(maxConcurrent, queue.length))
        .fill(null)
        .map(async () => {
          while (queue.length > 0 && !store.indexingProgress.shouldStop) {
            const id = queue.shift();
            if (!id) break;

            try {
              const fullEntry = await invoke<RecallEntry | null>(
                "recall_load_entry",
                {
                  recallId: store.activeBaseId!,
                  entryId: id,
                }
              );
              if (!fullEntry || !fullEntry.content) continue;

              const newTags = await performGenerateTags({
                content: fullEntry.content,
                config,
                profile,
                sendRequest,
              });

              const merged = mergeTags(fullEntry.tags || [], newTags);
              const updated = {
                ...fullEntry,
                tags: merged,
                updatedAt: Date.now(),
              };

              await recallStorage.saveEntry(store.activeBaseId!, updated);

              // 同步 UI 状态
              const idx = store.activeBaseMeta!.entries.findIndex(
                (e) => e.id === id
              );
              if (idx !== -1) {
                store.activeBaseMeta!.entries[idx].tags = merged.map((t) =>
                  typeof t === "string" ? t : t.name
                );
                store.activeBaseMeta!.entries[idx].updatedAt =
                  updated.updatedAt;
              }
              store.entriesCache.set(id, updated);
            } catch (e) {
              logger.error(`条目[${id}]生成标签失败`, e);
            } finally {
              store.indexingProgress.current++;
            }
          }
        });

      await Promise.all(workers);
      customMessage.success("标签批量生成任务结束");
    } finally {
      store.indexingProgress.isIndexing = false;
      await store.syncBaseMeta();
      await store.loadBases();
    }
  }

  return {
    updateVectors,
    syncAllBases,
    batchVectorizeTags,
    batchGenerateTags,
  };
}
