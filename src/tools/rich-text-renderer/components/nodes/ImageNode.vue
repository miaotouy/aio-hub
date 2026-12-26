<!--
  Copyright 2025-2026 miaotouy(Github@miaotouy)

  Licensed under the Apache License, Version 2.0 (the "License");
  you may not use this file except in compliance with the License.
  You may obtain a copy of the License at

      http://www.apache.org/licenses/LICENSE-2.0

  Unless required by applicable law or agreed to in writing, software
  distributed under the License is distributed on an "AS IS" BASIS,
  WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
  See the License for the specific language governing permissions and
  limitations under the License.
-->

<template>
  <div
    class="image-container"
    :data-node-id="nodeId"
    :data-node-status="$attrs['data-node-status']"
    @mouseenter="isHovered = true"
    @mouseleave="isHovered = false"
  >
    <div v-if="isLoading" class="loading-placeholder">
      <div class="spinner"></div>
    </div>
    <div
      v-else-if="hasError"
      class="error-placeholder"
      :style="{ background: MISSING_IMAGE_PLACEHOLDER_BACKGROUND }"
    >
      <span class="error-placeholder__title">⚠️ 加载失败</span>
      <span
        class="error-placeholder__resource"
        :title="src"
        data-testid="image-error-resource"
      >
        {{ displayResourceName }}
      </span>
    </div>
    <template v-else>
      <img
        :src="resolvedSrc"
        :alt="alt || ''"
        :title="title || undefined"
        class="markdown-image"
        referrerpolicy="no-referrer"
        @error="handleImageError"
        @click="
          !($event.currentTarget as Element).closest('a[href]') &&
          handlePreview()
        "
      />

      <!-- 悬停操作栏 -->
      <transition name="fade">
        <div v-show="isHovered" class="image-toolbar">
          <div
            class="toolbar-item"
            @click.stop="handlePreview"
            title="放大查看"
          >
            <ZoomIn :size="16" />
          </div>
          <div class="toolbar-item" @click.stop="handleCopy" title="复制图片">
            <Copy v-if="!isCopying" :size="16" />
            <Check v-else :size="16" class="success-icon" />
          </div>
          <div
            class="toolbar-item"
            @click.stop="handleDownload"
            title="下载图片"
          >
            <Download :size="16" />
          </div>
        </div>
      </transition>
    </template>
  </div>
</template>

<script setup lang="ts">
import { useAgentAssetContext } from "@/tools/agent-manager/composables/useAgentAssetContext";
import { getBrowserClipboard } from "@/platform/browser";

import {
  ref,
  watch,
  computed,
  inject,
  onBeforeUnmount,
  type ComputedRef,
} from "vue";
import { assetManagerEngine } from "@/composables/useAssetManager";
import { useImageViewer } from "@/composables/useImageViewer";
import { ZoomIn, Copy, Download, Check } from "lucide-vue-next";
import {
  RICH_TEXT_CONTEXT_KEY,
  type RichTextContext,
} from "../../../../shared/rich-text/types";
import { customMessage } from "@/utils/customMessage";
import {
  MISSING_IMAGE_PLACEHOLDER_BACKGROUND,
  resolveAgentAssetUrlSync,
} from "@/tools/agent-manager/utils/agentAssetUtils";
import type { ChatAgent } from "@/shared/agents/types";
import {
  correctedRelativeAssetRef,
  isAssetReference,
} from "@/shared/agents/asset-refs";
import {
  messageResourcesKey,
  isResourceMedia,
  isHostAsset,
} from "../../utils/messageResources";
import { resolveLocalPath } from "../../utils/path-utils";
import { resolveResourceLabel } from "../../utils/resourceLabel";
import { fixVcpEmoticonUrl } from "@/tools/vcp-connector/utils/emoticonFixer";

const props = defineProps<{
  nodeId: string;
  src: string;
  alt?: string;
  title?: string;
}>();

// 注入上下文
const resources = inject(messageResourcesKey, undefined);
const context = inject<RichTextContext | null>(RICH_TEXT_CONTEXT_KEY, null);
// 注入当前 Agent（由 MessageContent 提供，用于解析 agent-asset:// URL）
const { libraries: assetLibraries } = useAgentAssetContext();
const assetBindings = inject<ComputedRef<
  import("@/shared/agents/asset-bindings").AgentAssetBindings | undefined
> | null>("messageAssetBindings", null);
const currentAgent = inject<ComputedRef<ChatAgent | undefined> | null>(
  "currentAgent",
  null
);
const imageViewer = useImageViewer();

const resolvedSrc = ref("");
const isLoading = ref(true);
const hasError = ref(false);
const isRetrying = ref(false);
const isHovered = ref(false);
const isCopying = ref(false);
const vcpFixAttempted = ref(false);
let basePath: string | null = null;
let ownedObjectUrl: string | null = null;
let currentAbortController: AbortController | null = null;

/**
 * 加载失败时展示的资源标识：智能体资产使用请求文件名，其他图片优先 alt，
 * 便于在占位中直接看到尝试请求的资源名。
 */
const displayResourceName = computed(() => {
  const corrected = correctedRelativeAssetRef(props.src);
  if (corrected) return `试试 ${corrected}`;
  return resolveResourceLabel(
    props.src,
    isAssetReference(props.src) ? "" : props.alt
  );
});

const releaseOwnedObjectUrl = () => {
  if (ownedObjectUrl) {
    URL.revokeObjectURL(ownedObjectUrl);
    ownedObjectUrl = null;
  }
};

const resolveUrl = async () => {
  if (!isActive) return;

  currentAbortController?.abort();
  currentAbortController = null;
  releaseOwnedObjectUrl();

  isLoading.value = true;
  hasError.value = false;

  const original = props.src;
  try {
    let src = original;
    if (resources && isResourceMedia(src)) {
      const url = await resources.mediaUrl(src);
      if (isActive && src === props.src) resolvedSrc.value = url;
      return;
    }

    // 1. 优先尝试 Agent 资产解析 (Chat 专用)
    if (context?.resolveAsset) {
      src = context.resolveAsset(props.src);
    } else if (isAssetReference(src)) {
      // 降级使用同步解析（依赖缓存）
      const agent = currentAgent?.value;
      if (agent) {
        src = resolveAgentAssetUrlSync(
          src,
          agent,
          assetBindings?.value,
          assetLibraries.value
        );
      } else {
        console.warn(
          `[ImageNode] No agent context or resolveAsset hook for asset URL: ${src}`
        );
      }
    }

    // 资产解析后仍保留协议前缀，说明资源缺失；直接展示资源名，避免无效请求。
    if (isAssetReference(src)) {
      hasError.value = true;
      return;
    }

    // 2. 针对 VCP 表情包进行 URL 预修复 (防止触发封禁)
    src = fixVcpEmoticonUrl(src);

    // 3. 处理特殊协议或本地路径
    if (src.startsWith("appdata://")) {
      if (!basePath) {
        basePath = await assetManagerEngine.getAssetBasePath();
      }
      const assetPath = props.src.substring("appdata://".length);
      resolvedSrc.value = assetManagerEngine.convertToAssetProtocol(
        assetPath,
        basePath
      );
    } else if (props.src.startsWith("//")) {
      // 协议相对 URL (如 //example.com/image.png)
      // 默认使用 https
      resolvedSrc.value = `https:${props.src}`;
    } else {
      // 处理本地路径转换
      resolvedSrc.value = resolveLocalPath(src);
    }
  } catch (error) {
    if (isActive && original === props.src) {
      console.error(
        `[ImageNode] Failed to resolve image source: ${props.src}`,
        error
      );
      hasError.value = true;
    }
  } finally {
    if (isActive && original === props.src) {
      isLoading.value = false;
    }
  }
};

/**
 * 处理图片加载失败：尝试使用 fetch 代理（绕过 Referer 限制）
 */
const handleImageError = async () => {
  if (!isActive) return;

  // === 新增：VCP 表情包 URL 修复 ===
  // 如果 URL 含"表情包"字样且尚未尝试修复，先走 resolveAsset 修复路径
  if (
    (!vcpFixAttempted.value &&
      resolvedSrc.value.includes("%E8%A1%A8%E6%83%85%E5%8C%85")) || // URL 编码的"表情包"
    resolvedSrc.value.includes("表情包")
  ) {
    vcpFixAttempted.value = true; // 标记已尝试，防止死循环
    if (context?.resolveAsset) {
      const fixed = context.resolveAsset(resolvedSrc.value);
      if (fixed !== resolvedSrc.value) {
        resolvedSrc.value = fixed;
        isLoading.value = false;
        return; // 让 <img> 用新 URL 重试，如果还失败会再进来但 vcpFixAttempted 已为 true
      }
    }
  }

  // === 原有逻辑 ===
  // 只有 http/https 链接且未重试过才尝试
  if (
    isRetrying.value ||
    isHostAsset(resolvedSrc.value) ||
    !resolvedSrc.value.startsWith("http")
  ) {
    hasError.value = true;
    return;
  }

  isRetrying.value = true;
  isLoading.value = true;

  const abortController = new AbortController();
  currentAbortController = abortController;

  try {
    // 使用 fetch 获取图片，显式设置不带 referrer 并伪装 User-Agent
    const response = await fetch(resolvedSrc.value, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
      },
      referrer: "",
      referrerPolicy: "no-referrer",
      credentials: "omit",
      mode: "cors",
      signal: abortController.signal,
    });

    if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);

    const blob = await response.blob();
    // 检查是否真的是图片
    if (!blob.type.startsWith("image/")) throw new Error("Not an image");

    const objectUrl = URL.createObjectURL(blob);
    if (!isActive) {
      URL.revokeObjectURL(objectUrl);
      return;
    }

    // 释放旧的 URL（仅释放本组件创建的 blob URL，避免误撤销外部传入资源）
    releaseOwnedObjectUrl();
    ownedObjectUrl = objectUrl;
    resolvedSrc.value = objectUrl;
    hasError.value = false;
  } catch (error) {
    if (!abortController.signal.aborted && isActive) {
      console.warn(`[ImageNode] Proxy fetch failed for ${props.src}:`, error);
      hasError.value = true;
    }
  } finally {
    if (currentAbortController === abortController) {
      currentAbortController = null;
    }
    if (isActive) {
      isLoading.value = false;
    }
  }
};
// 同步解析依赖只读索引投影；加载完成和凭证更新会重新解析已有图片。
let lastSrc = "";
let isActive = true; // 组件激活状态

watch(
  () => fixVcpEmoticonUrl(props.src),
  (newSrc) => {
    if (!isActive) return; // 组件已停用，跳过
    if (newSrc !== lastSrc) {
      lastSrc = newSrc;
      vcpFixAttempted.value = false; // 新 src 时重置修复标记
      isRetrying.value = false; // 同时重置重试标记
      resolveUrl();
    }
  },
  { immediate: true }
);

// Agent 上下文变化时重新解析（仅针对 agent-asset:// 协议）
watch(
  () => [currentAgent?.value, assetBindings?.value, assetLibraries.value],
  () => {
    if (!isActive) return; // 组件已停用，跳过
    if (isAssetReference(props.src)) {
      resolveUrl();
    }
  }
);

// 监听降级模式：如果检测到降级，停止所有异步操作
if (context?.images) {
  watch(
    () => context.images.value,
    (images) => {
      // 如果图片列表被清空，说明可能进入降级模式
      if (images.length === 0 && lastSrc) {
        isActive = false; // 停用组件
      }
    }
  );
}

// === 功能实现 ===

/**
 * 辅助函数：将路径转换为可预览的 URL
 */
const convertToPreviewUrl = async (src: string): Promise<string> => {
  if (resources && isResourceMedia(src))
    return resources.mediaUrl(src).catch(() => "");
  let finalSrc = src;

  // 1. 处理 Agent 资产
  if (isAssetReference(finalSrc)) {
    if (context?.resolveAsset) {
      finalSrc = context.resolveAsset(finalSrc);
    } else {
      const agent = currentAgent?.value;
      if (agent) {
        finalSrc = resolveAgentAssetUrlSync(
          finalSrc,
          agent,
          assetBindings?.value,
          assetLibraries.value
        );
      }
    }
  }

  // 2. 处理特殊协议
  if (finalSrc.startsWith("appdata://")) {
    if (!basePath) {
      basePath = await assetManagerEngine.getAssetBasePath();
    }
    const assetPath = finalSrc.substring("appdata://".length);
    return assetManagerEngine.convertToAssetProtocol(assetPath, basePath);
  } else if (finalSrc.startsWith("//")) {
    return `https:${finalSrc}`;
  }

  // 3. 处理本地路径
  return resolveLocalPath(finalSrc);
};

/**
 * 预览图片
 * 性能优化：只转换当前图片，避免在大量图片场景下卡顿
 */
const handlePreview = async () => {
  // 1. 转换当前图片 URL
  const currentUrl = resolvedSrc.value;
  if (!currentUrl) return;

  if (!context || !context.images.value.length) {
    // 如果没有上下文，仅预览当前图片
    imageViewer.show(currentUrl);
    return;
  }

  // 2. 性能优化：限制图片数量
  const allImages = context.images.value;
  const MAX_PREVIEW_IMAGES = 10000; // 最多预览图片数量

  if (allImages.length > MAX_PREVIEW_IMAGES) {
    // 图片过多时，只预览当前图片
    imageViewer.show(currentUrl);
    return;
  }

  // 3. 转换上下文中的所有图片 URL（限制数量后）
  const convertedImages = await Promise.all(
    allImages.map((src) =>
      src === props.src ? currentUrl : convertToPreviewUrl(src)
    )
  );

  // 4. 查找当前图片在转换后列表中的索引
  const index = allImages.indexOf(props.src);

  if (index !== -1) {
    imageViewer.show(
      convertedImages.filter(Boolean),
      convertedImages.slice(0, index).filter(Boolean).length
    );
  } else {
    // 兜底：如果没找到，就把当前图片加到最后
    const ready = convertedImages.filter(Boolean);
    imageViewer.show([...ready, currentUrl], ready.length);
  }
};

/**
 * 复制图片到剪贴板
 */
const handleCopy = async () => {
  if (isCopying.value) return;
  isCopying.value = true;

  try {
    // 获取图片 Blob
    const response = await fetch(resolvedSrc.value);
    const blob = await response.blob();

    // 写入剪贴板
    await getBrowserClipboard().write([
      new ClipboardItem({
        [blob.type]: blob,
      }),
    ]);

    customMessage.success("图片已复制到剪贴板");

    // 恢复图标状态
    setTimeout(() => {
      isCopying.value = false;
    }, 2000);
  } catch (error) {
    console.error("复制图片失败:", error);
    customMessage.error("复制图片失败");
    isCopying.value = false;
  }
};

/**
 * 下载图片
 */
const handleDownload = async () => {
  try {
    const response = await fetch(resolvedSrc.value);
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);

    const a = document.createElement("a");
    a.href = url;
    // 尝试从 alt 或 src 中获取文件名，默认为 image.png
    let filename = props.alt || "image";
    if (!filename.includes(".")) {
      const type = blob.type.split("/")[1] || "png";
      filename += `.${type}`;
    }
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  } catch (error) {
    console.error("下载图片失败:", error);
    customMessage.error("下载图片失败");
  }
};

onBeforeUnmount(() => {
  isActive = false;
  currentAbortController?.abort();
  currentAbortController = null;
  releaseOwnedObjectUrl();
});
</script>

<style scoped>
.image-container {
  position: relative;
  display: inline-block;
  vertical-align: middle;
  max-width: min(100%, var(--rich-text-image-max-width, 100%));
  line-height: 0; /* 避免图片下方出现额外空隙 */
  user-select: none; /* 防止选中图片 */
}

.markdown-image {
  margin-left: -4px;
  max-width: 100%;
  height: auto;
  border-radius: 4px;
  cursor: zoom-in;
  transition: filter 0.2s;
}

.image-container:hover .markdown-image {
  filter: brightness(0.95);
}

/* 悬停工具栏 */
.image-toolbar {
  position: absolute;
  top: 8px;
  right: 8px;
  display: flex;
  gap: 4px;
  background-color: var(--card-bg);
  backdrop-filter: blur(var(--ui-blur));
  padding: 4px;
  border-radius: 6px;
  z-index: 10;
}

.toolbar-item {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  color: var(--text-color-regular);
  cursor: pointer;
  border-radius: 4px;
  transition: all 0.2s;
}

.toolbar-item:hover {
  background-color: var(--el-fill-color);
  color: var(--text-color-primary);
}

.success-icon {
  color: var(--el-color-success);
}

.loading-placeholder,
.error-placeholder {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 50px; /* 最小高度，避免加载时闪烁 */
  width: 100%;
  box-sizing: border-box;
  padding: 16px;
  background-color: var(--rich-text-image-placeholder-bg, var(--container-bg));
  border: 1px dashed
    var(--rich-text-image-placeholder-border, var(--border-color));
  border-radius: 4px;
  color: var(--rich-text-image-placeholder-color, var(--text-color-light));
  font-size: 14px;
}

.error-placeholder {
  flex-direction: column;
  gap: 4px;
  line-height: 1.4;
  text-align: center;
}

.error-placeholder__title,
.error-placeholder__resource {
  padding: 2px 4px;
  border-radius: 2px;
  background: var(--rich-text-image-placeholder-bg, var(--container-bg));
}

.error-placeholder__resource {
  max-width: 100%;
  overflow: hidden;
  color: var(
    --rich-text-image-placeholder-resource-color,
    var(--text-color-light)
  );
  font-size: 12px;
  box-sizing: border-box;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.spinner {
  width: 24px;
  height: 24px;
  border: 3px solid var(--border-color);
  border-top-color: var(--primary-color);
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

/* 动画 */
.fade-enter-active,
.fade-leave-active {
  transition: opacity 0.2s ease;
}

.fade-enter-from,
.fade-leave-to {
  opacity: 0;
}
</style>
