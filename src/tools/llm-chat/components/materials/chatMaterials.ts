// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import { computed } from "vue";
import type { ChatAgent } from "@/shared/agents/types";
import { effectiveAssetGroup } from "@/shared/agents/asset-refs";
import { convertFileSrc } from "@/platform/native/core";
import type { Material } from "@/services/imageLibrary";
import { useUserProfileStore } from "@/tools/user-profile-manager/stores/userProfileStore";
import { useAgentStore } from "@/tools/agent-manager/stores/agentStore";
import { getAgentPrivateAssetPath } from "@/tools/agent-manager/services/agentPrivateAssetClient";
import { useLlmChatUiState } from "../../composables/ui/useLlmChatUiState";

export interface ChatMaterial extends Material {
  groupId?: string;
}

export function useMaterialOwners() {
  const { currentAgentId } = useLlmChatUiState();
  const agents = useAgentStore(),
    profiles = useUserProfileStore();
  const agent = computed(() =>
    currentAgentId.value ? agents.getAgentById(currentAgentId.value) : undefined
  );
  const profile = computed(() =>
    profiles.getEffectiveProfile(agent.value?.userProfileId)
  );
  return { agent, profile };
}
export async function listAgentImages(agent: ChatAgent) {
  const groups = new Map(agent.assetGroups?.map((g) => [g.id, g.displayName]));
  const results = await Promise.allSettled(
    (agent.assets ?? [])
      .filter((a) => a.type === "image")
      .map(async (asset) => {
        const groupId = effectiveAssetGroup(asset, agent);
        const path = await getAgentPrivateAssetPath(agent.id, asset.path);
        return {
          path,
          name: asset.id,
          entryId: asset.entryId,
          groupId,
          description: asset.description,
          group:
            groupId === "default"
              ? undefined
              : (groups.get(groupId) ?? groupId),
          src: convertFileSrc(path),
        };
      })
  );
  const images: ChatMaterial[] = [];
  for (const result of results)
    if (result.status === "fulfilled") images.push(result.value);
  return { images, failed: results.length - images.length };
}
