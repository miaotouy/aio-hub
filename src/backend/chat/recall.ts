// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import os from "node:os";
import { version } from "../../../package.json";
import type { ChannelModelServices } from "../../llm-apis/execution/modelServices";
import type { ContextRecallPort } from "../../background-runtime/host/context-recall";
import type { RecallRetrievalRequest } from "../../shared/recall/types/retrieval";
import type { WorkspaceConfig } from "../../shared/recall/types/recall-collection";
import { DEFAULT_WORKSPACE_CONFIG } from "../../shared/recall/defaults";
import {
  createRecallPipeline,
  type RetrievalPipelineSearchParams,
} from "../recall/pipeline-runtime";
import { createRecallApi } from "../recall/api-runtime";
import { createPlaceholderRetrieval } from "../recall/placeholder-runtime";
import { resolveEmbeddingAssetGeneration } from "../../shared/recall/embedding-asset-generation";
import { getPureModelId } from "../../utils/modelIdUtils";
import { AsyncOperationOwner } from "../../utils/asyncOperationOwner";
import { ContextDependencyError } from "../../shared/chat/context-errors";
import { createModuleLogger } from "../logging";
import {
  ChatContextConfiguration,
  mergeContextDefaults,
} from "./context-configuration";
const logger = createModuleLogger("backend/chat/recall");
/** Per-assembly saved config and model scope; native state stays shared with editors. */
export function createBackendRecallScope(options: {
  configuration: Pick<ChatContextConfiguration, "read">;
  invoke?: ContextRecallPort;
  models(): Pick<ChannelModelServices, "createScope"> | undefined;
  signal: AbortSignal;
}) {
  const owner = new AsyncOperationOwner(options.signal);
  const signal = owner.signal;
  let modelScope: ReturnType<ChannelModelServices["createScope"]> | undefined;
  const required = async <T>(operation: () => T | Promise<T>): Promise<T> => {
    try {
      return await owner.observe(operation);
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof ContextDependencyError) throw error;
      throw new ContextDependencyError(
        "思绪检索失败，请检查绑定思绪集和 Embedding 模型后重试",
        { cause: error }
      );
    }
  };
  const invoke: ContextRecallPort = (command, args) =>
    required(() => {
      if (!options.invoke)
        throw new ContextDependencyError("召回服务尚未连接，请重启应用后重试");
      return options.invoke(command, args, signal);
    });
  let preparation: ReturnType<typeof prepare> | undefined;
  async function prepare() {
    const saved = await required(() =>
      options.configuration.read("knowledge/workspace.json", signal)
    );
    const config = mergeContextDefaults(
      DEFAULT_WORKSPACE_CONFIG,
      saved?.config,
      "思绪集设置"
    ) as WorkspaceConfig;
    const generation = resolveEmbeddingAssetGeneration(config);
    const snapshot = {
      config,
      globalStats: { allDiscoveredTags: [] as string[] },
    };
    let stats: Promise<void> | undefined;
    const pipeline = createRecallPipeline({
      logger,
      invoke,
      getEmbeddingConfiguration: () => ({
        modelIdentity: config.defaultEmbeddingModel || "",
        assetGeneration: generation,
      }),
      getVector: (query, profileId, modelId) =>
        required(async () => {
          // A namespaced cache key prevents profiles with the same model name sharing vectors.
          const identity = JSON.stringify([
            config.defaultEmbeddingModel,
            generation,
          ]);
          let vector: number[] | null = null;
          try {
            const cached = await invoke<unknown>("recall_get_embedding_cache", {
              modelId: identity,
              text: query,
            });
            if (validVector(cached)) vector = cached;
          } catch (error) {
            signal.throwIfAborted();
            logger.warn("读取查询向量缓存失败，将重新生成", { error });
          }
          if (!vector) {
            if (!modelScope) {
              const models = options.models();
              if (!models)
                throw new ContextDependencyError(
                  "Embedding 服务尚未连接，请重启应用后重试"
                );
              modelScope = models.createScope({
                signal,
                headers: {
                  appName: "AIO Hub",
                  appVersion: version,
                  userAgent: `AIOHub/${version}`,
                  secChUa: '"AIO Hub"',
                  secChUaPlatform: os.platform(),
                  acceptLanguage:
                    Intl.DateTimeFormat().resolvedOptions().locale,
                },
              });
            }
            const scope = await modelScope;
            const response = await scope.sendEmbedding(
              profileId,
              {
                modelId,
                input: query,
                signal,
                timeout: config.embeddingRequestSettings.timeout,
              },
              { toolId: "recall", purpose: "embedding" }
            );
            vector = response.data?.[0]?.embedding ?? null;
            if (!validVector(vector))
              throw new ContextDependencyError(
                "Embedding 返回的查询向量无效，请检查模型配置"
              );
            try {
              await invoke("recall_set_embedding_cache", {
                modelId: identity,
                text: query,
                vector,
                maxItems: config.cache?.embeddingCacheMaxItems || 500,
              });
            } catch (error) {
              signal.throwIfAborted();
              logger.warn("保存查询向量缓存失败", { error });
            }
          }
          if (!validVector(vector))
            throw new ContextDependencyError(
              "Embedding 查询缓存无效，请重新生成思绪集向量"
            );
          return vector;
        }),
    });
    const api = createRecallApi({
      invoke,
      logger,
      pipeline,
      getSnapshot: () => snapshot,
      errorHandler: { wrapAsync: (operation) => required(operation) },
    });
    const retrieval = createPlaceholderRetrieval({
      logger,
      getEntries: api.getEntries,
      loadBaseMeta: (id, modelId) =>
        required(async () => {
          const meta = await api.loadBaseMeta(id, modelId);
          if (!meta)
            throw new ContextDependencyError(
              "绑定的思绪集已删除，请重新选择思绪集"
            );
          return meta;
        }),
      searchWithCache: (params) =>
        required(async () => {
          stats ??= invoke<{ allDiscoveredTags: string[] }>(
            "recall_get_library_stats",
            { modelId: getPureModelId(config.defaultEmbeddingModel) }
          ).then((value) => {
            snapshot.globalStats = value;
          });
          await stats;
          return api.searchWithCache(params);
        }),
    });
    return { ...retrieval, search: pipeline.executeRetrievalPipeline };
  }
  return {
    async search(params: RetrievalPipelineSearchParams) {
      return owner.observe(async () => {
        preparation ??= prepare();
        return (await preparation).search(params);
      });
    },
    async resolvePlaceholderRetrieval(request: RecallRetrievalRequest) {
      return required(async () => {
        preparation ??= prepare();
        const api = await preparation;
        return api.resolvePlaceholderRetrieval(request);
      });
    },
    async dispose() {
      await owner.dispose();
      await preparation?.catch(() => {});
      await modelScope?.then(
        (scope) => scope.dispose(),
        () => {}
      );
    },
  };
}
function validVector(value: unknown): value is number[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((n) => typeof n === "number" && Number.isFinite(n))
  );
}
