// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { computed } from "vue";
import { useAgentPresets } from "@/composables/useAgentPresets";
import { useAgentStore } from "../stores/agentStore";
import {
  hasPresetUpdate,
  isVersionedPreset,
  type VersionedPreset,
} from "../services/presetUpdates";

export function useAgentPresetUpdates() {
  const store = useAgentStore();
  const { presets, isLoading, loadPresets } = useAgentPresets();
  const catalog = computed(
    () => new Map(presets.value.filter(isVersionedPreset).map((p) => [p.id, p]))
  );
  const updates = computed(() => {
    const result = new Map<string, VersionedPreset>();
    for (const { id, presetOrigin } of store.agents) {
      if (!presetOrigin) continue;
      const preset = catalog.value.get(presetOrigin.id);
      if (preset && hasPresetUpdate(presetOrigin, preset))
        result.set(id, preset);
    }
    return result;
  });
  return { catalog, updates, isLoading, loadPresets };
}
