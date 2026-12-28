// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import { readFile, stat } from "@/platform/native/fs";
import { join } from "@/platform/native/path";
import { invoke } from "@/platform";
import { getAppConfigDir } from "@/utils/appPath";
import type { UserProfile } from "@/shared/user-profiles/types";
import {
  addMaterial,
  editImageLibrary,
  getImageLibrary,
  ownerId,
  type Material,
} from "@/services/imageLibrary";
import type { useUserProfileStore } from "../stores/userProfileStore";
import {
  getProfileStorageSubdirectory,
  isProfileAssetFilename,
} from "./profileAssetUtils";
import {
  bundleFormat,
  bundleLimit,
  BundleError,
  encodeImage,
  parseBundle,
} from "./profileBundle";

export async function readLimited(path: string, limit = bundleLimit) {
  if ((await stat(path)).size > limit)
    throw new BundleError("用户档案包上限为 64 MiB");
  return readFile(path);
}
export async function exportProfile(p: UserProfile) {
  const owner = { kind: "profile" as const, id: p.id };
  const lib = await getImageLibrary(owner);
  const groups = lib.groups
    .filter((g) => g.id !== "default")
    .map((g) => ({
      id: g.id,
      name: g.displayName,
      description: g.description,
    }));
  let remaining = bundleLimit;
  async function encode(path: string) {
    const data = encodeImage(
      await readLimited(path, Math.floor(remaining * 0.75))
    );
    remaining -= data.length;
    return data;
  }
  const images = [];
  for (const item of lib.items)
    images.push({
      name: item.handle ?? item.name,
      group: item.group || "default",
      description: item.description,
      data: await encode(item.path),
    });
  const find = (entry?: string) => {
    if (!entry) return;
    const i = lib.items.findIndex((m) => m.entryId === entry);
    return i < 0 ? undefined : i;
  };
  const portrait = find(
    p.portraitEntryId ??
      lib.items.find((m) => m.name === p.portraitAsset)?.entryId
  );
  const packs = (p.stickerPacks ?? []).flatMap((pack) => {
    if (pack.libraryId !== ownerId(owner)) return [];
    const group =
      pack.groupUid === "default"
        ? "default"
        : lib.groups.find((g) => g.uid === pack.groupUid)?.id;
    if (!group) return [];
    let cover = find(pack.coverEntryId);
    // 保留自动封面；指定的图片已移出或删除时，沿用表情面板的组内回退。
    if (
      pack.coverEntryId &&
      (cover === undefined || (lib.items[cover].group || "default") !== group)
    ) {
      const first = lib.items.findIndex(
        (item) => (item.group || "default") === group
      );
      cover = first < 0 ? undefined : first;
    }
    return [{ group, name: pack.name, cover }];
  });
  let avatar;
  let icon = "";
  if (p.icon?.startsWith("/model-icons/")) icon = p.icon;
  else if (p.icon) {
    if (
      !isProfileAssetFilename(p.icon) ||
      !/^.+\.(?:webp|png|jpe?g|avif|gif|bmp)$/i.test(p.icon)
    )
      throw new BundleError("请先将当前头像换成本地图片或内置模型图标");
    const a = p.avatarSources?.[p.icon];
    const index = a?.library === ownerId(owner) ? find(a.entryId) : undefined;
    avatar = {
      data: await encode(
        await join(
          await getAppConfigDir(),
          getProfileStorageSubdirectory(p.id),
          p.icon
        )
      ),
      source: index === undefined ? undefined : { index, crop: a!.crop },
    };
  }
  const bytes = new TextEncoder().encode(
    JSON.stringify({
      format: bundleFormat,
      name: p.name,
      displayName: p.displayName,
      content: p.content,
      icon,
      avatar,
      groups,
      images,
      packs,
      portrait,
    })
  );
  await parseBundle(bytes);
  return bytes;
}
export async function importProfile(
  bundle: Awaited<ReturnType<typeof parseBundle>>,
  store: ReturnType<typeof useUserProfileStore>
) {
  const { profile, groups, images, avatar, portrait, packs } = bundle;
  const id = await store.createProfile(profile.name, profile.content, {
    displayName: profile.displayName,
    enabled: false,
  });
  const owner = { kind: "profile" as const, id };
  const library = ownerId(owner);
  try {
    const created = store.getProfileById(id)!;
    for (const g of groups)
      await editImageLibrary(owner, {
        action: "createGroup",
        group: g.id,
        name: g.name,
        description: g.description,
      });
    const items: Material[] = [];
    const entryIds = new Set<string>();
    for (const i of images) {
      const item = await addMaterial(owner, i.name, i.bytes, i.group, {
        description: i.description,
        preserveEntry: true,
      });
      if (
        !item.entryId ||
        entryIds.has(item.entryId) ||
        (item.group || "default") !== i.group ||
        item.handle !== i.name
      )
        throw new BundleError("图片未按档案包独立还原");
      entryIds.add(item.entryId);
      items.push(item);
    }
    const lib = await getImageLibrary(owner);
    const stickerPacks = packs.map((p) => ({
      name: p.name,
      libraryId: library,
      groupUid:
        p.group === "default"
          ? "default"
          : lib.groups.find((g) => g.id === p.group)!.uid,
      coverEntryId: p.cover === undefined ? undefined : items[p.cover].entryId,
    }));
    let icon = bundle.icon;
    if (avatar) {
      icon = "avatar-" + crypto.randomUUID() + "." + avatar.extension;
      await invoke("save_uploaded_file", {
        filename: icon,
        fileData: Array.from(avatar.bytes),
        subdirectory: getProfileStorageSubdirectory(id),
      });
    }
    const main = portrait === undefined ? undefined : items[portrait];
    await store.saveProfileDraft({
      ...created,
      enabled: true,
      icon,
      avatarHistory: avatar ? [icon] : [],
      avatarSources: avatar?.source
        ? {
            [icon]: {
              library,
              entryId: items[avatar.source.index].entryId!,
              crop: avatar.source.crop,
            },
          }
        : {},
      stickerPacks,
      portraitEntryId: main?.entryId,
      portraitAsset: main?.name,
    });
    return id;
  } catch (error) {
    const reason = error instanceof BundleError ? `${error.message}。` : "";
    throw new BundleError(
      `${reason}导入中断，已保留新建副本及写入的素材，请检查后处理。`
    );
  }
}
