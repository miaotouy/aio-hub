// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import { reactive, toRefs } from "vue";
import { isLocalAssetUrl } from "@/platform/modules/assets";
import { assetManagerEngine } from "@/composables/useAssetManager";
import type { GalleryTarget } from "@/tools/media-generator/composables/useGalleryAsset";
import type { Asset } from "@/types/asset-management";

import type { AudioItem } from "@/components/common/AudioPlayer.vue";

type ViewerTrack = AudioItem & { galleryItem?: GalleryTarget };

interface AudioViewerState {
  visible: boolean;
  galleryItem: GalleryTarget | undefined;
  src: string;
  title: string;
  poster: string;
  artist: string;
  playlist: ViewerTrack[];
  initialIndex: number;
}

// 全局单例状态
const state = reactive<AudioViewerState>({
  visible: false,
  galleryItem: undefined,
  src: "",
  title: "",
  poster: "",
  artist: "",
  playlist: [],
  initialIndex: 0,
});

/**
 * 音频预览服务
 */
export function useAudioViewer() {
  /**
   * 预览音频
   * @param source 音频源 (URL 字符串 或 Asset 对象)
   * @param options 额外选项
   */
  const previewAudio = async (
    source: string | Asset,
    options: {
      galleryItem?: GalleryTarget;
      title?: string;
      poster?: string;
      artist?: string;
    } = {}
  ) => {
    const item = await resolveAudioItem(source, options);
    if (!item) return;

    // 更新状态 (单曲模式)
    state.src = item.src;
    state.title = item.title || "音频预览";
    state.poster = item.poster || "";
    state.artist = item.artist || "";
    state.playlist = [item];
    state.initialIndex = 0;
    state.galleryItem = options.galleryItem;
    state.visible = true;
  };

  /**
   * 预览播放列表
   * @param playlist 列表数据
   * @param initialIndex 初始索引
   */
  const previewPlaylist = async (
    items: (string | Asset | AudioItem)[],
    initialIndex = 0
  ) => {
    try {
      const resolvedItems: ViewerTrack[] = [];
      for (const item of items) {
        if (typeof item === "object" && "src" in item && !("id" in item)) {
          // 已经是 AudioItem
          resolvedItems.push(item as AudioItem);
        } else {
          // 可能是 string 或 Asset
          const resolved = await resolveAudioItem(item as string | Asset);
          if (resolved)
            resolvedItems.push({
              ...resolved,
              galleryItem:
                typeof item === "object" &&
                "id" in item &&
                typeof item.id === "string"
                  ? { assetId: item.id }
                  : undefined,
            });
        }
      }

      if (resolvedItems.length === 0) return;

      const current = resolvedItems[initialIndex] || resolvedItems[0];
      state.src = current.src;
      state.title = current.title || "音频预览";
      state.poster = current.poster || "";
      state.artist = current.artist || "";
      state.playlist = resolvedItems;
      state.initialIndex = initialIndex;
      state.galleryItem = current.galleryItem;
      state.visible = true;
    } catch (error) {
      console.error("无法预览音频列表:", error);
    }
  };

  /**
   * 内部方法：将各种格式转换为 AudioItem
   */
  const resolveAudioItem = async (
    source: string | Asset,
    options: { title?: string; poster?: string; artist?: string } = {}
  ): Promise<AudioItem | null> => {
    let url = "";
    let title = options.title || "";
    let poster = options.poster || "";
    let artist = options.artist || "";

    try {
      if (typeof source === "string") {
        if (
          source.startsWith("http") ||
          source.startsWith("blob:") ||
          isLocalAssetUrl(source)
        ) {
          url = source;
        } else if (source.startsWith("appdata://")) {
          const relativePath = source.substring(10);
          const basePath = await assetManagerEngine.getAssetBasePath();
          url = assetManagerEngine.convertToAssetProtocol(
            relativePath,
            basePath
          );
          if (!title) title = relativePath.split("/").pop() || "音频";
        } else {
          const basePath = await assetManagerEngine.getAssetBasePath();
          url = assetManagerEngine.convertToAssetProtocol(source, basePath);
          if (!title) title = source.split("/").pop() || "音频";
        }
      } else {
        url = await assetManagerEngine.getAssetUrl(source);
        if (!title) title = source.name;
        if (!poster && source.thumbnailPath) {
          const basePath = await assetManagerEngine.getAssetBasePath();
          poster = assetManagerEngine.convertToAssetProtocol(
            source.thumbnailPath,
            basePath
          );
        }
      }
      return { src: url, title, poster, artist };
    } catch (error) {
      console.error("解析音频项失败:", error);
      return null;
    }
  };

  const close = () => {
    state.visible = false;
    // 稍微延迟清空 src，避免关闭动画时音频突然停止
    setTimeout(() => {
      if (!state.visible) {
        state.src = "";
      }
    }, 300);
  };

  return {
    ...toRefs(state),
    previewAudio,
    previewPlaylist,
    selectTrack(index: number) {
      state.galleryItem = state.playlist[index]?.galleryItem;
    },
    close,
  };
}
