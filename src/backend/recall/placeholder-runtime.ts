// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { RecallResult } from "../../shared/recall/types/search";
import type {
  RecallEntryLookup,
  SearchWithCacheParams,
  SearchWithCacheResult,
} from "./api-runtime";
import type {
  RecallRetrievalRequest,
  RecallRetrievalResponse,
} from "../../shared/recall/types/retrieval";
import type { RecallCollectionMeta } from "../../shared/recall/types/recall-collection";
import {
  shouldActivate,
  resolveRetrievalParams,
  applyCharLimit,
  formatResults,
} from "../../shared/recall/retrieval-policy";
import { normalizeStaticRecallEntries } from "../../shared/recall/static-entries";
import { ContextDependencyError } from "../../shared/chat/context-errors";
import type { ContextLogger } from "../../shared/chat/pipeline/ports";
export function createPlaceholderRetrieval(ports: {
  logger: ContextLogger;
  searchWithCache(
    params: SearchWithCacheParams
  ): Promise<SearchWithCacheResult>;
  getEntries(ids: string[]): Promise<RecallEntryLookup[]>;
  loadBaseMeta(
    id: string,
    modelId?: string
  ): Promise<RecallCollectionMeta | null>;
}) {
  const { logger, searchWithCache, getEntries, loadBaseMeta } = ports;
  async function resolvePlaceholderRetrieval(
    req: RecallRetrievalRequest
  ): Promise<RecallRetrievalResponse> {
    if (req.mode === "static") {
      req = {
        ...req,
        modeParams: normalizeStaticRecallEntries(req.modeParams),
      };
    }
    // 1. 检查激活模式
    if (!shouldActivate(req)) {
      return {
        activated: false,
        content: "",
        resultCount: 0,
      };
    }

    let results: RecallResult[] = [];

    try {
      // 2. 处理检索逻辑
      if (req.mode === "static") {
        results = await handleStaticMode(req);
      } else {
        // 向量检索流程
        const params = resolveRetrievalParams(req);

        // 如果没有可检索的库，直接返回
        if (params.recallIds.length === 0) {
          return {
            activated: true,
            content: req.settings.emptyText || "（未检索到相关知识）",
            resultCount: 0,
          };
        }

        const { results: searchResults } = await searchWithCache({
          primaryQuery: req.userText,
          secondaryQuery: req.aiText,
          recallIds: params.recallIds,
          limit: params.limit,
          minScore: params.minScore,
          profile: params.profile,
          presetId: params.presetId,
          enableCache: req.settings.enableCache,
        });

        results = searchResults;

        // 3. 后置过滤 (如果占位符指定了 recallName)
        if (req.recallId) {
          results = results.filter((r) => r.recallId === req.recallId);
        } else if (req.recallName) {
          results = results.filter((r) => r.recallName === req.recallName);
        }

        // 4. 字数限制
        results = applyCharLimit(results, req.settings.maxRecallChars || 0);
      }

      // 5. 格式化
      const formatted = formatResults(results, req.settings);

      return {
        activated: true,
        content: formatted,
        resultCount: results.length,
      };
    } catch (error) {
      if (error instanceof ContextDependencyError) throw error;
      logger.error("执行思绪集占位符检索失败", error);
      return {
        activated: true,
        content: req.settings.emptyText || "（检索出错）",
        resultCount: 0,
      };
    }
  }

  async function handleStaticMode(
    req: RecallRetrievalRequest
  ): Promise<RecallResult[]> {
    const entryIds = req.modeParams || [];

    const isAll = entryIds.length === 1 && entryIds[0].toLowerCase() === "all";

    if (isAll) {
      return await handleStaticAll(req);
    }

    try {
      const allowedRecallIds = new Set(
        resolveStaticTargets(req).map((binding) => binding.recallId)
      );
      if (allowedRecallIds.size === 0) return [];

      const entries = await getEntries(entryIds);
      return entries
        .filter(
          (entry) => entry.enabled && allowedRecallIds.has(entry.recallId)
        )
        .map(mapStaticEntry);
    } catch (err) {
      if (err instanceof ContextDependencyError) throw err;
      logger.warn("静态加载思绪集条目失败", { entryIds, err });
      return [];
    }
  }

  function resolveStaticTargets(req: RecallRetrievalRequest) {
    if (req.recallId) {
      return req.enabledBindings.filter(
        (binding) => binding.recallId === req.recallId
      );
    }
    if (req.recallName) {
      return req.enabledBindings.filter(
        (binding) => binding.recallName === req.recallName
      );
    }
    return req.enabledBindings;
  }

  function mapStaticEntry(entry: RecallEntryLookup): RecallResult {
    return {
      score: 1,
      recallName: entry.recallName,
      recallId: entry.recallId,
      matchType: "key",
      highlight: null,
      entry,
    };
  }

  async function handleStaticAll(
    req: RecallRetrievalRequest
  ): Promise<RecallResult[]> {
    const results: RecallResult[] = [];
    const targets = resolveStaticTargets(req);

    for (const target of targets) {
      try {
        const meta = await loadBaseMeta(target.recallId);
        if (!meta?.entries) continue;

        const enabledIds = meta.entries
          .filter((entry) => entry.enabled)
          .map((entry) => entry.id);

        if (enabledIds.length === 0) continue;

        const entries = await getEntries(enabledIds);
        for (const entry of entries) {
          if (entry.enabled && entry.recallId === target.recallId) {
            results.push(mapStaticEntry(entry));
          }
        }
      } catch (err) {
        if (err instanceof ContextDependencyError) throw err;
        logger.warn("static::all 加载思绪集条目失败", {
          recallId: target.recallId,
          err,
        });
      }
    }

    return results;
  }
  return { resolvePlaceholderRetrieval };
}
