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
    ref="rootEl"
    class="input-panel"
    :class="{ 'is-dragging': isDraggingOver }"
    @drop="handleNativeDrop"
    @dragover.prevent
  >
    <div class="panel-header">
      <span class="panel-title">输入内容</span>
      <el-tag type="info" size="small" effect="plain"
        >{{ sanitizedCharacterCount }} 字符</el-tag
      >
    </div>

    <div class="panel-content">
      <!-- 文本输入区域 -->
      <div class="text-area-wrapper">
        <el-input
          :model-value="inputText"
          @update:model-value="$emit('update:inputText', $event)"
          type="textarea"
          placeholder="请输入或粘贴要计算 Token 的文本... 支持拖放文件"
          class="input-textarea"
          resize="none"
        />
      </div>

      <!-- 媒体附件区域 -->
      <div class="media-section">
        <div class="media-toolbar">
          <el-button-group size="small">
            <el-button @click="openAddDialog('image')">
              <el-icon class="el-icon--left"><Picture /></el-icon>添加图片
            </el-button>
            <el-button @click="openAddDialog('video')">
              <el-icon class="el-icon--left"><VideoCamera /></el-icon>添加视频
            </el-button>
            <el-button @click="openAddDialog('audio')">
              <el-icon class="el-icon--left"><Microphone /></el-icon>添加音频
            </el-button>
          </el-button-group>
        </div>

        <!-- 媒体列表 -->
        <div v-if="mediaItems.length > 0" class="media-list">
          <div v-for="item in mediaItems" :key="item.id" class="media-item">
            <div class="media-icon">
              <el-icon v-if="item.type === 'image'"><Picture /></el-icon>
              <el-icon v-else-if="item.type === 'video'"
                ><VideoCamera
              /></el-icon>
              <el-icon v-else><Microphone /></el-icon>
            </div>
            <div class="media-info">
              <div class="media-name">{{ getMediaDescription(item) }}</div>
              <div
                class="media-token-count"
                v-if="item.tokenCount !== undefined"
              >
                {{ item.tokenCount }} tokens
              </div>
            </div>
            <el-button
              link
              type="danger"
              class="delete-btn"
              @click="$emit('remove-media', item.id)"
            >
              <el-icon><Close /></el-icon>
            </el-button>
          </div>
        </div>
      </div>
    </div>

    <!-- 添加媒体对话框 -->
    <el-dialog
      v-model="pageDialogVisible"
      :title="dialogTitle"
      width="400px"
      destroy-on-close
    >
      <el-form :model="mediaForm" label-width="80px">
        <template v-if="currentMediaType === 'image'">
          <el-form-item label="宽度 (px)">
            <el-input-number v-model="mediaForm.width" :min="1" :step="1" />
          </el-form-item>
          <el-form-item label="高度 (px)">
            <el-input-number v-model="mediaForm.height" :min="1" :step="1" />
          </el-form-item>
        </template>

        <template v-else>
          <el-form-item label="时长 (秒)">
            <el-input-number v-model="mediaForm.duration" :min="1" :step="1" />
          </el-form-item>
        </template>
      </el-form>
      <template #footer>
        <span class="dialog-footer">
          <el-button @click="dialogVisible = false">取消</el-button>
          <el-button type="primary" @click="confirmAddMedia">确定</el-button>
        </span>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { usePageOverlay } from "@/composables/usePageOverlay";
import { ref, computed, reactive } from "vue";
import { invoke } from "@/platform/native/core";
import {
  Picture,
  VideoCamera,
  Microphone,
  Close,
} from "@element-plus/icons-vue";
import { useFileDrop } from "@/composables/useFileDrop";
import { useFFmpeg } from "@/composables/useFFmpeg";
import { customMessage } from "@/utils/customMessage";
import { detectFileType, isTextFile } from "@/utils/fileTypeDetector";
import type {
  MediaItem,
  MediaType,
} from "../composables/useTokenCalculatorState";

interface Props {
  inputText: string;
  sanitizedCharacterCount: number;
  mediaItems: MediaItem[];
}

interface Emits {
  (e: "update:inputText", value: string): void;
  (e: "add-media", item: Omit<MediaItem, "id" | "tokenCount">): void;
  (e: "remove-media", id: string): void;
}

const props = defineProps<Props>();
const emit = defineEmits<Emits>();
const { activeFfmpegPath } = useFFmpeg();

// 暴露根元素引用
const rootEl = ref<HTMLElement | undefined>(undefined);
defineExpose({ rootEl });

// === Dialog 逻辑 ===
const dialogVisible = ref(false);
const { visible: pageDialogVisible } = usePageOverlay(dialogVisible);
const currentMediaType = ref<MediaType>("image");

const mediaForm = reactive({
  width: 1024,
  height: 1024,
  duration: 60,
});

const dialogTitle = computed(() => {
  switch (currentMediaType.value) {
    case "image":
      return "添加图片";
    case "video":
      return "添加视频";
    case "audio":
      return "添加音频";
    default:
      return "添加媒体";
  }
});

const openAddDialog = (type: MediaType) => {
  currentMediaType.value = type;
  // 重置表单默认值
  if (type === "image") {
    mediaForm.width = 1024;
    mediaForm.height = 1024;
  } else {
    mediaForm.duration = 60;
  }
  dialogVisible.value = true;
};

const confirmAddMedia = () => {
  const item: Omit<MediaItem, "id" | "tokenCount"> = {
    type: currentMediaType.value,
    name: "", // 将在下面生成
    params: {},
  };

  if (currentMediaType.value === "image") {
    item.params = { width: mediaForm.width, height: mediaForm.height };
    item.name = `Image ${mediaForm.width}x${mediaForm.height}`;
  } else {
    item.params = { duration: mediaForm.duration };
    const prefix = currentMediaType.value === "video" ? "Video" : "Audio";
    item.name = `${prefix} ${mediaForm.duration}s`;
  }

  emit("add-media", item);
  dialogVisible.value = false;
};

const getMediaDescription = (item: MediaItem) => {
  return item.name;
};

const getImageDimensionsFromFile = (
  file: File
): Promise<{ width: number; height: number }> => {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const dimensions = { width: img.naturalWidth, height: img.naturalHeight };
      URL.revokeObjectURL(url);
      resolve(dimensions);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("图片加载失败"));
    };
    img.src = url;
  });
};

const getMediaDurationFromFile = (file: File): Promise<number> => {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const media = file.type.startsWith("audio/")
      ? new Audio()
      : document.createElement("video");
    media.preload = "metadata";
    media.onloadedmetadata = () => {
      const duration = Math.round(media.duration || 60);
      URL.revokeObjectURL(url);
      resolve(duration);
    };
    media.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("媒体元数据读取失败"));
    };
    media.src = url;
  });
};

// === 拖放逻辑 ===

// 处理原生文本拖放
const handleNativeDrop = (e: DragEvent) => {
  if (!e.dataTransfer) return;
  const text = e.dataTransfer.getData("text");
  if (text && (!e.dataTransfer.files || e.dataTransfer.files.length === 0)) {
    emit("update:inputText", text);
    customMessage.success("已通过拖放设置文本内容");
  }
};

const handleDroppedFiles = async (files: File[]) => {
  let accumulatedText = props.inputText;
  let hasTextChanges = false;

  for (const file of files) {
    const fileName = file.name;

    if (isTextFile(file.name, file.type)) {
      try {
        const content = await file.text();
        if (content) {
          const separator = accumulatedText ? "\n\n" : "";
          accumulatedText += separator + content;
          hasTextChanges = true;
          customMessage.success(`已读取文本文件: ${fileName}`);
        }
      } catch (error) {
        console.error("读取文件失败:", error);
        customMessage.error(`读取文件失败: ${fileName}`);
      }
      continue;
    }

    const lowerName = fileName.toLowerCase();
    const imgExtensions = [".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"];
    const videoExtensions = [".mp4", ".mkv", ".avi", ".mov", ".webm"];
    const audioExtensions = [".mp3", ".wav", ".ogg", ".m4a", ".flac"];

    let mediaType: MediaType | null = null;
    if (
      file.type.startsWith("image/") ||
      imgExtensions.some((ext) => lowerName.endsWith(ext))
    ) {
      mediaType = "image";
    } else if (
      file.type.startsWith("video/") ||
      videoExtensions.some((ext) => lowerName.endsWith(ext))
    ) {
      mediaType = "video";
    } else if (
      file.type.startsWith("audio/") ||
      audioExtensions.some((ext) => lowerName.endsWith(ext))
    ) {
      mediaType = "audio";
    }

    if (mediaType) {
      const item: Omit<MediaItem, "id" | "tokenCount"> = {
        type: mediaType,
        name: fileName,
        params: {},
      };

      try {
        if (mediaType === "image") {
          const dims = await getImageDimensionsFromFile(file);
          item.params = { width: dims.width, height: dims.height };
          item.name = `${fileName} (${dims.width}x${dims.height})`;
        } else {
          const duration = await getMediaDurationFromFile(file);
          item.params = { duration };
          item.name = `${fileName} (${duration}s)`;
        }
      } catch {
        item.params =
          mediaType === "image"
            ? { width: 1024, height: 1024 }
            : { duration: 60 };
      }

      emit("add-media", item);
      customMessage.success(`已添加媒体: ${fileName}`);
      continue;
    }

    customMessage.warning(`不支持的文件类型: ${fileName}`);
  }

  if (hasTextChanges) {
    emit("update:inputText", accumulatedText);
  }
};

// 处理文件拖放 (Tauri)
const { isDraggingOver } = useFileDrop({
  element: rootEl,
  onFiles: handleDroppedFiles,
  onDrop: async (paths) => {
    let accumulatedText = props.inputText;
    let hasTextChanges = false;

    for (const path of paths) {
      const fileName = path.split(/[/\\]/).pop() || "";
      const fileInfo = await detectFileType(path, fileName);

      // 1. 文本文件处理
      if (fileInfo.isText) {
        try {
          const content = await invoke<string>("read_text_file_force", {
            path,
          });
          if (content) {
            const separator = accumulatedText ? "\n\n" : "";
            accumulatedText += separator + content;
            hasTextChanges = true;
            customMessage.success(`已读取文本文件: ${fileName}`);
          }
        } catch (error) {
          console.error("读取文件失败:", error);
          customMessage.error(`读取文件失败: ${fileName}`);
        }
        continue;
      }

      // 2. 媒体文件处理
      const lowerPath = path.toLowerCase();
      const imgExtensions = [".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"];
      const videoExtensions = [".mp4", ".mkv", ".avi", ".mov", ".webm"];
      const audioExtensions = [".mp3", ".wav", ".ogg", ".m4a", ".flac"];

      let mediaType: MediaType | null = null;
      if (imgExtensions.some((ext) => lowerPath.endsWith(ext)))
        mediaType = "image";
      else if (videoExtensions.some((ext) => lowerPath.endsWith(ext)))
        mediaType = "video";
      else if (audioExtensions.some((ext) => lowerPath.endsWith(ext)))
        mediaType = "audio";

      if (mediaType) {
        const fileName = path.split(/[/\\]/).pop() || "";
        const item: Omit<MediaItem, "id" | "tokenCount"> = {
          type: mediaType,
          name: fileName,
          params: {},
        };

        try {
          if (mediaType === "image") {
            const dims = await invoke<{ width: number; height: number }>(
              "get_image_dimensions",
              {
                path,
              }
            );
            item.params = { width: dims.width, height: dims.height };
            item.name = `${fileName} (${dims.width}x${dims.height})`;
          } else {
            // 尝试获取视频/音频元数据
            try {
              const metadata = await invoke<any>("get_media_metadata", {
                ffmpegPath: activeFfmpegPath.value,
                inputPath: path,
              });
              const duration = Math.round(metadata.duration || 60);
              item.params = { duration };
              item.name = `${fileName} (${duration}s)`;
            } catch (e) {
              item.params = { duration: 60 };
              item.name = `${fileName} (60s)`;
            }
          }
        } catch (error) {
          // 回退到默认值
          if (mediaType === "image") {
            item.params = { width: 1024, height: 1024 };
          } else {
            item.params = { duration: 60 };
          }
        }

        emit("add-media", item);
        customMessage.success(`已添加媒体: ${fileName}`);
        continue;
      }

      // 3. 不支持的文件类型提示
      customMessage.warning(`不支持的文件类型: ${fileName}`);
    }

    // 循环结束后一次性更新文本，触发分词计算
    if (hasTextChanges) {
      emit("update:inputText", accumulatedText);
    }
  },
});
</script>

<style scoped>
.input-panel {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 100px;
  overflow: hidden;
  box-sizing: border-box;
}

.input-panel.is-dragging {
  outline: 2px dashed var(--el-color-primary);
  outline-offset: -4px;
  /* 使用 color-mix 混合透明度，让背景色更自然 */
  background-color: color-mix(
    in srgb,
    var(--el-color-primary),
    transparent 90%
  );
  backdrop-filter: blur(var(--ui-blur));
}

.panel-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 20px;
  background-color: var(--card-bg);
  flex-shrink: 0;
  box-sizing: border-box;
  backdrop-filter: blur(var(--ui-blur));
}

.panel-title {
  font-size: 16px;
  font-weight: 600;
  color: var(--text-color);
}

.panel-content {
  flex: 1;
  overflow: hidden;
  padding: 0 20px 20px 20px;
  display: flex;
  flex-direction: column;
  gap: 16px;
  box-sizing: border-box;
}

.text-area-wrapper {
  flex: 1;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

.input-textarea {
  height: 100%;
  box-sizing: border-box;
}

.input-textarea :deep(.el-textarea__inner) {
  height: 100%;
  font-family: "Consolas", "Monaco", "Courier New", monospace;
  font-size: 14px;
  line-height: 1.6;
  box-sizing: border-box;
  /* 让输入框背景稍微透明一点，配合整体风格 */
  background-color: var(--input-bg, rgba(255, 255, 255, 0.05));
}

/* 媒体区域 */
.media-section {
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-height: 30%; /* 限制最大高度 */
  overflow: hidden;
}

.media-toolbar {
  display: flex;
  gap: 8px;
}

.media-list {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  overflow-y: auto;
  padding: 4px; /* 留出阴影空间 */
}

.media-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  background-color: var(--el-fill-color-light);
  border: var(--border-width) solid var(--border-color);
  border-radius: 6px;
  font-size: 12px;
  transition: all 0.2s;
}

.media-item:hover {
  background-color: var(--el-fill-color);
  border-color: var(--el-border-color-hover);
}

.media-icon {
  display: flex;
  align-items: center;
  color: var(--text-color-secondary);
}

.media-info {
  display: flex;
  flex-direction: column;
  line-height: 1.2;
}

.media-name {
  font-weight: 500;
  color: var(--text-color);
}

.media-token-count {
  font-size: 10px;
  color: var(--text-color-secondary);
}

.delete-btn {
  padding: 2px;
  margin-left: 4px;
  height: auto;
  color: var(--text-color-secondary);
}

.delete-btn:hover {
  color: var(--el-color-danger);
}
</style>
