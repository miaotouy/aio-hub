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
  <div class="left-panel">
    <InfoCard title="图片预览" class="preview-card">
      <template #headerExtra>
        <div v-if="previewSrc" class="preview-actions">
          <div v-if="isLoading" class="header-loading">
            <Loader2 class="spinner-small" />
            <el-text type="primary" size="small">正在解析...</el-text>
          </div>
          <el-text v-else type="info" size="small">拖放或粘贴以替换</el-text>
          <el-button
            :icon="MessageSquare"
            size="small"
            type="primary"
            @click.stop="$emit('sendToChat')"
          >
            发送到聊天
          </el-button>
          <el-button
            :icon="FolderOpened"
            size="small"
            @click.stop="$emit('openPicker')"
          >
            替换
          </el-button>
          <el-button :icon="Delete" size="small" @click.stop="$emit('clear')">
            清除
          </el-button>
        </div>
      </template>
      <div
        ref="dropAreaRef"
        class="image-preview-area"
        :class="{ highlight: isDraggingOver }"
      >
        <div v-if="!previewSrc" class="upload-prompt">
          <el-icon :size="64"><Upload /></el-icon>
          <p>拖放图片到此处，或粘贴图片</p>
          <el-button type="primary" @click.stop="$emit('openPicker')">
            <el-icon><FolderOpened /></el-icon>
            选择图片
          </el-button>
        </div>

        <template v-else>
          <img :src="previewSrc" class="preview-image" />
        </template>
      </div>
    </InfoCard>
  </div>
</template>

<script setup lang="ts">
import { ref } from "vue";
import { ElButton, ElIcon, ElText } from "element-plus";
import {
  Delete,
  Upload,
  FolderOpen as FolderOpened,
  MessageSquare,
  Loader2,
} from "lucide-vue-next";
import InfoCard from "@components/common/InfoCard.vue";
import { useFileInteraction } from "@/composables/useFileInteraction";

defineProps<{
  previewSrc: string;
  isLoading?: boolean;
}>();

const emit = defineEmits<{
  (e: "openPicker"): void;
  (e: "clear"): void;
  (e: "sendToChat"): void;
  (e: "paths", paths: string[]): void;
  (e: "files", files: File[]): void;
}>();

const dropAreaRef = ref<HTMLElement>();

const { isDraggingOver } = useFileInteraction({
  element: dropAreaRef,
  onPaths: (paths) => emit("paths", paths),
  onFiles: (files) => emit("files", files),
  multiple: false,
  imageOnly: true,
  accept: [".png", ".jpg", ".jpeg", ".webp"],
  showPasteMessage: false,
});
</script>

<style scoped>
.left-panel {
  flex: 2;
  min-width: 500px;
  width: 60vw;
  display: flex;
  flex-direction: column;
}

.preview-card.info-card {
  height: 100%;
  display: flex;
  flex-direction: column;
  border: none;
  border-radius: 0;
  background-color: transparent;
  backdrop-filter: none;
}

.preview-card :deep(.el-card__body) {
  flex: 1;
  padding: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.preview-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.image-preview-area {
  flex: 1;
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  position: relative;
  transition: all 0.2s;
  overflow: hidden;
  box-sizing: border-box;
  margin: 0;
}

.image-preview-area.highlight {
  border-color: var(--primary-color);
  background-color: rgba(var(--primary-color-rgb), 0.1);
}

.upload-prompt {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 16px;
  color: var(--el-text-color-placeholder);
  padding: 20px;
  text-align: center;
  background-color: var(--card-bg);
  backdrop-filter: blur(var(--ui-blur));
  border-radius: 8px;
}

.preview-image {
  width: 100%;
  height: 100%;
  object-fit: contain;
  display: block;
}

.header-loading {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-right: 8px;
}

.spinner-small {
  width: 14px;
  height: 14px;
  color: var(--primary-color);
  animation: spin 1s linear infinite;
}

@keyframes spin {
  from {
    transform: rotate(0deg);
  }
  to {
    transform: rotate(360deg);
  }
}

@media (max-width: 1000px) {
  .left-panel {
    max-width: none;
    min-height: 300px;
    flex: none;
  }
}
.preview-card :deep(.el-card__header) {
  background: var(--card-bg);
  backdrop-filter: blur(var(--ui-blur));
  flex-shrink: 0;
}

.image-preview-area.highlight {
  outline: 2px dashed var(--primary-color);
  outline-offset: -2px;
}

@media (max-width: 1000px) {
  .left-panel {
    min-width: 0;
    width: 100%;
    min-height: 300px;
    flex-shrink: 0;
  }
}
</style>
