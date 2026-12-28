// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { AgentAsset, AssetGroup, ChatAgent } from "./types";
export const PUBLIC_LIBRARY = "public:";
export const profileLibrary = (id: string) => "profile:" + id;
export const isImageLibrary = (id: string) =>
  id === PUBLIC_LIBRARY || id.startsWith("profile:");
export function imageLibraryDirectory(id: string) {
  if (id === PUBLIC_LIBRARY) return "llm-chat/materials/public";
  if (!id.startsWith("profile:") || id.length <= 8) throw Error("请先选择图库");
  return "llm-chat/materials/profile-" + encodeURIComponent(id.slice(8));
}
export type AssetCatalog = Pick<
  ChatAgent,
  | "id"
  | "shortId"
  | "name"
  | "displayName"
  | "assets"
  | "assetGroups"
  | "presetMessages"
  | "repositoryRevision"
>;
export interface TrashItem {
  id: string;
  kind: "delete" | "replace" | "group";
  asset?: AgentAsset;
  group?: AssetGroup;
  groupUid?: string;
  members?: { entryId: string; destination: string }[];
  replacement?: string;
  versions?: Record<string, string>;
  attachments?: {
    messageId: string;
    index: number;
    assetId: string;
    after: string;
  }[];
}
export interface TrashBatch {
  id: string;
  library: string;
  name: string;
  actor: string;
  time: number;
  expires: number;
  items: TrashItem[];
}
export interface LibraryAddition {
  action: "add";
  name: string;
  group?: string;
  description?: string;
  renameOnConflict?: boolean;
  /** 档案还原时逐条新建，保留同内容图片各自的引用和分组。 */
  preserveEntry?: boolean;
}
export interface LibraryEdit {
  action:
    | "createGroup"
    | "deleteGroup"
    | "updateGroup"
    | "update"
    | "delete"
    | "move";
  group?: string;
  name?: string;
  description?: string;
  icon?: string;
  entryIds?: string[];
  replacementPath?: string;
}
export interface RestoreSelection {
  itemIds?: string[];
  group?: string;
  name?: string;
  replace?: boolean;
}
export const trashItemName = (i: TrashItem) =>
  i.asset?.id ?? i.group?.displayName ?? "素材";
export function batchReceipt(batch: TrashBatch) {
  return {
    batch_id: batch.id,
    library_id: batch.library,
    library_name: batch.name,
    count: batch.items.length,
    expires_at: batch.expires,
    items: batch.items.map((i) => ({
      item_id: i.id,
      name: trashItemName(i),
      group: i.asset?.group ?? "default",
      kind: i.kind,
    })),
  };
}
