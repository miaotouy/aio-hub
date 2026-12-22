// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  computed,
  inject,
  provide,
  type ComputedRef,
  type InjectionKey,
} from "vue";
import type { ChatAgent } from "@/shared/agents/types";

type AgentAssetContext = {
  viewer: ComputedRef<ChatAgent | undefined>;
  libraries: ComputedRef<ChatAgent[]>;
  identities: ComputedRef<
    Pick<ChatAgent, "id" | "name" | "shortId" | "displayName">[]
  >;
};
const assetContextKey: InjectionKey<AgentAssetContext> = Symbol("agent-assets");

/** Both the settings draft and the pinned sidebar resolve against their own role. */
export function provideAgentAssetContext(
  getViewer: () => ChatAgent | null | undefined,
  getAgents: () => ChatAgent[]
) {
  const viewer = computed(() => getViewer() ?? undefined);
  const libraries = computed(() => {
    const grants = viewer.value?.assetLibraries;
    if (!grants?.length) return [];
    const allowed = new Set(grants.map((grant) => grant.agentId));
    return getAgents().filter(
      (agent) => agent.id !== viewer.value?.id && allowed.has(agent.id)
    );
  });
  // Address migration can identify a local role before the user grants any file access.
  const identities = computed(() =>
    (getAgents() ?? []).map(({ id, name, shortId, displayName }) => ({
      id,
      name,
      shortId,
      displayName,
    }))
  );
  provide(assetContextKey, { viewer, libraries, identities });
  return { viewer, libraries, identities };
}

export function useAgentAssetContext(): AgentAssetContext {
  return (
    inject(assetContextKey, null) ?? {
      viewer: computed(() => undefined),
      libraries: computed(() => []),
      identities: computed(() => []),
    }
  );
}
