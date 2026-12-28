// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import { onScopeDispose, shallowReactive, watch } from "vue";
import { listenImageLibraryChanges } from "@/services/imageLibrary";
import { profileLibrary, PUBLIC_LIBRARY } from "@/shared/agents/library";
import type { ProfileStickerPack } from "@/shared/user-profiles/types";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { useMaterialOwners, type ChatMaterial } from "./chatMaterials";
import { loadStickerGroups, stickerPackKey } from "./stickerPacks";

export interface Sticker extends ChatMaterial {
  key: string;
}
interface StickerGroup {
  key: string;
  name: string;
  images: Sticker[];
  cover?: Sticker;
  pack?: ProfileStickerPack;
  missing?: boolean;
}

// Keep one catalog per input toolbar, including any read still in progress.
export function useStickerCatalog(isOpen: () => boolean) {
  const { agent, profile } = useMaterialOwners();
  const errors = createModuleErrorHandler("StickerCatalog");
  const catalog = shallowReactive({
    groups: [] as StickerGroup[],
    loading: false,
    sourceError: false,
    refresh,
  });
  let revision = 0;
  let dirty = true;
  let changes: ReturnType<typeof listenImageLibraryChanges> | undefined;

  function invalidate() {
    revision++;
    dirty = true;
    catalog.groups = [];
    catalog.loading = false;
    catalog.sourceError = false;
    if (isOpen()) void refresh();
  }

  watch(
    [
      () => profile.value?.id,
      () => JSON.stringify(profile.value?.stickerPacks ?? []),
      () => agent.value?.id,
    ],
    invalidate
  );
  watch(
    isOpen,
    (open) => {
      if (
        open &&
        !catalog.loading &&
        (dirty || catalog.sourceError || !changes)
      )
        void refresh();
    },
    { immediate: true }
  );

  onScopeDispose(() => {
    revision++;
    void changes?.then(
      (stop) => stop(),
      () => {}
    );
  });

  async function refresh() {
    if (!changes) {
      changes = listenImageLibraryChanges(() => {
        // Keep the current grid in place while updating an open panel.
        if (isOpen()) void refresh();
        else invalidate();
      });
      void changes.catch((error) => {
        changes = undefined;
        errors.handle(error, { showToUser: false });
      });
    }
    const request = ++revision;
    dirty = false;
    catalog.loading = true;
    catalog.sourceError = false;
    const currentProfile = profile.value;
    const currentAgent = agent.value;
    const pinned = currentProfile?.stickerPacks ?? [];

    const defaults = new Map<string, string>();
    if (currentProfile)
      defaults.set(profileLibrary(currentProfile.id), "我的素材");
    defaults.set(PUBLIC_LIBRARY, "公共素材");
    if (currentAgent) defaults.set(currentAgent.id, "角色素材");

    const requests = new Map<string, Set<string> | undefined>(
      [...defaults.keys()].map((id) => [id, undefined])
    );
    for (const pack of pinned) {
      if (defaults.has(pack.libraryId)) continue;
      const selected = requests.get(pack.libraryId) ?? new Set();
      selected.add(pack.groupUid);
      requests.set(pack.libraryId, selected);
    }
    const libraryIds = [...requests.keys()];
    const results = await Promise.allSettled(
      libraryIds.map((id) => loadStickerGroups(id, requests.get(id)))
    );
    if (request !== revision) return;
    const current = new Map<string, StickerGroup>();
    for (const [index, result] of results.entries()) {
      if (result.status === "rejected") {
        catalog.sourceError = true;
        errors.handle(result.reason, { showToUser: false });
        continue;
      }
      catalog.sourceError ||= result.value.failed > 0;
      const libraryId = libraryIds[index];
      for (const group of result.value.groups) {
        const key = stickerPackKey({ libraryId, groupUid: group.uid });
        current.set(key, {
          key,
          name:
            group.uid === "default"
              ? (defaults.get(libraryId) ?? group.name)
              : group.name,
          images: group.images.map((image) => ({
            ...image,
            name: image.handle || image.name,
            key: JSON.stringify([libraryId, image.entryId ?? image.path]),
          })),
        });
      }
    }
    const fixed = pinned.map((pack): StickerGroup => {
      const key = stickerPackKey(pack);
      const group = current.get(key);
      current.delete(key);
      if (!group)
        return { key, name: pack.name, images: [], pack, missing: true };
      return {
        ...group,
        pack,
        cover:
          group.images.find((image) => image.entryId === pack.coverEntryId) ??
          group.images[0],
      };
    });
    catalog.groups = [
      ...fixed,
      ...Array.from(current.values())
        .filter((item) => item.images.length)
        .map((item) => ({
          ...item,
          cover: item.images[0],
        })),
    ];
    catalog.loading = false;
  }

  return catalog;
}
