// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { invoke } from "@/platform/native/core";
import { useLlmProfiles } from "@/composables/useLlmProfiles";
import { createModuleLogger } from "@/utils/logger";
import { useRecallCollectionStore } from "../stores/recallCollectionStore";
import { vectorCacheManager } from "../utils/vectorCache";
import { resolveEmbeddingAssetGeneration } from "../../../shared/recall/embedding-asset-generation";
import {
  createRecallPipeline,
  RetrievalPipelineBlockingError,
} from "../../../backend/recall/pipeline-runtime";
export * from "../../../backend/recall/pipeline-runtime";
export const {
  listRetrievalPresets,
  listRetrievalModules,
  getRetrievalPipelineTemplate,
  inspectRetrievalPipeline,
  compileRetrievalPipeline,
  inspectCustomRetrievalPipeline,
  compileCustomRetrievalPipeline,
  executeRetrievalPipeline,
  executeCustomRetrievalPipeline,
} = createRecallPipeline({
  invoke,
  logger: createModuleLogger("recall/retrieval-pipeline"),
  getEmbeddingConfiguration: () => {
    const config = useRecallCollectionStore().config;
    return {
      modelIdentity: config?.defaultEmbeddingModel || "",
      assetGeneration: resolveEmbeddingAssetGeneration(config),
    };
  },
  getVector: async (query, profileId, modelId) => {
    const profile = useLlmProfiles().profiles.value.find(
      (item) => item.id === profileId
    );
    if (!profile)
      throw new RetrievalPipelineBlockingError(
        "综合召回需要配置可用的 Embedding 模型和 Profile。",
        "query-embedding-unconfigured"
      );
    return vectorCacheManager.getVector(query, profile, modelId);
  },
});
