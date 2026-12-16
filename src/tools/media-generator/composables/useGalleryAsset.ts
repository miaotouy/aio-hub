// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { computed, onScopeDispose, reactive, shallowRef, watch } from "vue";
import { ElMessageBox } from "element-plus";
import { listen } from "@/platform/native/events";
import { assetManagerEngine } from "@/composables/useAssetManager";
import { galleryAssets } from "@/services/backend-assets-client";
import type {
  Asset,
  AssetOrigin,
  GalleryModule,
} from "@/types/asset-management";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { createModuleLogger } from "@/utils/logger";
import { customMessage } from "@/utils/customMessage";

export interface GalleryTarget {
  assetId: string;
  source?: GalleryModule;
}
export const sourceNames: Record<GalleryModule, string> = {
  "media-generator": "模型生成",
  comfyui: "ComfyUI",
};
export function generatedSources(asset: Asset) {
  return (asset.origins ?? []).filter(
    (origin): origin is AssetOrigin & { sourceModule: GalleryModule } =>
      origin.type === "generated" &&
      (origin.sourceModule === "media-generator" ||
        origin.sourceModule === "comfyui")
  );
}
const logger = createModuleLogger("media-generator/gallery");
const errors = createModuleErrorHandler("media-generator/gallery");
const pending = reactive(new Set<string>());
const refreshers = new Set<(id: string, asset: Asset | null) => void>();
// 每个窗口共享订阅。只跟踪仍有卡片或查看器显示的 ID。
function createEntry() {
  return { asset: shallowRef<Asset | null>(), users: 0 };
}
const visible = new Map<string, ReturnType<typeof createEntry>>();
let listeners: Promise<(() => void) | void>[] | undefined;
function changed(id: string, asset: Asset | null) {
  const entry = visible.get(id);
  if (entry) entry.asset.value = asset;
  for (const refresh of refreshers) refresh(id, asset);
}
function subscribe() {
  listeners ??= [
    listen<Asset>("asset-updated", ({ payload }) =>
      changed(payload.id, payload)
    ),
    listen<Asset | { asset: Asset }>("asset-imported", ({ payload }) => {
      const asset = "asset" in payload ? payload.asset : payload;
      changed(asset.id, asset);
    }),
    listen<{ assetId: string }>("asset-deleted", ({ payload }) =>
      changed(payload.assetId, null)
    ),
  ].map((p) => p.catch((error) => logger.warn("订阅画廊更新失败", error)));
}
function release() {
  if (visible.size || refreshers.size) return;
  listeners?.forEach((p) => void p.then((stop) => stop?.()));
  listeners = undefined;
}
export function useGalleryChanges(
  refresh: (id: string, asset: Asset | null) => void
) {
  refreshers.add(refresh);
  subscribe();
  onScopeDispose(() => {
    refreshers.delete(refresh);
    release();
  });
}

export function useGalleryAsset(props: GalleryTarget & { current?: Asset }) {
  const current = shallowRef<ReturnType<typeof createEntry>>();
  watch(
    () => props.assetId,
    (id, _, cleanup) => {
      subscribe();
      const entry = visible.get(id) ?? createEntry();
      visible.set(id, entry);
      current.value = entry;
      entry.users++;
      if (entry.users === 1 && !props.current) {
        // 任务快照只提供 ID；读取期间收到的更新或删除优先。
        void assetManagerEngine
          .getAssetById(id)
          .then((asset) => {
            if (entry.asset.value === undefined) entry.asset.value = asset;
          })
          .catch((error) => logger.warn("读取选片状态失败", error));
      }
      cleanup(() => {
        entry.users--;
        if (!entry.users) visible.delete(id);
        release();
      });
    },
    { immediate: true }
  );
  watch(
    () => props.current,
    (asset) => {
      if (asset && current.value && asset.id === props.assetId)
        current.value.asset.value = asset;
    },
    { immediate: true }
  );
  const asset = computed(() => current.value?.asset.value);
  const busy = computed(() => pending.has(props.assetId));
  return { asset, busy };
}

export async function confirmGallery(
  message: string,
  title: string,
  confirmButtonText: string
) {
  try {
    await ElMessageBox.confirm(message, title, {
      confirmButtonText,
      cancelButtonText: "取消",
      type: "warning",
      lockScroll: false,
    });
    return true;
  } catch {
    return false;
  }
}
async function update(
  id: string,
  action: () => Promise<Asset | null | undefined>
) {
  if (pending.has(id)) return;
  pending.add(id);
  try {
    const asset = await action();
    if (asset !== undefined) changed(id, asset);
  } catch (error) {
    errors.error(error, "更新画廊失败，请刷新后重试");
  } finally {
    pending.delete(id);
  }
}
export function toggleFavorite(asset: Asset, source?: GalleryModule) {
  const id = asset.id;
  const favorite = !asset.favoritedAt;
  return update(id, async () => {
    const result = await galleryAssets.setFavorite(id, favorite, source);
    if (!result.requiresConfirmation) return result.asset;
    if (
      !(await confirmGallery(
        "收藏是这份文件最后的保留方式，取消收藏将同时删除文件。",
        "取消收藏并删除文件？",
        "取消收藏并删除"
      ))
    )
      return;
    return (await galleryAssets.setFavorite(id, false, source, true)).asset;
  });
}
export function setDiscarded(
  asset: Asset,
  source: GalleryModule,
  discarded: boolean
) {
  if (discarded && asset.favoritedAt) {
    customMessage.info("请先取消收藏，再弃用这份作品");
    return;
  }
  return update(asset.id, () =>
    galleryAssets.setDiscarded(asset.id, source, discarded)
  );
}
export function removeGallerySource(id: string, source: GalleryModule) {
  return update(id, async () => {
    if (
      !(await confirmGallery(
        `将移除「${sourceNames[source]}」的生成记录。文件若没有收藏或其他已登记的引用，也会一并删除。`,
        "从画廊移除？",
        "移除"
      ))
    )
      return;
    return galleryAssets.removeSource(id, source);
  });
}
