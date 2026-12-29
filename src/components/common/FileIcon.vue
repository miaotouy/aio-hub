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
  <DynamicIcon
    :src="iconSrc"
    :alt="fileName"
    :style="containerStyle"
    v-bind="$attrs"
  />
</template>

<script setup lang="ts">
import { computed } from "vue";
import type { AssetType } from "@/types/asset-management";
import { getIconForFilePath } from "vscode-material-icons";
import DynamicIcon from "./DynamicIcon.vue";

interface Props {
  /** 文件名（用于根据扩展名判断图标） */
  fileName?: string;
  /** 文件类型 */
  fileType?: AssetType;
  /** 图标大小（默认 24） */
  size?: number | string;
}

const props = withDefaults(defineProps<Props>(), {
  size: 24,
});

/**
 * 容器样式
 */
const containerStyle = computed(() => ({
  width: typeof props.size === "number" ? `${props.size}px` : props.size,
  height: typeof props.size === "number" ? `${props.size}px` : props.size,
  flexShrink: 0,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
}));

/**
 * 计算最终使用的图标路径
 */
const iconSrc = computed(() => {
  // 同一容器可能只有音轨，优先使用已识别的媒体类型。
  if (
    props.fileName &&
    props.fileType !== "audio" &&
    props.fileType !== "video"
  ) {
    // NumPy 的 .npz 是包含多个数组文件的 ZIP 归档。
    const iconName = /\.npz$/i.test(props.fileName)
      ? "zip"
      : getIconForFilePath(props.fileName);
    if (iconName) {
      return new URL(
        `../../../node_modules/vscode-material-icons/generated/icons/${iconName}.svg`,
        import.meta.url
      ).href;
    }
  }

  // 使用文件类型的 fallback
  let fallbackIcon = "document";
  if (props.fileType) {
    switch (props.fileType) {
      case "image":
        fallbackIcon = "image";
        break;
      case "video":
        fallbackIcon = "video";
        break;
      case "audio":
        fallbackIcon = "audio";
        break;
      case "document":
        fallbackIcon = "document";
        break;
    }
  }

  return new URL(
    `../../../node_modules/vscode-material-icons/generated/icons/${fallbackIcon}.svg`,
    import.meta.url
  ).href;
});
</script>

<style scoped>
/* 确保图标正常显示 */
:deep(svg) {
  display: block;
  width: 100%;
  height: 100%;
}
</style>
