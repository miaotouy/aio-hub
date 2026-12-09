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

import { callEmbeddingApi } from "@/llm-apis/embedding";
import type { LlmProfile } from "@/types/llm-profiles";
import { createModuleLogger } from "@/utils/logger";
import { invoke } from "@/platform/native/core";

const logger = createModuleLogger("recall/vector-cache");

/**
 * Embedding 缓存默认容量（仅在 store 尚未初始化时作为兜底使用）
 */
const FALLBACK_EMBEDDING_CACHE_MAX = 500;

/**
 * Lazy 读取后端 Embedding 缓存的最大容量
 *
 * vectorCacheManager 是模块级单例，初始化时机早于 pinia store。
 * 因此每次写入缓存时才动态尝试读取 store 的配置，无法读到时使用兜底值。
 */
async function resolveEmbeddingCacheMaxItems(): Promise<number> {
  try {
    // 动态 import 避免模块级循环依赖
    const { useRecallCollectionStore } =
      await import("../stores/recallCollectionStore");
    const store = useRecallCollectionStore();
    const max = store.config?.cache?.embeddingCacheMaxItems;
    if (typeof max === "number" && max > 0) return max;
  } catch {
    // store 未初始化或异常，走兜底
  }
  return FALLBACK_EMBEDDING_CACHE_MAX;
}

/**
 * SHA-256 哈希辅助函数
 */
async function sha256(message: string): Promise<string> {
  const msgBuffer = new TextEncoder().encode(message);
  const hashBuffer = await crypto.subtle.digest("SHA-256", msgBuffer);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * 向量 KV 缓存管理器
 * 用于在思绪集全局复用相同模型对相同查询生成的向量
 */
export class VectorCacheManager {
  /**
   * 内存缓存
   * Key: 哈希后的 `${modelId}:${query}`
   */
  private cache = new Map<string, number[]>();
  private bytes = 0;
  private remember(key: string, vector: number[], maxItems: number) {
    const previous = this.cache.get(key);
    if (previous) this.bytes -= previous.length * 8;
    this.cache.delete(key);
    this.cache.set(key, vector);
    this.bytes += vector.length * 8;
    while (this.cache.size > maxItems || this.bytes > 32 * 1024 * 1024) {
      const oldest = this.cache.keys().next().value!;
      this.bytes -= this.cache.get(oldest)!.length * 8;
      this.cache.delete(oldest);
    }
  }

  /**
   * 获取查询向量（带缓存管理）
   */
  async getVector(
    query: string,
    profile: LlmProfile,
    modelId: string
  ): Promise<number[]> {
    const maxItems = await resolveEmbeddingCacheMaxItems();
    // The backend accepts an opaque cache namespace, independent of the provider request model.
    const cacheModelId = await sha256(
      JSON.stringify([profile.id, profile.type, profile.baseUrl, modelId])
    );
    const cacheKey = await sha256(JSON.stringify([cacheModelId, query]));

    if (this.cache.has(cacheKey)) {
      logger.debug("命中向量内存缓存", {
        modelId,
        query: query.substring(0, 20) + "...",
        hash: cacheKey,
      });
      const vector = this.cache.get(cacheKey)!;
      this.remember(cacheKey, vector, maxItems);
      return vector;
    }

    // 2. 尝试二级缓存 (Rust 后端，跨窗口共享)
    try {
      const remoteVector = await invoke<number[] | null>(
        "recall_get_embedding_cache",
        {
          modelId: cacheModelId,
          text: query,
        }
      );

      if (remoteVector) {
        logger.debug("命中向量后端缓存", {
          modelId,
          query: query.substring(0, 20) + "...",
        });
        this.remember(cacheKey, remoteVector, maxItems);
        return remoteVector;
      }
    } catch (error) {
      logger.warn("从 Rust 后端获取 Embedding 缓存失败", error);
    }

    logger.info("生成查询向量", {
      modelId,
      query: query.substring(0, 20) + "...",
    });
    const startTime = Date.now();
    const response = await callEmbeddingApi(
      profile,
      {
        modelId: modelId,
        input: query,
      },
      { toolId: "recall", purpose: "embedding" }
    );
    const duration = Date.now() - startTime;

    const vector = response.data?.[0]?.embedding;
    if (vector) {
      logger.info("查询向量生成成功", {
        modelId,
        dimension: vector.length,
        duration: `${duration}ms`,
      });
    }
    if (!vector) {
      throw new Error("获取向量为空");
    }

    this.remember(cacheKey, vector, maxItems);

    // 同步到后端缓存
    try {
      await invoke("recall_set_embedding_cache", {
        modelId: cacheModelId,
        text: query,
        vector,
        maxItems,
      });
    } catch (error) {
      logger.warn("保存 Embedding 缓存到后端失败", error);
    }

    return vector;
  }

  /**
   * 清除缓存
   */
  clear() {
    this.cache.clear();
    this.bytes = 0;
    logger.info("向量缓存已清空");
  }

  /**
   * 获取缓存大小
   */
  get size() {
    return this.cache.size;
  }
}

// 导出单例，实现在思绪集全局可用
export const vectorCacheManager = new VectorCacheManager();
