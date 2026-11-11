// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { WorkspaceConfig } from "../../tools/recall/types/recall-collection";
export const DEFAULT_WORKSPACE_CONFIG: WorkspaceConfig = {
  activeBaseId: null,
  defaultEmbeddingModel: "",
  cache: {
    embeddingCacheMaxItems: 500,
    retrievalCacheMaxItems: 200,
  },
  importSettings: {
    autoVectorize: false,
    autoExtractTags: true,
    autoExtractTitle: false,
    deduplicate: true,
  },
  vectorIndex: {
    autoIndex: true,
    dimension: 1536,
  },
  tagGeneration: {
    enabled: true,
    modelId: "",
    prompt: `## 任务
从给定内容中提取 3-5 个核心标签。

## 要求
1. 标签必须简洁、准确、具有概括性。
2. 优先使用已有的专业术语。
3. 直接返回 JSON 数组格式，每个元素包含 name (标签名) 和 weight (权重 0.0-1.0)。
4. 禁止包含任何 Markdown 代码块包裹，禁止有任何解释性文字。

## 示例输出
[{"name": "Rust", "weight": 1.0}, {"name": "所有权", "weight": 0.9}]

## 内容
{content}`,
    temperature: 0.3,
    maxTokens: 100,
    requestSettings: {
      timeout: 60000,
      maxRetries: 2,
      retryInterval: 3000,
      retryMode: "fixed",
      maxConcurrent: 1, // 标签生成通常不需要高并发
      batchSize: 1,
    },
  },
  embeddingRequestSettings: {
    timeout: 60000,
    maxRetries: 2,
    retryInterval: 3000,
    retryMode: "fixed",
    maxConcurrent: 5,
    batchSize: 16,
    maxContentLength: 12000,
  },
  playground: {
    selectedRecallIds: [],
    globalQuery: "",
    slots: [],
  },
};
