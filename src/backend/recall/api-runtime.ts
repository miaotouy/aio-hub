// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { preprocessQuery } from "../../shared/recall/query-preprocessor";
import { profileDefaults } from "../../shared/recall/retrieval-policy";
import { resolveEmbeddingAssetGeneration } from "../../shared/recall/embedding-asset-generation";
import { createPlaceholderRetrieval } from "./placeholder-runtime";
import type {
  RecallProfile,
  RecallResult,
} from "../../tools/recall/types/search";
import type { RecallEntry } from "../../tools/recall/types/recall-entry";
import type {
  RecallCollectionMeta,
  WorkspaceConfig,
} from "../../tools/recall/types/recall-collection";
import type {
  RecallRetrievalRequest,
  RecallRetrievalResponse,
} from "../../tools/recall/types/retrieval";
import type { RecallPresetId, createRecallPipeline } from "./pipeline-runtime";
import type { ContextLogger } from "../../tools/llm-chat/core/pipeline/ports";
export interface SearchParams {
  /** 查询文本 */
  query: string;
  /** 限定的思绪集 ID 列表，留空表示全库 */
  recallIds?: string[];
  /** 标签过滤 */
  tags?: string[];
  /** 召回上限 */
  limit?: number;
  /** 最低分数阈值 */
  minScore?: number;
  /** Legacy 产品召回 profile；新调用方应直接使用 presetId。 */
  profile?: RecallProfile;
  /** 产品检索预设。 */
  presetId?: RecallPresetId;
}
export interface SearchWithCacheParams {
  /** 主查询文本（如 user 文本，权重高） */
  primaryQuery: string;
  /** 次查询文本（如 AI 历史文本，权重低）；为空时退化为单查询 */
  secondaryQuery?: string;
  /** 融合权重 [primary, secondary]，默认 [0.7, 0.3] */
  fusionWeights?: [number, number];
  /** 限定的思绪集 ID 列表 */
  recallIds: string[];
  /** 标签过滤 */
  tags?: string[];
  /** 召回上限 */
  limit?: number;
  /** 最低分数阈值 */
  minScore?: number;
  /** Legacy 产品召回 profile；新调用方应直接使用 presetId。 */
  profile?: RecallProfile;
  /** 产品检索预设。 */
  presetId?: RecallPresetId;
  /** 是否启用缓存（默认 false） */
  enableCache?: boolean;
}
export interface SearchWithCacheResult {
  results: RecallResult[];
  /** 迁移期兼容字段；检索管线不向调用方返回查询向量。 */
  vector: number[] | null;
}
export interface RecallEntryLookup extends RecallEntry {
  recallId: string;
  recallName: string;
}
interface CachedRetrievalEntry {
  results: RecallResult[];
  vector: number[] | null;
}
interface RetrievalCacheKeyInput {
  query: string;
  recallIds: string[];
  tags: string[];
  fusionWeights: [number, number];
  limit: number;
  minScore: number;
  presetId: RecallPresetId;
  configHash: string;
  embeddingIdentity: string;
  assetGeneration: string;
  algorithmVersion: string;
}
export function createRecallApi(ports: {
  invoke<T>(command: string, args?: Record<string, unknown>): Promise<T>;
  logger: ContextLogger;
  errorHandler: {
    wrapAsync<T>(
      fn: () => Promise<T>,
      options?: { userMessage?: string; showToUser?: boolean; context?: object }
    ): Promise<T | null>;
  };
  pipeline: ReturnType<typeof createRecallPipeline>;
  getSnapshot(): {
    config: WorkspaceConfig;
    globalStats?: { allDiscoveredTags: string[] };
  };
}) {
  const { invoke, logger, errorHandler, getSnapshot } = ports;
  const { compileRetrievalPipeline, executeRetrievalPipeline } = ports.pipeline;

  function resolvePresetId(presetId?: RecallPresetId): RecallPresetId {
    return presetId ?? "comprehensive";
  }

  function getRetrievalCacheMaxItems(): number {
    const store = getSnapshot();
    const max = store.config?.cache?.retrievalCacheMaxItems;
    return typeof max === "number" && max > 0 ? max : 200;
  }

  function normalizeFusionWeights(
    weights: [number, number] | undefined
  ): [number, number] {
    const selected = weights ?? [0.7, 0.3];
    const total = selected[0] + selected[1];
    if (
      !selected.every((weight) => Number.isFinite(weight) && weight >= 0) ||
      total <= 0
    ) {
      return [0.7, 0.3];
    }
    return [selected[0] / total, selected[1] / total];
  }

  async function search(params: SearchParams): Promise<RecallResult[]> {
    return (
      (await errorHandler.wrapAsync(
        async () => {
          const presetId = resolvePresetId(params.presetId);

          logger.debug("执行思绪集检索", {
            query: params.query,
            recallIds: params.recallIds,
            tags: params.tags,
            presetId,
          });

          const { results } = await executeRetrievalPipeline({
            query: params.query,
            recallIds: params.recallIds || [],
            tags: params.tags,
            limit: params.limit,
            minScore: params.minScore,
            presetId,
          });

          logger.debug("思绪集检索完成", { count: results.length });
          return results;
        },
        {
          showToUser: false,
          userMessage: "检索思绪集失败",
          context: params,
        }
      )) || []
    );
  }

  async function searchWithCache(
    params: SearchWithCacheParams
  ): Promise<SearchWithCacheResult> {
    const rawPrimary = params.primaryQuery || "";
    const secondary = params.secondaryQuery || "";
    const weights = normalizeFusionWeights(params.fusionWeights);
    const explicitTags = params.tags || [];
    const profile = params.profile;
    const defaults = profileDefaults(profile);
    const limit = params.limit ?? defaults.limit;
    const minScore = params.minScore ?? defaults.minScore;
    const presetId = resolvePresetId(params.presetId);
    const enableCache = params.enableCache ?? false;

    // 主查询执行预处理（清洗 + Tag 池匹配）；次查询不参与 Tag 匹配，避免 AI 回复中的噪音词误触发
    const store = getSnapshot();
    const { cleanedQuery, matchedTags } = preprocessQuery(rawPrimary, {
      tagPool: store.globalStats?.allDiscoveredTags || [],
      logger,
    });
    const primary = cleanedQuery;
    const mergedTags = Array.from(new Set([...explicitTags, ...matchedTags]));
    const compiled = await compileRetrievalPipeline(presetId, limit);
    const needsEmbedding = compiled.result.externalRequirements.some(
      (requirement) => requirement.kind === "query-embedding"
    );
    const embeddingIdentity = needsEmbedding
      ? store.config?.defaultEmbeddingModel || ""
      : "";
    const assetGeneration = needsEmbedding
      ? resolveEmbeddingAssetGeneration(store.config)
      : "";

    const cacheInput: RetrievalCacheKeyInput = {
      query: `${primary}|||${secondary}`,
      recallIds: params.recallIds,
      tags: mergedTags,
      fusionWeights: weights,
      limit,
      minScore,
      presetId,
      configHash: compiled.result.configHash,
      embeddingIdentity,
      assetGeneration,
      algorithmVersion: compiled.result.algorithmVersion,
    };

    // 1. 查缓存
    if (enableCache) {
      try {
        const cached = await invoke<CachedRetrievalEntry | null>(
          "recall_retrieval_cache_get",
          { input: cacheInput }
        );
        if (cached) {
          logger.debug("命中后端 RAG 检索缓存", {
            query: cacheInput.query.slice(0, 80),
            recallIds: params.recallIds,
            presetId,
            configHash: compiled.result.configHash,
          });
          return { results: cached.results, vector: cached.vector };
        }
      } catch (err) {
        logger.warn("读取后端检索缓存失败", { err });
      }
    }

    // 2. 执行已编译的检索管线，向量预处理由 Runner 根据外部需求完成。
    const { results } = await executeRetrievalPipeline(
      {
        query: primary,
        secondaryQuery: secondary,
        fusionWeights: weights,
        recallIds: params.recallIds,
        tags: mergedTags.length > 0 ? mergedTags : undefined,
        limit,
        minScore,
        presetId,
      },
      compiled
    );
    const vector = null;

    // 3. 写回缓存
    if (enableCache) {
      try {
        await invoke("recall_retrieval_cache_set", {
          input: cacheInput,
          entry: { results, vector },
          maxItems: getRetrievalCacheMaxItems(),
        });
      } catch (err) {
        logger.warn("写入后端检索缓存失败", { err });
      }
    }

    return { results, vector };
  }

  async function getEntries(ids: string[]): Promise<RecallEntryLookup[]> {
    if (!ids || ids.length === 0) return [];
    return (
      (await errorHandler.wrapAsync(
        async () => {
          return await invoke<RecallEntryLookup[]>("recall_get_entries", {
            ids,
          });
        },
        {
          userMessage: "获取思绪集条目失败",
          context: { count: ids.length },
        }
      )) || []
    );
  }

  async function loadBaseMeta(
    recallId: string,
    modelId?: string
  ): Promise<RecallCollectionMeta | null> {
    return await errorHandler.wrapAsync(
      async () => {
        const payload: Record<string, unknown> = { recallId };
        if (modelId) payload.modelId = modelId;
        return await invoke<RecallCollectionMeta | null>(
          "recall_load_base_meta",
          payload
        );
      },
      {
        userMessage: "加载思绪集元数据失败",
        context: { recallId, modelId },
      }
    );
  }

  async function clearRetrievalCache(): Promise<void> {
    try {
      await invoke("recall_retrieval_cache_clear");
      logger.debug("已清空后端思绪集检索缓存");
    } catch (err) {
      logger.warn("清空后端检索缓存失败", { err });
    }
  }

  async function resolvePlaceholderRetrieval(
    req: RecallRetrievalRequest
  ): Promise<RecallRetrievalResponse> {
    return await placeholder.resolvePlaceholderRetrieval(req);
  }
  const placeholder = createPlaceholderRetrieval({
    logger,
    searchWithCache,
    getEntries,
    loadBaseMeta,
  });
  return {
    search,
    searchWithCache,
    getEntries,
    loadBaseMeta,
    clearRetrievalCache,
    resolvePlaceholderRetrieval,
  };
}
