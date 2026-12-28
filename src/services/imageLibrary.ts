// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import type { UserProfile } from "@/shared/user-profiles/types";
import type { ChatAgent, AgentAsset } from "@/shared/agents/types";
import { buildLibraryAssetRef } from "@/shared/agents/asset-refs";
import {
  imageLibraryDirectory,
  profileLibrary,
  PUBLIC_LIBRARY,
  type LibraryEdit,
  type LibraryAddition,
  type RestoreSelection,
  type TrashBatch,
} from "@/shared/agents/library";
import { AGENT_ASSET_TOOL } from "@/shared/runtime/agent-assets";
import { USER_PROFILES_CHANGED_EVENT } from "@/shared/runtime/user-profiles";
import { AGENTS_CHANGED_EVENT } from "@/shared/runtime/agents";
import { listen } from "@/platform/native/events";
import { convertFileSrc } from "@/platform/native/core";
import { join, basename } from "@/platform/native/path";
import { getAppConfigDir } from "@/utils/appPath";
import { backendToolsClient } from "./backend-tools-client";
import {
  executeAgentTask,
  withAssetSource,
} from "@/tools/agent-manager/services/agentPrivateAssetClient";
import type { JsonValue, ToolArguments } from "@/shared/runtime/tools";
import { shallowRef } from "vue";

export type Library = { kind: "public" } | { kind: "profile"; id: string };
export interface Material {
  path: string;
  src: string;
  name: string;
  group?: string;
  entryId?: string;
  handle?: string;
  description?: string;
  ref?: string;
}
export const imageFilters = [
  {
    name: "图片",
    extensions: ["png", "jpg", "jpeg", "webp", "gif", "avif", "bmp"],
  },
];
export const ownerId = (owner: Library) =>
  owner.kind === "public" ? PUBLIC_LIBRARY : profileLibrary(owner.id);
export const listLibraryOwners = () =>
  backendToolsClient.query<
    { id: string; name: string; displayName?: string; shortId?: string }[]
  >(AGENT_ASSET_TOOL, "library_list", {});
export const getLibraryCatalog = (id: string) =>
  backendToolsClient.query<ChatAgent | null>(
    AGENT_ASSET_TOOL,
    "image_library",
    { id }
  );
export async function listenImageLibraryChanges(cb: () => void) {
  const stop = await Promise.all(
    [USER_PROFILES_CHANGED_EVENT, AGENTS_CHANGED_EVENT].map((event) =>
      listen(event, cb)
    )
  );
  return () => stop.forEach((fn) => fn());
}
export async function getImageLibrary(owner: Library) {
  const id = ownerId(owner);
  const lib = await getLibraryCatalog(id);
  if (!lib) throw Error("图库已移除");
  const base = await join(await getAppConfigDir(), imageLibraryDirectory(id));
  const items = await Promise.all(
    (lib.assets ?? []).map(async (entry): Promise<Material> => {
      const path = await join(base, entry.path);
      return {
        path,
        src: convertFileSrc(path),
        name: entry.legacyFilename ?? entry.filename,
        entryId: entry.entryId,
        handle: entry.id,
        group: entry.group === "default" ? "" : entry.group,
        description: entry.description,
        ref: buildLibraryAssetRef(entry, lib, lib.shortId),
      };
    })
  );
  return {
    items,
    shortId: lib.shortId!,
    groups: (lib.assetGroups ?? []).map((g) => ({ ...g, uid: g.uid ?? g.id })),
  };
}
export async function listMaterials(owner: Library, name?: string) {
  const { items } = await getImageLibrary(owner);
  return name === undefined ? items : items.filter((i) => i.name === name);
}
type EditResult = {
  entry?: AgentAsset;
  ref?: string;
  trash?: { batch_id: string };
};
async function edit(
  owner: Library,
  change: LibraryEdit | LibraryAddition,
  source?: string | Blob,
  deleted = false
) {
  const args: ToolArguments = {
    id: ownerId(owner),
    change: JSON.parse(JSON.stringify(change)),
    deleted,
  };
  const submit = (extra: ToolArguments, discard?: () => Promise<void>) =>
    executeAgentTask<EditResult>(
      AGENT_ASSET_TOOL,
      "edit_library",
      { ...args, ...extra },
      discard
    );
  return source
    ? withAssetSource(source, (s, discard) =>
        submit({ source: { ...s } }, discard)
      )
    : submit({});
}
export async function editImageLibrary(
  owner: Library,
  { replacementPath, ...change }: LibraryEdit
) {
  return edit(owner, change, replacementPath);
}
export async function addMaterial(
  owner: Library,
  name: string,
  bytes: Uint8Array,
  group?: string,
  options?: Pick<
    LibraryAddition,
    "renameOnConflict" | "description" | "preserveEntry"
  >
): Promise<Material> {
  const { entry, ref } = await edit(
    owner,
    {
      action: "add",
      // 档案包携带的是图库名称。磁盘文件名由后台生成。
      name: options?.preserveEntry ? name : await basename(name),
      group,
      ...options,
    },
    new Blob([new Uint8Array(bytes)])
  );
  if (!entry) throw Error("未能取得已收藏图片");
  const path = await join(
    await getAppConfigDir(),
    imageLibraryDirectory(ownerId(owner)),
    entry.path
  );
  return {
    name: entry.legacyFilename ?? entry.filename,
    group: entry.group === "default" ? "" : entry.group,
    handle: entry.id,
    entryId: entry.entryId,
    path,
    src: convertFileSrc(path),
    ref,
  };
}
export async function removeMaterials(owner: Library, images: Material[]) {
  if (!images.length) return;
  if (images.some((i) => !i.entryId)) throw Error("请刷新素材后重试");
  return editImageLibrary(owner, {
    action: "delete",
    entryIds: images.map((i) => i.entryId!),
  });
}
export async function removeMaterial(owner: Library, path: string) {
  const image = (await listMaterials(owner)).find((i) => i.path === path);
  if (!image) throw Error("素材已切换，请刷新图库");
  await removeMaterials(owner, [image]);
}
export async function recycleDeletedProfileImages(
  id: string,
  images: Material[]
) {
  await edit(
    { kind: "profile", id },
    { action: "delete", entryIds: images.map((i) => i.entryId!) },
    undefined,
    true
  );
}
export async function importMaterials(
  owner: Library,
  paths: string[],
  group?: string
) {
  for (const path of paths)
    await edit(
      owner,
      { action: "add", name: await basename(path), group },
      path
    );
}
export async function resolveProfilePortrait(
  profile: Pick<UserProfile, "id" | "portraitAsset" | "portraitEntryId">
): Promise<Material | undefined> {
  if (!profile.portraitEntryId && !profile.portraitAsset) return;
  return (await listMaterials({ kind: "profile", id: profile.id })).find((m) =>
    profile.portraitEntryId
      ? m.entryId === profile.portraitEntryId
      : m.name === profile.portraitAsset
  );
}
export const trashView = shallowRef<{ library: string; batchId?: string }>();
export function openLibraryTrash(library: string, batchId?: string) {
  trashView.value = { library, batchId };
}
export const listTrash = (id?: string) =>
  backendToolsClient.query<TrashBatch[]>(
    AGENT_ASSET_TOOL,
    "library_trash",
    id ? { id } : {}
  );
export function processTrash(
  batch: Pick<TrashBatch, "id" | "library">,
  selection: RestoreSelection = {},
  purge = false
) {
  return executeAgentTask<{
    count: number;
    remaining: number;
    errors: { item_id: string; reason: string }[];
  }>(AGENT_ASSET_TOOL, "recover_library", {
    id: batch.library,
    batch_id: batch.id,
    selection: JSON.parse(JSON.stringify(selection)) as JsonValue,
    purge,
  });
}
