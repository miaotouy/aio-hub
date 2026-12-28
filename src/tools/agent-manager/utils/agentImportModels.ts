// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { matchesModelCapabilities } from "@/composables/useSelectableLlmModels";
import type { LlmProfile } from "@/types/llm-profiles";
import {
  buildModelCombo,
  isModelCombo,
  parseModelCombo,
} from "@/utils/modelIdUtils";
import type {
  AgentImportModelRecommendation,
  ExportableAgent,
} from "../types/agentImportExport";

export const AGENT_IMPORT_MODEL_CAPABILITIES = {
  embedding: false,
  rerank: false,
};
export type AgentImportProfile = Pick<LlmProfile, "id" | "models">;

export function createAgentImportModelCatalog(
  profiles: readonly AgentImportProfile[]
) {
  return {
    profileIds: new Set(profiles.map((profile) => profile.id)),
    models: profiles.flatMap((profile) =>
      profile.models
        .filter((model) =>
          matchesModelCapabilities(model, AGENT_IMPORT_MODEL_CAPABILITIES)
        )
        .map((model) => ({
          profileId: profile.id,
          modelId: model.id,
          name: model.name,
          value: buildModelCombo(profile.id, model.id),
        }))
    ),
  };
}

type AgentImportModelCatalog = ReturnType<typeof createAgentImportModelCatalog>;

export function inheritsAgentImportModel(
  agent: Pick<ExportableAgent, "modelId" | "subAgentConfig">
) {
  return (
    agent.subAgentConfig?.modelBindingMode === "inherit_caller" &&
    !agent.modelId
  );
}

export function findRecommendedAgentImportModel(
  catalog: AgentImportModelCatalog,
  recommendation?: AgentImportModelRecommendation
) {
  if (!recommendation?.profileId || !recommendation.modelId) return;
  return catalog.models.find(
    (model) =>
      model.profileId === recommendation.profileId &&
      model.modelId === recommendation.modelId
  );
}

export function findAgentImportModel(
  catalog: AgentImportModelCatalog,
  modelId?: string,
  recommendation?: AgentImportModelRecommendation
) {
  const recommended = findRecommendedAgentImportModel(catalog, recommendation);
  if (recommended || !modelId) return recommended;

  const exact = catalog.models.find((model) => model.modelId === modelId);
  if (exact) return exact;

  const [profileId, legacyModelId] = parseModelCombo(modelId);
  if (
    !legacyModelId ||
    (!catalog.profileIds.has(profileId) && !isModelCombo(modelId))
  )
    return;
  return (
    catalog.models.find(
      (model) =>
        model.profileId === profileId && model.modelId === legacyModelId
    ) ?? catalog.models.find((model) => model.modelId === legacyModelId)
  );
}
