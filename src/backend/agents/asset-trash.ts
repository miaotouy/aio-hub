// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { containedApplicationPath } from "../../background-runtime/host/application-files";
import {
  imageLibraryDirectory,
  isImageLibrary,
  trashItemName,
  type AssetCatalog,
  type TrashBatch,
  type TrashItem,
  type RestoreSelection,
} from "../../shared/agents/library";
import {
  agentResourceReferences,
  agentResourceKey,
} from "../../shared/agents/resource-references";
import { effectiveAssetGroup } from "../../shared/agents/asset-refs";
import { isEntityId } from "../../shared/runtime/entity-id";

export function groupIdentities(after: AssetCatalog, before?: AssetCatalog) {
  for (const group of after.assetGroups ?? []) {
    group.uid ??=
      before?.assetGroups?.find((g) => g.id === group.id)?.uid ??
      (before ? randomUUID() : "legacy-" + group.id);
  }
}
export async function libraryFile(root: string, id: string, relative: string) {
  const image = isImageLibrary(id);
  if (
    image
      ? relative.includes("/") ||
        !/\.(png|jpe?g|webp|avif|bmp|gif)$/i.test(relative)
      : !isEntityId(id) || !relative.startsWith("assets/")
  )
    throw Error("素材路径无效");
  const base = await containedApplicationPath(
    root,
    image ? imageLibraryDirectory(id) : "agent-manager/agents/" + id
  );
  return containedApplicationPath(base, relative);
}
async function stamp(file: string) {
  const stat = await fs.lstat(file, { bigint: true });
  if (!stat.isFile() || stat.isSymbolicLink())
    throw Error("请选择普通素材文件");
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs].join(":");
}
export function trashPaths(item: TrashItem) {
  return [
    item.asset?.path,
    item.asset?.thumbnailPath,
    item.group?.icon?.startsWith("assets/") ? item.group.icon : undefined,
  ].filter((s): s is string => !!s);
}
export async function captureTrash(
  root: string,
  previous: AssetCatalog,
  current: AssetCatalog,
  actor = "我"
) {
  const items: TrashItem[] = [];
  const nextAssets = new Map(current.assets?.map((a) => [a.entryId, a]));
  const nextGroups = new Set(current.assetGroups?.map((g) => g.uid));
  for (const old of previous.assets ?? []) {
    const next = nextAssets.get(old.entryId);
    if (next?.path === old.path) continue;
    const item: TrashItem = {
      kind: next ? "replace" : "delete",
      id: randomUUID(),
      asset: old,
      groupUid: previous.assetGroups?.find((g) => g.id === old.group)?.uid,
      replacement: next?.path,
    };
    if (!next)
      for (const message of previous.presetMessages ?? []) {
        if (!message.presetAttachments?.length) continue;
        const saved = current.presetMessages?.find((m) => m.id === message.id);
        if (
          !saved ||
          saved.presetAttachments?.some(
            (a) => !a.binding && a.assetId === old.id
          )
        )
          continue;
        message.presetAttachments.forEach((a, index) => {
          if (!a.binding && a.assetId === old.id)
            (item.attachments ??= []).push({
              messageId: message.id,
              index,
              assetId: old.id,
              after: JSON.stringify(saved.presetAttachments ?? []),
            });
        });
      }
    items.push(item);
  }
  for (const group of previous.assetGroups ?? []) {
    if (nextGroups.has(group.uid)) continue;
    const members = (previous.assets ?? [])
      .filter(
        (a) => a.group === group.id && a.entryId && nextAssets.has(a.entryId)
      )
      .map((a) => ({
        entryId: a.entryId!,
        destination: effectiveAssetGroup(nextAssets.get(a.entryId!)!, current),
      }));
    items.push({ id: randomUUID(), kind: "group", group, members });
  }
  if (!items.length) return;
  for (const item of items) {
    for (const relative of trashPaths(item)) {
      try {
        (item.versions ??= {})[relative] = await stamp(
          await libraryFile(root, current.id, relative)
        );
      } catch {
        /* Missing or external bytes are never a cleanup candidate. */
      }
    }
  }
  const time = Date.now();
  return {
    id: randomUUID(),
    library: current.id,
    name: previous.displayName || previous.name,
    actor,
    time,
    expires: time + 30 * 86400000,
    items,
  } satisfies TrashBatch;
}

export async function recoverBatch(
  root: string,
  library: AssetCatalog,
  batch: TrashBatch,
  selection: RestoreSelection,
  purge?: (file: string) => Promise<void>,
  others: TrashBatch[] = []
) {
  const selected = new Set(selection.itemIds ?? batch.items.map((i) => i.id));
  const errors: { item_id: string; reason: string }[] = [];
  const kept: TrashItem[] = [];
  const paths = new Set<string>();
  const key = agentResourceKey(library.id);
  if (purge) {
    for (const { value } of agentResourceReferences(library))
      paths.add(key(value));
    for (const b of [...others, batch])
      for (const item of b.items)
        if (b.id !== batch.id || !selected.has(item.id))
          for (const p of trashPaths(item)) paths.add(key(p));
  }
  let count = 0;
  const attachments = new Map(
    (library.presetMessages ?? []).map((m) => [
      m.id,
      JSON.stringify(m.presetAttachments ?? []),
    ])
  );
  const restoredLinks: { messageId: string; index: number; assetId: string }[] =
    [];
  const assets = (library.assets ??= []),
    groups = (library.assetGroups ??= []);
  const conflicts = (name: string, group: string, except?: string) =>
    assets.some(
      (a) =>
        a.entryId !== except &&
        a.id === name &&
        (isImageLibrary(library.id)
          ? effectiveAssetGroup(a, library) === group
          : true)
    );
  // A group and its entries may have been deleted by the same editor save.
  for (const item of [...batch.items].sort(
    (a, b) => Number(!!b.group) - Number(!!a.group)
  )) {
    if (!selected.has(item.id)) {
      kept.push(item);
      continue;
    }
    try {
      if (purge) {
        for (const [path, version] of Object.entries(item.versions ?? {})) {
          if (paths.has(key(path))) continue;
          const file = await libraryFile(root, library.id, path);
          const now = await stamp(file).catch((e: NodeJS.ErrnoException) => {
            if (e.code !== "ENOENT") throw e;
          });
          if (now && now !== version) {
            errors.push({
              item_id: item.id,
              reason: "已移除失效记录，外部更改的文件保留在原处",
            });
            continue;
          }
          if (now) await purge(file);
          paths.add(key(path));
        }
      } else if (item.group) {
        const group = item.group;
        if (groups.some((g) => g.id === group.id || g.uid === group.uid))
          throw Error("分组已存在，请先整理同名分组");
        const members =
          item.members?.filter((m) =>
            assets.some(
              (a) =>
                a.entryId === m.entryId &&
                effectiveAssetGroup(a, library) === m.destination
            )
          ) ?? [];
        groups.splice(group.sortOrder ?? groups.length, 0, group);
        for (const a of assets)
          if (members.some((m) => m.entryId === a.entryId)) a.group = group.id;
      } else if (item.asset) {
        const old = item.asset;
        const file = await libraryFile(root, library.id, old.path);
        if ((await stamp(file).catch(() => null)) !== item.versions?.[old.path])
          throw Error("原文件缺失或已更改，请核对原图");
        const current = assets.find((a) => a.entryId === old.entryId);
        if (item.kind === "replace") {
          if (!current) throw Error("请先恢复已删除的条目");
          if (current.path !== item.replacement && !selection.replace)
            throw Error("图片已再次更换，请对比后确认");
          for (const field of [
            "path",
            "filename",
            "size",
            "mimeType",
            "sha256",
            "thumbnailPath",
            "collectedAt",
            "collectionSource",
            "type",
          ] as const) {
            if (old[field] === undefined) delete current[field];
            else Object.assign(current, { [field]: old[field] });
          }
        } else {
          const target =
            selection.group ??
            (item.groupUid
              ? groups.find((g) => g.uid === item.groupUid)?.id
              : (old.group ?? "default"));
          if (
            !target ||
            (target !== "default" && !groups.some((g) => g.id === target))
          )
            throw Error("原分组已移除，请选择分组");
          const name = selection.name?.trim() || old.id;
          if (current || conflicts(name, target))
            throw Error("已有同名素材，请改名或更换分组");
          assets.push({ ...old, id: name, group: target });
          for (const link of item.attachments ?? []) {
            const message = library.presetMessages?.find(
              (m) => m.id === link.messageId
            );
            if (!message || attachments.get(link.messageId) !== link.after) {
              errors.push({
                item_id: item.id,
                reason: "素材已恢复，预设有新编辑，请重新选择附件",
              });
              continue;
            }
            restoredLinks.push({ ...link, assetId: name });
          }
        }
      }
      count++;
    } catch (e) {
      kept.push(item);
      errors.push({
        item_id: item.id,
        reason:
          trashItemName(item) +
          "：" +
          (e instanceof Error ? e.message : "请重试"),
      });
    }
  }
  // Partial restores keep original positions relative to both restored and pending attachments.
  const pending = kept.flatMap((i) => i.attachments ?? []);
  for (const link of restoredLinks.sort((a, b) => a.index - b.index)) {
    const message = library.presetMessages!.find(
      (m) => m.id === link.messageId
    )!;
    const missing = pending.filter(
      (p) => p.messageId === link.messageId && p.index < link.index
    ).length;
    (message.presetAttachments ??= []).splice(link.index - missing, 0, {
      assetId: link.assetId,
    });
  }
  for (const link of pending) {
    const message = library.presetMessages?.find(
      (m) => m.id === link.messageId
    );
    if (message && attachments.get(link.messageId) === link.after)
      link.after = JSON.stringify(message.presetAttachments ?? []);
  }
  batch.items = kept;
  return { count, remaining: kept.length, errors };
}
