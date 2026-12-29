// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { computed, ref, watchEffect } from "vue";
import type { Asset } from "@/types/asset-management";
import { createModuleLogger } from "@/utils/logger";
import { generateVideoThumbnail } from "@/utils/mediaThumbnailUtils";
import { assetManagerEngine } from "./useAssetManager";

const logger = createModuleLogger("AssetThumbnail");

/** 来源优先提供已有缩略图，缺少缩略图的视频则提供原始媒体地址。 */
export function useAssetThumbnail(
  getAsset: () => Asset,
  getSource: () => string | undefined | Promise<string>
) {
  const displayUrl = ref("");
  const loading = ref(false);
  const audioOnly = ref(false);
  const iconType = computed(() =>
    audioOnly.value ? "audio" : getAsset().type
  );
  const failedThumbnail = ref<string>();

  watchEffect(async (onCleanup) => {
    const asset = getAsset();
    const { id, type, thumbnailPath, importStatus } = asset;
    const retryVideo =
      type === "video" &&
      thumbnailPath &&
      failedThumbnail.value === thumbnailPath;
    const pending = importStatus === "pending" || importStatus === "importing";
    let active = true;
    onCleanup(() => {
      active = false;
    });
    displayUrl.value = "";
    audioOnly.value = false;
    loading.value = true;
    try {
      const source = retryVideo
        ? assetManagerEngine.getAssetUrl(asset)
        : getSource();
      // 导入状态切换时，同一个 Blob 地址保持挂载。
      const url = typeof source === "string" ? source : await source;
      if (!active || !url) return;
      if (type !== "video" || (thumbnailPath && !retryVideo && !pending)) {
        displayUrl.value = url;
        return;
      }
      const frame = await generateVideoThumbnail(url);
      if (!active) return;
      if (frame === null) {
        audioOnly.value = true;
        return;
      }
      displayUrl.value = frame;
      if (!pending) {
        assetManagerEngine.saveAssetThumbnail(id, frame).catch((error) => {
          logger.warn("保存视频缩略图失败", { error, assetId: id });
        });
      }
    } catch (error) {
      if (active) logger.warn("加载资产预览失败", { error, assetId: id });
    } finally {
      if (active) loading.value = false;
    }
  });

  function handleImageError() {
    displayUrl.value = "";
    // 旧版本可能为纯音频写入了空缩略图，回到原文件判断是否有画面。
    failedThumbnail.value = getAsset().thumbnailPath;
  }

  return { displayUrl, loading, iconType, handleImageError };
}
