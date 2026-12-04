// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { computed } from "vue";
import { useLlmProfiles } from "@/composables/useLlmProfiles";
import { useModelMetadata } from "@/composables/useModelMetadata";
import type { CallTarget } from "@/shared/runtime/call-logs";

export function useCallLogIcons() {
  const { profiles } = useLlmProfiles();
  const { getModelIcon, getIconPath, getDisplayIconPath } = useModelMetadata();
  const byProfile = computed(
    () => new Map(profiles.value.map((profile) => [profile.id, profile]))
  );
  const byModel = computed(() => {
    const models = new Map<
      string,
      (typeof profiles.value)[number]["models"][number]
    >();
    for (const profile of profiles.value)
      for (const model of profile.models)
        if (!models.has(model.id)) models.set(model.id, model);
    return models;
  });
  function modelIcon(
    target?: Pick<CallTarget, "modelId" | "profileId" | "providerType">
  ) {
    if (!target?.modelId) return "";
    const model =
      byProfile.value
        .get(target.profileId)
        ?.models.find((model) => model.id === target.modelId) ??
      byModel.value.get(target.modelId);
    const icon = model && getModelIcon(model);
    if (icon) return icon;
    const bundled = getIconPath(target.modelId, target.providerType);
    return bundled ? getDisplayIconPath(bundled) : "";
  }
  function profileIcon(id: string) {
    const profile = byProfile.value.get(id);
    const icon = profile?.icon || profile?.logoUrl;
    return icon ? getDisplayIconPath(icon) : "";
  }
  return { modelIcon, profileIcon };
}
