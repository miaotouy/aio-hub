// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import { computed, type Ref } from "vue";
import { useAgentStore } from "@/tools/agent-manager/stores/agentStore";
import { convertAgentAssetToUrl } from "@/tools/agent-manager/utils/agentAssetUtils";
import { useLlmChatUiState } from "../../composables/ui/useLlmChatUiState";
import type {
  SidebarPortraitSettings,
  PortraitState,
} from "@/shared/chat/types/settings";

export const initialPortrait: SidebarPortraitSettings = {
  images: {},
  order: "bottom",
  height: 48,
  align: "center",
  vertical: "bottom",
  scale: 100,
  x: 0,
  y: 0,
  opacity: 100,
  fade: 0,
};
export function useSidebarPortrait(
  profiles: () => Record<string, SidebarPortraitSettings>,
  state: Ref<PortraitState>
) {
  const { currentAgentId } = useLlmChatUiState();
  const store = useAgentStore();
  const agent = computed(() =>
    currentAgentId.value ? store.getAgentById(currentAgentId.value) : undefined
  );
  const base = computed(() => ({
    ...initialPortrait,
    ...profiles()?.[agent.value?.id ?? ""],
  }));
  const options = computed(() => {
    const current = agent.value;
    if (!current) return [];
    const groups = new Map(
      current.assetGroups?.map((g) => [g.id, g.displayName])
    );
    return (current.assets ?? [])
      .filter((asset) => asset.type === "image")
      .map((asset) => ({
        key: JSON.stringify([asset.group ?? "", asset.id]),
        label: [groups.get(asset.group ?? "") ?? asset.group, asset.id]
          .filter(Boolean)
          .join(" / "),
        path: asset.path,
      }));
  });
  const custom = computed(() =>
    state.value !== "idle" &&
    options.value.some((o) => o.key === base.value.images[state.value])
      ? base.value.compositions?.[state.value]
      : undefined
  );
  const config = computed(() => ({ ...base.value, ...custom.value }));
  const src = computed(() => {
    const target = agent.value;
    if (!target) return;
    const images = config.value.images;
    const choice =
      options.value.find((o) => o.key === images[state.value]) ??
      options.value.find((o) => o.key === images.idle);
    if (choice)
      return convertAgentAssetToUrl(target.id, choice.path) ?? undefined;
  });
  return { agent, base, custom, config, options, src };
}
