// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  computed,
  inject,
  onScopeDispose,
  provide,
  shallowRef,
  watch,
  type ComputedRef,
  type InjectionKey,
} from "vue";
import { createSharedComposable } from "@vueuse/core";
import {
  messageAssetPattern,
  type AgentAssetBindings,
} from "@/shared/agents/asset-bindings";
import { parseLibraryAssetRef } from "@/shared/agents/asset-refs";
import { isAgentShortId } from "@/shared/agents/exchange-format";
import { isImageLibrary } from "@/shared/agents/library";
import {
  getLibraryCatalog,
  listLibraryOwners,
  listenImageLibraryChanges,
} from "@/services/imageLibrary";
import { createModuleLogger } from "@/utils/logger";
import type { ChatAgent } from "@/shared/agents/types";

type AgentAssetContext = {
  viewer: ComputedRef<ChatAgent | undefined>;
  libraries: ComputedRef<ChatAgent[]>;
  identities: ComputedRef<
    Pick<ChatAgent, "id" | "name" | "shortId" | "displayName">[]
  >;
};
const assetContextKey: InjectionKey<AgentAssetContext> = Symbol("agent-assets");
const logger = createModuleLogger("agentAssetContext");

export const useLibraryCatalogCache = createSharedComposable(() => {
  const revision = shallowRef(0);
  const catalogs = new Map<string, ReturnType<typeof getLibraryCatalog>>();
  let owners: ReturnType<typeof listLibraryOwners> | undefined;
  let stop: ReturnType<typeof listenImageLibraryChanges> | undefined;
  const start = () => {
    if (stop) return;
    stop = listenImageLibraryChanges(() => {
      catalogs.clear();
      owners = undefined;
      revision.value++;
    });
    void stop.catch((error) => logger.warn("监听素材库变化失败", error));
  };
  onScopeDispose(() => {
    void stop?.then(
      (unsubscribe) => unsubscribe(),
      () => {}
    );
  });
  return {
    revision,
    owners() {
      start();
      return (owners ??= listLibraryOwners().catch((error) => {
        logger.warn("读取素材库列表失败", error);
        return [];
      }));
    },
    catalog(id: string) {
      start();
      let request = catalogs.get(id);
      if (!request) {
        request = getLibraryCatalog(id).catch((error) => {
          logger.warn("读取素材库失败", error);
          return null;
        });
        catalogs.set(id, request);
      }
      return request;
    },
  };
});

/** Chat messages resolve using the saved speaker and only the libraries mentioned in their body. */
export function provideMessageAssetContext(
  getOwnerId: () => string | undefined,
  getAgents: () => ChatAgent[],
  getText: () => string,
  getBindings: () => AgentAssetBindings | undefined
): AgentAssetContext {
  const cache = useLibraryCatalogCache();
  const loaded = shallowRef<ChatAgent[]>([]);
  const addressList = computed(() =>
    [...new Set(getText().match(messageAssetPattern))].join("\0")
  );
  const requested = computed(() => {
    const ids = new Set<string>();
    const codes = new Set<string>();
    const bindings = getBindings();
    for (const ref of addressList.value.split("\0")) {
      const namespace =
        parseLibraryAssetRef(ref)?.namespace ??
        /^agent-asset:\/\/([^/]+)\/[^/]+\/[^/]+$/.exec(ref)?.[1];
      if (isAgentShortId(namespace)) codes.add(namespace);
      if (bindings?.[ref]) ids.add(bindings[ref].agentId);
    }
    return { ids, codes };
  });
  const localViewer = computed(() => {
    const id = getOwnerId();
    return id ? getAgents().find((agent) => agent.id === id) : undefined;
  });
  const canReadAll = computed(() => {
    const id = getOwnerId();
    return (
      (!!id && isImageLibrary(id)) ||
      localViewer.value?.toolCallConfig?.toolSettings?.["agent-assets"]
        ?.allLibraries === true
    );
  });
  const canReadLibrary = (id: string) =>
    canReadAll.value ||
    !!localViewer.value?.assetLibraries?.some((grant) => grant.agentId === id);
  const isRequested = ({ id, shortId }: Pick<ChatAgent, "id" | "shortId">) =>
    requested.value.ids.has(id) ||
    (!!shortId && requested.value.codes.has(shortId));

  watch(
    [getOwnerId, localViewer, canReadAll, requested, cache.revision],
    async ([ownerId, , all, { ids, codes }], _, onCleanup) => {
      let current = true;
      onCleanup(() => {
        current = false;
      });
      if (!ownerId || !addressList.value) {
        loaded.value = [];
        return;
      }
      const remote = new Set(
        [...ids].filter((id) => isImageLibrary(id) && canReadLibrary(id))
      );
      if (isImageLibrary(ownerId)) remote.add(ownerId);
      const localCodes = new Set(getAgents().map((agent) => agent.shortId));
      if (
        [...codes].some((code) => !localCodes.has(code)) &&
        (all ||
          localViewer.value?.assetLibraries?.some((grant) =>
            isImageLibrary(grant.agentId)
          ))
      ) {
        for (const owner of await cache.owners())
          if (
            isImageLibrary(owner.id) &&
            canReadLibrary(owner.id) &&
            isRequested(owner)
          )
            remote.add(owner.id);
      }
      if (!current) return;
      const catalogs = await Promise.all(
        [...remote].map((id) => cache.catalog(id))
      );
      if (current)
        loaded.value = catalogs.filter((catalog) => catalog !== null);
    },
    { immediate: true }
  );

  const libraries = computed(() => {
    const ownerId = getOwnerId();
    return [...getAgents(), ...loaded.value].filter(
      (library) =>
        library.id !== ownerId &&
        canReadLibrary(library.id) &&
        isRequested(library)
    );
  });
  const viewer = computed(() => {
    const speaker =
      localViewer.value ??
      loaded.value.find((entry) => entry.id === getOwnerId());
    if (!speaker || !canReadAll.value) return speaker;
    return {
      ...speaker,
      assetLibraries: libraries.value.map(({ id }) => ({ agentId: id })),
    };
  });
  const identities = computed(() => libraries.value);
  const context = { viewer, libraries, identities };
  provide(assetContextKey, context);
  return context;
}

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
