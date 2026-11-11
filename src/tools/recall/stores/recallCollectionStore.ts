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
import { watch, shallowRef } from "vue";
import { invoke } from "@/platform/native/core";
import { customMessage } from "@/utils/customMessage";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { createModuleLogger } from "@/utils/logger";
import type {
  RecallCollectionIndex,
  RecallCollectionMeta,
  WorkspaceConfig,
} from "../../../shared/recall/types/recall-collection";
import type { RecallEntry } from "../../../shared/recall/types/recall-entry";
import type { RecallMonitorMessage, RecallMessageType } from "../types/monitor";
import { getRecallSettingsConfig } from "../config";
import { DEFAULT_WORKSPACE_CONFIG } from "../../../shared/recall/defaults";
import { recallStorage, type WorkspaceData } from "../utils/recallStorage";
import { getPureModelId } from "@/utils/modelIdUtils";
import { recallTimestampMs } from "../utils/recallTime";
import { listen } from "@/platform/native/events";

const errorHandler = createModuleErrorHandler("recall-store");
const logger = createModuleLogger("recall-store");

export const useRecallCollectionStore = defineStore("recallCollection", {
  state: () => ({
    /** 全局工作区数据 */
    workspace: null as WorkspaceData | null,
    workspaceEpoch: 0,
    workspaceObserverRegistered: false,
    workspaceError: "",
    /** 思绪集列表索引 (从 workspace 同步) */
    bases: [] as RecallCollectionIndex[],
    /** 当前激活的思绪集 ID */
    activeBaseId: null as string | null,
    /** 当前激活的思绪集元数据 */
    activeBaseMeta: null as RecallCollectionMeta | null,
    /** 条目 ID 列表 (用于列表展示) */
    loadedEntryIds: [] as string[],
    /** 条目缓存 (Map 存储 ID -> RecallEntry) */
    entriesCache: new Map<string, RecallEntry>(),
    /** 当前选中的条目 ID */
    activeEntryId: null as string | null,
    /** 工作区配置 (从 workspace.config 同步) */
    config: structuredClone(DEFAULT_WORKSPACE_CONFIG) as WorkspaceConfig,
    /** 默认模型变化监听是否已在当前 store 实例注册 */
    modelWatcherRegistered: false,
    /** 全局加载状态 */
    loading: false,
    /** 向量化进度 */
    indexingProgress: {
      total: 0,
      current: 0,
      isIndexing: false,
      shouldStop: false,
      /** 失败详情记录: id -> reason */
      failedDetails: new Map<string, string>(),
    },
    /** 当前库在当前模型下已向量化的条目 ID 集合 */
    vectorizedIds: new Set<string>(),
    /** 正在向量化中的条目 ID 集合 (内存状态) */
    pendingIds: new Set<string>(),
    /** 向量化失败的条目 ID 集合 (内存状态) */
    failedIds: new Set<string>(),
    /** 全局统计信息 */
    globalStats: {
      totalEntries: 0,
      vectorizedEntries: 0,
      totalTokens: 0,
      totalTags: 0,
      vectorizedTags: 0,
      tagPoolSize: 0,
      allDiscoveredTags: [] as string[],
      tagUsageStats: {} as Record<string, number>,
      /** 每个思绪集的详细统计 */
      basesStats: {} as Record<string, { total: number; vectorized: number }>,
      lastUpdated: 0,
      lastModelId: "",
    },
    /** 思绪集排序配置 */
    baseSort: {
      field: "updatedAt" as "updatedAt" | "name" | "entryCount",
      order: "desc" as "asc" | "desc",
    },
    /** 条目排序配置 */
    entrySort: {
      field: "updatedAt" as "updatedAt" | "key" | "priority",
      order: "desc" as "asc" | "desc",
    },
    /** 监控系统状态 */
    monitor: {
      logs: shallowRef<RecallMonitorMessage[]>([]),
      buffer: [] as RecallMonitorMessage[], // 临时缓冲区
      isPaused: false,
      filter: {
        keyword: "",
        level: null as string | null,
        module: null as string | null,
        type: null as RecallMessageType | null,
      },
      stats: {
        logsPerMinute: 0,
        errorRate: 0,
        lastUpdate: 0,
        typeDistribution: {
          RAG: 0,
          Index: 0,
          System: 0,
          Chain: 0,
        },
        avgRagDuration: 0,
        ragDurationHistory: [] as number[],
      },
      maxCapacity: 1000,
    },
  }),

  getters: {
    /** 当前选中的条目对象 */
    activeEntry: (state) => {
      if (!state.activeEntryId) return null;
      return state.entriesCache.get(state.activeEntryId) || null;
    },
    /**
     * 排序后的思绪集列表
     */
    sortedBases: (state) => {
      const { field, order } = state.baseSort;
      return [...state.bases].sort((a, b) => {
        let result = 0;
        if (field === "name") {
          result = a.name.localeCompare(b.name, "zh-CN");
        } else if (field === "updatedAt") {
          result =
            recallTimestampMs(a.updatedAt) - recallTimestampMs(b.updatedAt);
        } else {
          result = (a[field] || 0) - (b[field] || 0);
        }
        return order === "asc" ? result : -result;
      });
    },
    /**
     * 排序后的条目列表 (基于 meta 中的索引项)
     */
    sortedEntries: (state) => {
      if (!state.activeBaseMeta?.entries) return [];
      const { field, order } = state.entrySort;
      return [...state.activeBaseMeta.entries].sort((a, b) => {
        let result = 0;
        if (field === "key") {
          result = a.key.localeCompare(b.key, "zh-CN");
        } else if (field === "updatedAt") {
          result =
            recallTimestampMs(a.updatedAt) - recallTimestampMs(b.updatedAt);
        } else {
          result = (a[field] || 0) - (b[field] || 0);
        }
        return order === "asc" ? result : -result;
      });
    },

    settingsConfig: () => getRecallSettingsConfig(),

    /**
     * 当前库的统计信息 (基于全局统计中的数据，更准确)
     */
    activeBaseStats: (state) => {
      if (!state.activeBaseMeta?.entries || !state.activeBaseId) return null;
      const entries = state.activeBaseMeta.entries;
      const total = entries.length;

      // 使用内存中的 ID 集合计算统计信息
      const indexed = state.vectorizedIds.size;
      const pending = state.pendingIds.size;
      const failed = state.failedIds.size;

      let totalChars = 0;
      state.entriesCache.forEach((e) => {
        totalChars += e.content.length;
      });

      return {
        total,
        indexed,
        pending,
        failed,
        indexedRate: total > 0 ? (indexed / total) * 100 : 0,
        totalChars,
        updatedAt: state.activeBaseMeta.updatedAt,
        createdAt: state.activeBaseMeta.createdAt,
      };
    },
  },

  actions: {
    /**
     * 确保默认 Embedding 模型变化监听仅注册一次
     */
    ensureModelWatcher() {
      if (this.modelWatcherRegistered) return;

      this.modelWatcherRegistered = true;
      watch(
        () => this.config.defaultEmbeddingModel,
        (newModel, oldModel) => {
          if (newModel !== oldModel) {
            logger.info("检测到默认模型变化，触发状态校验", {
              newModel,
              oldModel,
            });
            this.validateVectorStatus();
          }
        }
      );
    },

    /**
     * 初始化工作区
     */
    async init() {
      this.loading = true;
      try {
        // SQLite repository 与内存读模型由 Tauri 应用启动周期管理。
        await this.loadBases();
      } catch (e) {
        errorHandler.error(e, "初始化思绪集失败");
      } finally {
        this.loading = false;
      }
    },

    /**
     * 加载思绪集列表及配置
     */
    async observeWorkspace() {
      if (this.workspaceObserverRegistered) return;
      this.workspaceObserverRegistered = true;
      try {
        await listen("recall-workspace://changed", () => {
          void this.refreshWorkspace().catch((error) => {
            errorHandler.error(error, "刷新思绪集设置失败");
          });
        });
      } catch (error) {
        this.workspaceObserverRegistered = false;
        throw error;
      }
    },

    async refreshWorkspace() {
      const epoch = ++this.workspaceEpoch;
      try {
        const workspace = await recallStorage.loadWorkspace();
        if (epoch !== this.workspaceEpoch) return;
        this.workspace = { ...workspace, bases: [] };
        this.config = workspace.config;
        this.bases = workspace.bases;
        this.workspaceError = "";
        this.ensureModelWatcher();
      } catch (error) {
        if (epoch === this.workspaceEpoch)
          this.workspaceError =
            error instanceof Error
              ? error.message
              : "思绪集设置读取失败，请重试";
        throw error;
      }
    },

    async loadBases() {
      try {
        await this.observeWorkspace();
        await this.refreshWorkspace();
      } catch (error) {
        errorHandler.error(error, "加载工作区失败");
      }
    },

    async applyWorkspaceConfig(
      nextConfig: WorkspaceConfig,
      expectedRevision?: string
    ) {
      expectedRevision ??= this.workspace?.revision;
      if (!this.workspace || !expectedRevision)
        throw new Error("请先加载思绪集设置");
      const previousModel = this.config.defaultEmbeddingModel?.trim() ?? "";
      const input = JSON.parse(
        JSON.stringify({
          ...this.workspace,
          revision: expectedRevision,
          config: nextConfig,
        })
      );
      const epoch = ++this.workspaceEpoch;
      const saved = await recallStorage.saveWorkspace(input);
      if (epoch !== this.workspaceEpoch) {
        await this.refreshWorkspace();
        return {
          modelChanged:
            previousModel !== (this.config.defaultEmbeddingModel?.trim() ?? ""),
          generation: this.config.embeddingAssetGeneration,
          acceptedRevision: saved.acceptedRevision ?? saved.revision,
        };
      }
      ++this.workspaceEpoch;
      this.workspace = { ...saved, bases: [] };
      this.config = saved.config;
      this.bases = saved.bases;
      this.workspaceError = "";
      return {
        modelChanged:
          previousModel !== (saved.config.defaultEmbeddingModel?.trim() ?? ""),
        generation: saved.config.embeddingAssetGeneration,
        acceptedRevision: saved.acceptedRevision ?? saved.revision,
      };
    },

    async resetConfig() {
      return this.applyWorkspaceConfig(
        structuredClone(DEFAULT_WORKSPACE_CONFIG)
      );
    },

    /**
     * 同步当前库的元数据和全局索引
     */
    async syncBaseMeta() {
      if (!this.activeBaseId || !this.activeBaseMeta) return;

      const now = Date.now();
      this.activeBaseMeta.updatedAt = now;

      await recallStorage.saveBaseMeta(this.activeBaseId, this.activeBaseMeta);

      const idx = this.bases.findIndex((b) => b.id === this.activeBaseId);
      if (idx !== -1) {
        this.bases[idx].entryCount = this.activeBaseMeta.entries.length;
        this.bases[idx].updatedAt = now;
        this.bases[idx].totalTokens =
          this.activeBaseMeta.vectorization.totalTokens;
      }
    },

    /**
     * 获取或加载条目内容
     */
    async getOrLoadEntry(entryId: string): Promise<RecallEntry | null> {
      if (this.entriesCache.has(entryId)) {
        return this.entriesCache.get(entryId)!;
      }
      if (!this.activeBaseId) return null;

      const entry = await recallStorage.loadEntry(this.activeBaseId, entryId);
      if (entry) {
        this.entriesCache.set(entryId, entry);
      }
      return entry;
    },
    /**
     * 校验并同步当前库的向量状态
     * 解决磁盘文件变动导致 UI 状态滞后的问题
     */
    async validateVectorStatus() {
      const modelId = getPureModelId(this.config.defaultEmbeddingModel);

      // 无论是否有激活库，只要模型变了，都应该尝试更新全局统计
      // updateGlobalStats(true) 会触发后端加载该模型的向量索引
      if (modelId) {
        // 优化：不阻塞当前库的状态校验，因为 updateGlobalStats(true) 涉及全量向量预热，非常耗时
        this.updateGlobalStats(true).catch((e) => {
          logger.warn("异步更新全局统计失败", e);
        });
      }

      if (!this.activeBaseId || !this.activeBaseMeta) return;

      if (!modelId) {
        this.vectorizedIds.clear();
        return;
      }

      try {
        // 直接从后端加载带模型匹配的元数据
        const meta = await invoke<RecallCollectionMeta | null>(
          "recall_load_base_meta",
          {
            recallId: this.activeBaseId,
            modelId: modelId,
          }
        );

        if (meta) {
          this.activeBaseMeta = meta;
          const newVectorizedIds = new Set<string>();
          meta.entries.forEach((e) => {
            if (e.vectorStatus === "ready") {
              newVectorizedIds.add(e.id);
            }
          });
          this.vectorizedIds = newVectorizedIds;
          logger.info(`向量状态校验完成: ${this.vectorizedIds.size} 项已就绪`);
        }
      } catch (e) {
        logger.warn("校验向量状态失败", e);
      } finally {
        this.loading = false;
      }
    },

    /**
     * 批量加载所有思绪集的向量数据到内存
     */
    async loadAllBasesVectors(modelId: string) {
      if (!modelId || this.bases.length === 0) return;

      logger.info(`[STATS] 开始批量加载所有库的向量数据: model=${modelId}`);
      // 并行加载，提高效率
      await Promise.allSettled(
        this.bases.map((base) =>
          invoke("recall_load_model_vectors", { recallId: base.id, modelId })
        )
      );
    },

    /**
     * 统一更新统计信息的入口
     * 全部使用 pureModelId (不带渠道前缀)
     */
    async updateGlobalStats(force = false, targetModelId?: string) {
      // 统一提取 pureId
      const modelId = getPureModelId(
        targetModelId || this.config.defaultEmbeddingModel
      );
      if (!modelId) return;

      // 如果是强制刷新，先触发一次全量向量加载，确保后端内存数据是最新的
      if (force) {
        await this.loadAllBasesVectors(modelId);
      }

      // 1秒缓存逻辑
      if (
        !force &&
        this.globalStats.lastModelId === modelId &&
        Date.now() - this.globalStats.lastUpdated < 1000
      ) {
        return;
      }

      try {
        // 并行调用两个原子化的统计命令，全部传入 pureId
        const [libStats, poolStats] = await Promise.allSettled([
          invoke<any>("recall_get_library_stats", { modelId }),
          invoke<any>("recall_get_tag_pool_stats", { modelId }),
        ]);

        if (libStats.status === "fulfilled") {
          const stats = libStats.value;
          this.globalStats.totalEntries = stats.totalEntries ?? 0;
          this.globalStats.vectorizedEntries = stats.vectorizedEntries ?? 0;
          this.globalStats.totalTokens = stats.totalTokens ?? 0;
          this.globalStats.allDiscoveredTags = stats.allDiscoveredTags ?? [];
          this.globalStats.tagUsageStats = stats.tagUsageStats ?? {};
          this.globalStats.basesStats = stats.basesStats ?? {};
          this.globalStats.totalTags =
            this.globalStats.allDiscoveredTags.length;
        }

        if (poolStats.status === "fulfilled") {
          const stats = poolStats.value;
          this.globalStats.vectorizedTags = stats.vectorizedTags ?? 0;
          this.globalStats.tagPoolSize = stats.tagPoolSize ?? 0;
        }

        this.globalStats.lastUpdated = Date.now();
        this.globalStats.lastModelId = modelId;

        // 如果是强制刷新且有激活库，顺便刷新一下当前库的条目向量状态集合
        // 这样可以确保统计信息和列表状态图标同步
        if (force && this.activeBaseId) {
          const meta = await invoke<RecallCollectionMeta | null>(
            "recall_load_base_meta",
            {
              recallId: this.activeBaseId,
              modelId: modelId,
            }
          );
          if (meta) {
            this.activeBaseMeta = meta;
            const newVectorizedIds = new Set<string>();
            meta.entries.forEach((e) => {
              if (e.vectorStatus === "ready") {
                newVectorizedIds.add(e.id);
              }
            });
            this.vectorizedIds = newVectorizedIds;
          }
        }

        logger.info("全局统计更新完成 (Pure ID Mode)", {
          modelId,
          vectorizedEntries: this.globalStats.vectorizedEntries,
          vectorizedTags: this.globalStats.vectorizedTags,
          activeBaseVectorized: this.vectorizedIds.size,
        });
      } catch (e) {
        logger.error("更新统计失败", e);
      }
    },
    /**
     * 停止正在进行的向量化任务
     */
    stopIndexing() {
      if (this.indexingProgress.isIndexing) {
        this.indexingProgress.shouldStop = true;
        customMessage.info("正在请求停止向量化任务...");
      }
    },

    /**
     * 清理当前库的冗余向量文件
     */
    async clearLegacyVectors() {
      if (!this.activeBaseId) return;

      const modelId = getPureModelId(this.config.defaultEmbeddingModel);
      if (!modelId) return;

      this.loading = true;
      try {
        const count = await invoke<number>("recall_clear_legacy_vectors", {
          recallId: this.activeBaseId,
          currentModel: modelId,
        });
        logger.info(`清理完成，删除了 ${count} 个冗余向量文件`);
        // 强制刷新统计
        await this.updateGlobalStats(true);
        return count;
      } catch (e) {
        errorHandler.error(e, "清理向量缓存失败");
      } finally {
        this.loading = false;
      }
    },

    /**
     * 全局清理非当前模型的所有向量文件
     */
    async clearAllOtherVectors() {
      const modelId = getPureModelId(this.config.defaultEmbeddingModel);
      if (!modelId) return;

      this.loading = true;
      try {
        const count = await invoke<number>("recall_clear_all_other_vectors", {
          keepModelId: modelId,
        });
        customMessage.success(`全局清理完成，共删除了 ${count} 个冗余向量文件`);
        // 强制刷新统计
        await this.updateGlobalStats(true);
        return count;
      } catch (e) {
        errorHandler.error(e, "全局清理向量失败");
      } finally {
        this.loading = false;
      }
    },
  },
});
