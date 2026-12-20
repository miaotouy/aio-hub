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

import { ref, type Ref } from "vue";
import type Viewer from "viewerjs";
import type { GalleryTarget } from "@/tools/media-generator/composables/useGalleryAsset";
import type { SheetOptions } from "./useStickerSheet";
import { acquireBlobUrl, releaseBlobUrl } from "@/utils/avatarImageCache";
import { createModuleLogger } from "@/utils/logger";
import { createModuleErrorHandler } from "@/utils/errorHandler";

const logger = createModuleLogger("useImageViewer");
const errorHandler = createModuleErrorHandler("useImageViewer");

type ImageViewerOptions = Viewer.Options & {
  stickerSheet?: SheetOptions;
  galleryItems?: GalleryTarget[];
};

export interface ImageViewerState {
  /** 当前显示的图片列表（处理后的 URL） */
  images: string[];
  /** 原始图片路径（用于释放 Blob） */
  originalImages: string[];
  /** 当前显示的图片索引 */
  currentIndex: number;
  /** 是否显示查看器 */
  visible: boolean;
  /** 自定义配置 */
  options?: Viewer.Options;
  stickerSheet?: ImageViewerOptions["stickerSheet"];
  galleryItems?: GalleryTarget[];
}

export interface UseImageViewerReturn {
  /** 图片查看器状态 */
  state: Ref<ImageViewerState>;
  /** 显示图片查看器 */
  show: (
    images: string | string[],
    index?: number,
    options?: ImageViewerOptions
  ) => void;
  /** 隐藏图片查看器 */
  hide: () => void;
  /** 显示下一张 */
  next: () => void;
  /** 显示上一张 */
  prev: () => void;
  /** 更新图片列表 */
  updateImages: (images: string[]) => void;
}

// 全局状态
const globalState = ref<ImageViewerState>({
  images: [],
  originalImages: [],
  currentIndex: 0,
  visible: false,
  options: undefined,
});

/**
 * 摘要化 URL 用于日志：避免把巨大的 data URL 完整打到日志里。
 * data URL / blob URL 都很长（可能 MB 级），完整输出既拖慢 logger
 * 又会让 logger 内部的 sanitize 链路过长, 触发 V8 栈溢出。
 */
function summarizeUrlForLog(url: string): string {
  if (!url) return "";
  // data:image/png;base64,XXXXX  -> 截取 mime 头与长度
  if (url.startsWith("data:")) {
    const commaIdx = url.indexOf(",");
    const head = commaIdx > 0 ? url.slice(0, commaIdx) : url.slice(0, 64);
    return `<data-url ${head}, length=${url.length}>`;
  }
  if (url.startsWith("asset://")) return "<local-asset>";
  if (url.startsWith("blob:")) {
    return `<blob-url, length=${url.length}>`;
  }
  // 普通 HTTP(S) / 本地路径, 短的话直接打
  if (url.length <= 256) return url;
  return `${url.slice(0, 128)}... [truncated, length=${url.length}]`;
}

function summarizeUrlListForLog(urls: string[]): string {
  if (!urls || urls.length === 0) return "[]";
  if (urls.length === 1) return summarizeUrlForLog(urls[0]);
  return `[${urls.length} items, first=${summarizeUrlForLog(urls[0])}]`;
}

/**
 * 图片查看器 Composable
 * 提供全局的图片查看功能
 *
 * @example
 * ```vue
 * <script setup>
 * import { useImageViewer } from '@/composables/useImageViewer'
 *
 * const imageViewer = useImageViewer()
 *
 * // 显示单张图片
 * imageViewer.show('https://example.com/image.jpg')
 *
 * // 显示图片列表
 * imageViewer.show([
 *   'https://example.com/image1.jpg',
 *   'https://example.com/image2.jpg'
 * ], 0) // 从第一张开始显示
 *
 * // 自定义配置
 * imageViewer.show(images, 0, {
 *   navbar: false,
 *   toolbar: false
 * })
 * </script>
 * ```
 */
export function useImageViewer(): UseImageViewerReturn {
  /**
   * 显示图片查看器
   * @param images 图片 URL 或图片 URL 数组
   * @param index 初始显示的图片索引，默认 0
   * @param options 自定义 Viewer.js 配置
   */
  const show = async (
    images: string | string[],
    index = 0,
    options?: ImageViewerOptions
  ) => {
    const { stickerSheet, galleryItems, ...viewerOptions } = options ?? {};
    const originalImageArray = Array.isArray(images) ? images : [images];
    // 关键: 不要把完整的 data URL 打进 logger — 它可能 MB 级,
    // 完整序列化会让 logger 内部的 sanitize 触发 V8 栈溢出。
    logger.debug(
      `显示图片查看器 (${originalImageArray.length} 张):`,
      summarizeUrlListForLog(originalImageArray)
    );

    // 预处理图片路径，将本地路径转换为 Blob URL
    const processedImages = await Promise.all(
      originalImageArray.map(async (src) => {
        const sanitizedSrc = src.trim().replace(/^"|"$/g, "").trim();
        if (
          sanitizedSrc.startsWith("appdata://") ||
          /^[A-Za-z]:[\\/]/.test(sanitizedSrc) ||
          sanitizedSrc.startsWith("\\\\")
        ) {
          logger.debug(`转换本地路径: ${sanitizedSrc}`);
          const blobUrl = await acquireBlobUrl(sanitizedSrc);
          if (blobUrl) {
            logger.debug(`路径 ${sanitizedSrc} 成功转换为 Blob URL`);
            return blobUrl;
          } else {
            errorHandler.handle(new Error("Conversion failed"), {
              userMessage: "路径转换为 Blob URL 失败",
              context: { path: sanitizedSrc },
              showToUser: false,
            });
            return src; // 转换失败，返回原始路径，让其自然裂开
          }
        }
        return src;
      })
    );

    logger.info(
      `处理后的图片列表 (${processedImages.length} 张):`,
      summarizeUrlListForLog(processedImages)
    );

    globalState.value = {
      images: processedImages,
      originalImages: originalImageArray, // 保存原始路径
      currentIndex: index,
      visible: true,
      options: options ? viewerOptions : undefined,
      stickerSheet,
      galleryItems,
    };
  };

  /**
   * 隐藏图片查看器
   */
  const hide = () => {
    globalState.value.visible = false;
    // 延迟清空数据，避免关闭动画时数据消失
    setTimeout(() => {
      if (!globalState.value.visible) {
        // 释放通过 acquireBlobUrl 获取的 Blob URL
        globalState.value.originalImages.forEach((src) => {
          if (
            src.startsWith("appdata://") ||
            /^[A-Za-z]:[\\/]/.test(src) ||
            src.startsWith("\\\\")
          ) {
            releaseBlobUrl(src);
          }
        });

        globalState.value.images = [];
        globalState.value.originalImages = [];
        globalState.value.currentIndex = 0;
        globalState.value.options = undefined;
        globalState.value.stickerSheet = undefined;
        globalState.value.galleryItems = undefined;
      }
    }, 300);
  };

  /**
   * 显示下一张图片
   */
  const next = () => {
    if (globalState.value.currentIndex < globalState.value.images.length - 1) {
      globalState.value.currentIndex++;
    }
  };

  /**
   * 显示上一张图片
   */
  const prev = () => {
    if (globalState.value.currentIndex > 0) {
      globalState.value.currentIndex--;
    }
  };

  /**
   * 更新图片列表
   * @param images 新的图片列表
   */
  const updateImages = (images: string[]) => {
    globalState.value.images = images;
    globalState.value.stickerSheet = undefined;
    globalState.value.galleryItems = undefined;
    // 确保当前索引在有效范围内
    if (globalState.value.currentIndex >= images.length) {
      globalState.value.currentIndex = Math.max(0, images.length - 1);
    }
  };

  return {
    state: globalState,
    show,
    hide,
    next,
    prev,
    updateImages,
  };
}
