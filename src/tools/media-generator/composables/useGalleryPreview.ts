// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { useImageViewer } from "@/composables/useImageViewer";
import { useAudioViewer } from "@/composables/useAudioViewer";
import { useVideoViewer } from "@/composables/useVideoViewer";
import type { Asset, GalleryModule } from "@/types/asset-management";
import type { GalleryTarget } from "./useGalleryAsset";

export function useGalleryPreview() {
  const images = useImageViewer();
  const videos = useVideoViewer();
  const audio = useAudioViewer();

  function showImages(
    items: (GalleryTarget & { url: string })[],
    index: number
  ) {
    // 保持打开时的顺序；在查看器中弃用一项会改变下方画廊的列表。
    if (!items[index]) return;
    images.show(
      items.map((item) => item.url),
      index,
      {
        galleryItems: items.map(({ assetId, source }) => ({ assetId, source })),
      }
    );
  }
  function showMedia(asset: Asset, source?: GalleryModule) {
    const options = { galleryItem: { assetId: asset.id, source } };
    if (asset.type === "video") void videos.previewVideo(asset, options);
    if (asset.type === "audio") void audio.previewAudio(asset, options);
  }
  function showResults(
    items: { asset: Asset; url: string }[],
    index: number,
    source: GalleryModule = "media-generator"
  ) {
    const selected = items[index];
    if (!selected) return;
    if (selected.asset.type !== "image")
      return showMedia(selected.asset, source);
    showImages(
      items.map(({ asset, url }) => ({
        assetId: asset.id,
        url,
        source,
      })),
      index
    );
  }
  return { showImages, showResults, showMedia };
}
