// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { getOutputTokenInputMax } from "@aiohub/llm-core";
import { useLlmProfiles } from "@/composables/useLlmProfiles";
import { parseModelCombo } from "./modelIdUtils";

/** Read the selected model's materialized output metadata for budget controls. */
export function getModelOutputTokenInputMax(modelCombo?: string): number {
  if (!modelCombo) return getOutputTokenInputMax();
  const [profileId, modelId] = parseModelCombo(modelCombo);
  const model = useLlmProfiles()
    .getProfileById(profileId)
    ?.models.find((item) => item.id === modelId);
  return getOutputTokenInputMax(model?.tokenLimits?.output);
}
