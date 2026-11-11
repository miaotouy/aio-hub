import { getModelIdentity } from "@aiohub/llm-core";
import { parseModelCombo } from "../../../utils/modelIdUtils";
import type { LlmProfile } from "../../../types/llm-profiles";
import type { EmbeddingRequestOptions } from "../../../llm-apis/embedding-types";
import type {
  KnowledgeLibrary,
  KnowledgeResult,
  KnowledgeSearchRequest,
  KnowledgeSearchExecution,
} from "../../../shared/knowledge/types";
export interface KnowledgeSearchPorts {
  listKnowledgeLibraries(): Promise<KnowledgeLibrary[]>;
  search(request: KnowledgeSearchRequest): Promise<KnowledgeResult[]>;
  getProfiles(): Promise<LlmProfile[]>;
  embed(
    profile: LlmProfile,
    request: EmbeddingRequestOptions
  ): Promise<{ data: Array<{ embedding: number[] }> }>;
  logger: Pick<Console, "warn">;
  signal?: AbortSignal;
}
export function createKnowledgeSearch({
  listKnowledgeLibraries,
  search,
  getProfiles,
  embed,
  logger,
  signal,
}: KnowledgeSearchPorts) {
  async function searchKnowledgeDetailed(
    request: KnowledgeSearchRequest
  ): Promise<KnowledgeSearchExecution> {
    if (
      request.queryVector &&
      request.strategy !== "keyword" &&
      !request.spaceId?.trim()
    ) {
      throw new Error("预计算 Knowledge 查询向量必须指定 spaceId");
    }
    if (request.queryVector || request.strategy === "keyword") {
      return {
        results: await search(request),
        traces: [
          {
            libraryIds: request.libraryIds,
            requestedStrategy: request.strategy,
            actualStrategy:
              request.strategy === "auto" ? "hybrid" : request.strategy,
          },
        ],
      };
    }

    const allLibraries = await listKnowledgeLibraries();
    const libraries = request.libraryIds.length
      ? request.libraryIds.map((libraryId) => {
          const library = allLibraries.find((item) => item.id === libraryId);
          if (!library)
            throw new Error(`找不到 Knowledge library: ${libraryId}`);
          return library;
        })
      : allLibraries;
    const groups = new Map<string, KnowledgeLibrary[]>();
    for (const library of libraries) {
      const routeKey = library.embeddingRouteKey || library.embeddingModelId;
      const key =
        library.activeEmbeddingSpaceId && routeKey
          ? `${library.activeEmbeddingSpaceId}\u0000${routeKey}`
          : `keyword\u0000${library.id}`;
      const group = groups.get(key) ?? [];
      group.push(library);
      groups.set(key, group);
    }

    const results: KnowledgeResult[] = [];
    const traces: KnowledgeSearchExecution["traces"] = [];
    for (const group of groups.values()) {
      const library = group[0];
      const routeKey = library.embeddingRouteKey || library.embeddingModelId;
      try {
        if (!library.activeEmbeddingSpaceId || !routeKey) {
          throw new Error(`资料库尚未建立语义索引: ${library.name}`);
        }
        const queryVector = await createKnowledgeQueryVector(
          library,
          routeKey,
          request.query
        );
        results.push(
          ...(await search({
            ...request,
            libraryIds: group.map((item) => item.id),
            queryVector,
            spaceId: library.activeEmbeddingSpaceId,
          }))
        );
        traces.push({
          libraryIds: group.map((item) => item.id),
          requestedStrategy: request.strategy,
          actualStrategy:
            request.strategy === "auto" ? "hybrid" : request.strategy,
        });
      } catch (error) {
        signal?.throwIfAborted();
        if (request.strategy !== "auto") throw error;
        logger.warn(
          "Knowledge auto 检索生成查询向量失败，分组降级为关键词检索",
          {
            libraryIds: group.map((item) => item.id),
            routeKey,
            error: error instanceof Error ? error.message : String(error),
          }
        );
        results.push(
          ...(await search({
            ...request,
            libraryIds: group.map((item) => item.id),
            strategy: "keyword",
          }))
        );
        traces.push({
          libraryIds: group.map((item) => item.id),
          requestedStrategy: request.strategy,
          actualStrategy: "keyword",
          degradationReason:
            error instanceof Error ? error.message : String(error),
        });
      }
    }
    return {
      results: results
        .sort((a, b) => b.score - a.score)
        .slice(0, request.limit),
      traces,
    };
  }

  async function createKnowledgeQueryVector(
    library: KnowledgeLibrary,
    routeKey: string,
    query: string
  ): Promise<number[]> {
    const profiles = await getProfiles();
    const [profileId, parsedModelId] = parseModelCombo(routeKey);
    const exactProfile = profiles.find(
      (item) =>
        item.id === profileId &&
        item.models.some((model) => model.id === parsedModelId)
    );
    const legacyProfile = profiles.find((item) =>
      item.models.some((model) => model.id === routeKey)
    );
    const profile = exactProfile || legacyProfile;
    const requestModelId = exactProfile ? parsedModelId : routeKey;
    if (!profile) {
      throw new Error(`资料库当前使用的 Embedding 模型渠道不可用: ${routeKey}`);
    }
    const descriptor = library.embeddingSpaceDescriptor;
    if (!descriptor) throw new Error("资料库缺少 Embedding space descriptor");
    const routeModel = profile.models.find(
      (model) => model.id === requestModelId
    );
    const identity = routeModel ? getModelIdentity(routeModel) : null;
    if (
      !descriptor.model.canonicalId.startsWith("legacy-route/") &&
      (identity?.canonicalId !== descriptor.model.canonicalId ||
        (identity.revision ?? "") !== (descriptor.model.revision ?? ""))
    ) {
      throw new Error("当前路由的模型身份与资料库向量空间不一致");
    }
    const response = await embed(profile, {
      modelId: requestModelId,
      input: query,
      dimensions: descriptor.dimensions,
      taskType: descriptor.queryTaskType,
      encodingFormat: descriptor.encodingFormat,
    });
    const vector = response.data[0]?.embedding;
    if (
      !vector?.length ||
      vector.length !== descriptor.dimensions ||
      !vector.every(Number.isFinite)
    ) {
      throw new Error("查询向量维度与资料库向量空间不一致");
    }
    return vector;
  }

  return { searchKnowledgeDetailed };
}
