// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { DEFAULT_WORKSPACE_CONFIG } from "../../shared/recall/defaults";
import { withCurrentEmbeddingAssetGeneration } from "../../shared/recall/embedding-asset-generation";
import type { WorkspaceConfig } from "../../shared/recall/types/recall-collection";
import { mergeContextDefaults } from "../../shared/chat/settings";
import { isEntityId } from "../../shared/runtime/entity-id";
import type {
  RecallWorkspaceSave,
  RecallWorkspaceSnapshot,
} from "../../shared/runtime/recall-workspace";
import { assertJson } from "../tools/types";
import {
  JsonDocumentFile,
  JsonDocumentError,
  dataObject as object,
  dataRevision as revision,
  documentHash as hash,
} from "../storage/json-document";
function fail(code: string, message: string): never {
  throw new JsonDocumentError(code, message);
}
function normalize(value: unknown): WorkspaceConfig {
  if (value !== undefined && !object(value))
    fail("RECALL_WORKSPACE_INVALID", "思绪集设置需要 JSON 对象，请检查原文件");
  let config: WorkspaceConfig;
  try {
    config = mergeContextDefaults(
      DEFAULT_WORKSPACE_CONFIG,
      value,
      "思绪集设置"
    ) as WorkspaceConfig;
  } catch {
    fail("RECALL_WORKSPACE_INVALID", "思绪集设置字段格式无效，请检查原文件");
  }
  for (const count of [
    config.cache.embeddingCacheMaxItems,
    config.cache.retrievalCacheMaxItems,
  ])
    if (
      typeof count !== "number" ||
      !Number.isSafeInteger(count) ||
      count < 1 ||
      count > 100000
    )
      fail(
        "RECALL_WORKSPACE_INVALID",
        "缓存容量需为 1 至 100000 的整数，请检查设置"
      );
  for (const request of [
    config.embeddingRequestSettings,
    config.tagGeneration.requestSettings,
  ])
    if (!["fixed", "exponential"].includes(request.retryMode))
      fail("RECALL_WORKSPACE_INVALID", "请求重试模式无效，请重新选择");
  const clean = config as unknown as Record<string, unknown>;
  delete clean.defaultEngineId;
  for (const key of [
    "algorithm",
    "metric",
    "texture",
    "refractionIndex",
    "k1",
    "b",
    "limit",
    "minScore",
  ])
    delete (config.vectorIndex as unknown as Record<string, unknown>)[key];
  return config;
}
/** Native Recall owns collections and vectors; this owner holds workspace preferences only. */
export class RecallWorkspaceRepository {
  private file: JsonDocumentFile;
  private legacy: JsonDocumentFile;
  constructor(
    root: string,
    private changed?: () => void
  ) {
    this.file = new JsonDocumentFile({
      root,
      file: "knowledge/workspace.json",
      code: "RECALL_WORKSPACE",
      label: "思绪集设置",
      limit: 32 * 1024 ** 2,
    });
    this.legacy = new JsonDocumentFile({
      root,
      file: "llm-chat/chat-settings.json",
      code: "RECALL_WORKSPACE",
      label: "旧聊天设置",
      limit: 32 * 1024 ** 2,
    });
  }
  private async snapshot(
    value: Record<string, unknown>
  ): Promise<RecallWorkspaceSnapshot> {
    const config = normalize(value.config);
    const original =
      object(value.config) && object(value.config.cache)
        ? value.config.cache
        : {};
    if (
      ["embeddingCacheMaxItems", "retrievalCacheMaxItems"].some(
        (key) => original[key] === undefined
      )
    ) {
      const legacy = (await this.legacy.read()).value;
      const cache = object(legacy.knowledgeBase) ? legacy.knowledgeBase : {};
      for (const key of [
        "embeddingCacheMaxItems",
        "retrievalCacheMaxItems",
      ] as const) {
        if (original[key] !== undefined || cache[key] === undefined) continue;
        const count = cache[key];
        if (
          typeof count !== "number" ||
          !Number.isSafeInteger(count) ||
          count < 1 ||
          count > 100000
        )
          fail(
            "RECALL_WORKSPACE_INVALID",
            "旧聊天缓存容量无效，请检查聊天设置原文件"
          );
        config.cache[key] = count;
      }
    }
    return {
      config,
      revision: hash(config),
      ...(typeof value.lastActiveBaseId === "string"
        ? { legacy: { lastActiveBaseId: value.lastActiveBaseId } }
        : {}),
    };
  }
  async read(signal?: AbortSignal): Promise<RecallWorkspaceSnapshot> {
    signal?.throwIfAborted();
    const snapshot = await this.file.transact(async (value) => ({
      result: await this.snapshot(value),
    }));
    signal?.throwIfAborted();
    return snapshot;
  }
  async save(input: unknown) {
    this.file.assertOpen();
    assertJson(input);
    if (
      !object(input) ||
      Object.keys(input).some(
        (key) => !["operationId", "expectedRevision", "config"].includes(key)
      ) ||
      !isEntityId(input.operationId) ||
      !revision(input.expectedRevision) ||
      !object(input.config)
    )
      fail("RECALL_WORKSPACE_INVALID", "请完整加载思绪集设置后保存");
    const command = structuredClone(input) as unknown as RecallWorkspaceSave;
    const config = normalize(command.config);
    return this.file.transact(
      async (value) => {
        const current = await this.snapshot(value);
        if (current.revision !== command.expectedRevision)
          fail(
            "RECALL_WORKSPACE_CONFLICT",
            "思绪集设置已有更新，请保留编辑并重新加载"
          );
        const nextConfig = normalize(
          mergeContextDefaults(current.config, config, "思绪集设置")
        );
        if (current.config.embeddingAssetGeneration)
          nextConfig.embeddingAssetGeneration =
            current.config.embeddingAssetGeneration;
        else delete nextConfig.embeddingAssetGeneration;
        const modelChanged =
          (nextConfig.defaultEmbeddingModel?.trim() ?? "") !==
          (current.config.defaultEmbeddingModel?.trim() ?? "");
        const normalized = withCurrentEmbeddingAssetGeneration(
          nextConfig,
          modelChanged
        ).config;
        return {
          result: { revision: hash(normalized) },
          next: {
            ...value,
            version: value.version ?? "2.0.0",
            config: normalized,
          },
        };
      },
      {
        operation: {
          id: command.operationId,
          fingerprint: hash([command.expectedRevision, config]),
        },
        committed: this.changed,
      }
    );
  }
  async shutdown() {
    await this.file.shutdown();
    await this.legacy.shutdown();
  }
}
