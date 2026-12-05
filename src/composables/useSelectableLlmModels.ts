// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { computed, toValue, type MaybeRefOrGetter } from "vue";
import { useLlmProfiles } from "./useLlmProfiles";
import { compareModelId } from "@/utils/modelIdUtils";
import type {
  LlmProfile,
  LlmModelInfo,
  ModelCapabilities,
} from "@/types/llm-profiles";

export interface SelectableLlmModel {
  value: string;
  label: string;
  group: string;
  profile: LlmProfile;
  model: LlmModelInfo;
  profileIndex: number;
}

export function matchesModelCapabilities(
  model: LlmModelInfo,
  capabilities: Partial<ModelCapabilities>
) {
  if (model.capabilities?.decision && capabilities.decision !== true)
    return false;
  return (Object.keys(capabilities) as Array<keyof ModelCapabilities>).every(
    (key) =>
      capabilities[key] === undefined ||
      (capabilities[key] === true
        ? !!model.capabilities?.[key]
        : !model.capabilities?.[key])
  );
}

export function useSelectableLlmModels(options: {
  modelValue: MaybeRefOrGetter<string>;
  capabilities: MaybeRefOrGetter<Partial<ModelCapabilities> | undefined>;
  excludeValues?: MaybeRefOrGetter<string[]>;
}) {
  const { enabledProfiles } = useLlmProfiles();
  const allModelOptions = computed(() =>
    enabledProfiles.value
      .flatMap((profile, profileIndex) =>
        profile.models.map((model) => ({
          value: `${profile.id}:${model.id}`,
          label: model.name,
          group: `${profile.name} (${profile.type})`,
          profile,
          model,
          profileIndex,
        }))
      )
      .sort(
        (a, b) =>
          a.profileIndex - b.profileIndex ||
          compareModelId(a.model.id, b.model.id)
      )
  );
  const matchingModels = computed(() =>
    allModelOptions.value.filter((item) =>
      matchesModelCapabilities(item.model, toValue(options.capabilities) ?? {})
    )
  );
  const selectableModels = computed(() =>
    matchingModels.value.filter(
      (item) => !(toValue(options.excludeValues) ?? []).includes(item.value)
    )
  );
  const selectedModelInfo = computed(() =>
    allModelOptions.value.find(
      (item) => item.value === toValue(options.modelValue)
    )
  );
  const selectedModelIsSelectable = computed(() =>
    selectableModels.value.some(
      (item) => item.value === toValue(options.modelValue)
    )
  );
  const modelGroups = computed(() => [
    ...new Set(selectableModels.value.map((item) => item.group)),
  ]);
  return {
    matchingModels,
    selectableModels,
    selectedModelInfo,
    selectedModelIsSelectable,
    modelGroups,
  };
}
