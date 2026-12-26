// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import type { ProfileStickerPack } from "@/shared/user-profiles/types";
import { isImageLibrary, PUBLIC_LIBRARY } from "@/shared/agents/library";
import { effectiveAssetGroup } from "@/shared/agents/asset-refs";
import { getImageLibrary, getLibraryCatalog } from "@/services/imageLibrary";
import { useUserProfileStore } from "@/tools/user-profile-manager/stores/userProfileStore";
import { listAgentImages, type ChatMaterial } from "./chatMaterials";

export const stickerPackKey = ({
  libraryId,
  groupUid,
}: Pick<ProfileStickerPack, "libraryId" | "groupUid">) =>
  JSON.stringify([libraryId, groupUid]);

export interface StickerSourceGroup {
  uid: string;
  name: string;
  images: ChatMaterial[];
}

export function stickerSourceGroups(
  groups: readonly { id: string; uid?: string; displayName: string }[]
) {
  const defaults = groups.some((group) => (group.id || "default") === "default")
    ? []
    : [{ id: "default", uid: "default", displayName: "未分组" }];
  return [...groups, ...defaults].map((group) => ({
    id: group.id || "default",
    uid: group.uid ?? (group.id || "default"),
    displayName: group.displayName,
  }));
}

export async function loadStickerGroups(
  libraryId: string,
  selectedGroups?: Set<string>
) {
  if (isImageLibrary(libraryId)) {
    const owner =
      libraryId === PUBLIC_LIBRARY
        ? { kind: "public" as const }
        : { kind: "profile" as const, id: libraryId.slice("profile:".length) };
    const { items, groups } = await getImageLibrary(owner);
    return {
      groups: stickerSourceGroups(groups)
        .filter((group) => !selectedGroups || selectedGroups.has(group.uid))
        .map((group): StickerSourceGroup => ({
          uid: group.uid,
          name: group.displayName,
          images: items.filter(
            (item) => (item.group || "default") === (group.id || "default")
          ),
        })),
      failed: 0,
    };
  }

  const catalog = await getLibraryCatalog(libraryId);
  if (!catalog) return { groups: [], failed: 0 };
  const selected = stickerSourceGroups(catalog.assetGroups ?? []).filter(
    (group) => !selectedGroups || selectedGroups.has(group.uid)
  );
  const ids = new Set(selected.map((group) => group.id));
  const { images, failed } = await listAgentImages({
    ...catalog,
    assets: (catalog.assets ?? []).filter((asset) =>
      ids.has(effectiveAssetGroup(asset, catalog))
    ),
  });
  return {
    groups: selected.map((group): StickerSourceGroup => ({
      uid: group.uid ?? group.id,
      name: group.displayName,
      images: images.filter(
        (image) => (image.groupId || "default") === group.id
      ),
    })),
    failed,
  };
}

export async function editStickerPacks(
  profileId: string,
  edit: (packs: ProfileStickerPack[]) => ProfileStickerPack[]
) {
  const profiles = useUserProfileStore();
  const profile = profiles.getProfileById(profileId);
  if (!profile) throw new Error("用户档案已移除，请重新选择");
  await profiles.updateProfile(profileId, {
    stickerPacks: edit([...(profile.stickerPacks ?? [])]),
  });
}

export function saveStickerPack(
  profileId: string,
  pack: ProfileStickerPack,
  replacing?: string
) {
  const key = stickerPackKey(pack);
  return editStickerPacks(profileId, (packs) => {
    const existing = packs.findIndex(
      (entry) => stickerPackKey(entry) === (replacing ?? key)
    );
    if (existing < 0) {
      if (replacing) throw new Error("此分组已取消固定，请刷新表情面板");
      return [...packs, pack];
    }
    packs[existing] = pack;
    return packs.filter(
      (entry, index) => index === existing || stickerPackKey(entry) !== key
    );
  });
}
