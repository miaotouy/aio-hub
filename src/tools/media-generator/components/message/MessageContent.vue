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

<script setup lang="ts">
import { getMessageReasoning } from "../../../../shared/chat/content";
import { getMessageText } from "../../../../shared/chat/content";
import { getBrowserClipboard } from "@/platform/browser";

import { ref, computed, watch } from "vue";
import {
  Loader2,
  AlertCircle,
  XCircle,
  GitBranch,
  Copy,
  Check,
  ImagePlus,
} from "lucide-vue-next";
import type { MediaMessage } from "../../types";
import { isAudioOutputTaskType } from "../../types";
import type { Asset } from "@/types/asset-management";
import { useMediaGenStore } from "../../stores/mediaGenStore";
import { assetManagerEngine } from "@/composables/useAssetManager";
import GalleryMarks from "../GalleryMarks.vue";
import { useGalleryPreview } from "../../composables/useGalleryPreview";
import { useImageViewer } from "@/composables/useImageViewer";
import WallpaperAssetMenu from "@/components/common/WallpaperAssetMenu.vue";
import { useAttachmentManager } from "../../composables/useAttachmentManager";
import { useMediaGenReferenceInput } from "../../composables/useMediaGenReferenceInput";
import { useChatFileInteraction } from "@/composables/useFileInteraction";
import { createModuleLogger } from "@/utils/logger";
import VideoPlayer from "@/components/common/VideoPlayer.vue";
import AudioPlayer from "@/components/common/AudioPlayer.vue";
import AttachmentCard from "@/tools/llm-chat/components/AttachmentCard.vue";
import RichTextRenderer from "@/tools/rich-text-renderer/RichTextRenderer.vue";
import LlmThinkNode from "@/tools/rich-text-renderer/components/nodes/LlmThinkNode.vue";
import { customMessage } from "@/utils/customMessage";
import MediaSourceLinks from "../MediaSourceLinks.vue";

interface Props {
  message: MediaMessage;
  isEditing?: boolean;
  llmThinkRules?: import("@/shared/rich-text/types").LlmThinkRule[];
}

const props = withDefaults(defineProps<Props>(), {
  isEditing: false,
});

const emit = defineEmits<{
  (e: "save-edit", newContent: string, attachments?: Asset[]): void;
  (e: "save-to-branch", newContent: string, attachments?: Asset[]): void;
  (e: "cancel-edit"): void;
}>();

const store = useMediaGenStore();
const { getAssetUrl } = assetManagerEngine;
const imageViewer = useImageViewer();
const { showResults } = useGalleryPreview();
const attachmentManager = useAttachmentManager();
const { addImage: addReferenceImage } = useMediaGenReferenceInput();
const logger = createModuleLogger("media-generator/message-content");

// 编辑区域引用
const editAreaRef = ref<HTMLElement | undefined>(undefined);

// 编辑状态
const editingContent = ref("");

// 错误信息复制状态
const errorCopied = ref(false);

const copyError = async () => {
  if (!task.value?.error) return;

  try {
    await getBrowserClipboard().writeText(task.value.error);
    errorCopied.value = true;
    customMessage.success("错误信息已复制");

    setTimeout(() => {
      errorCopied.value = false;
    }, 2000);
  } catch (err) {
    customMessage.error("复制失败");
  }
};

const initEditMode = () => {
  editingContent.value = getMessageText(props.message);

  // 清空附件管理器并加载现有附件
  attachmentManager.clearAttachments();
  if (props.message.attachments && props.message.attachments.length > 0) {
    props.message.attachments.forEach((asset) => {
      attachmentManager.addAsset(asset);
    });
  }
};

const saveEdit = () => {
  if (editingContent.value.trim() || attachmentManager.hasAttachments.value) {
    emit(
      "save-edit",
      editingContent.value,
      attachmentManager.attachments.value
    );
  }
};

const saveToBranch = () => {
  if (editingContent.value.trim() || attachmentManager.hasAttachments.value) {
    emit(
      "save-to-branch",
      editingContent.value,
      attachmentManager.attachments.value
    );
  }
};

const cancelEdit = () => {
  editingContent.value = "";
  attachmentManager.clearAttachments();
  emit("cancel-edit");
};

// 统一的文件交互处理（拖放 + 粘贴）
const { isDraggingOver } = useChatFileInteraction({
  element: editAreaRef,
  onPaths: async (paths: string[]) => {
    if (!props.isEditing) return;
    await attachmentManager.addAttachments(paths);
  },
  onAssets: async (assets: Asset[]) => {
    if (!props.isEditing) return;
    for (const asset of assets) {
      attachmentManager.addAsset(asset);
    }
  },
});

// 监听编辑模式变化
watch(
  () => props.isEditing,
  (newVal) => {
    if (newVal) {
      initEditMode();
    } else {
      attachmentManager.clearAttachments();
    }
  }
);

const task = computed(() => {
  const taskId = props.message.metadata?.taskId;
  if (taskId) {
    const liveTask = store.getTask(taskId);
    if (liveTask) return liveTask;
  }
  return props.message.metadata?.taskSnapshot;
});

// 统一多资产范式：将单数或复数资产统一为列表
const effectiveAssets = computed(() => {
  const currentTask = task.value;
  if (!currentTask) return [];

  if (currentTask.resultAssets && currentTask.resultAssets.length > 0) {
    return currentTask.resultAssets;
  }

  // 迁移逻辑：如果只有单数资产，封装成列表
  if (currentTask.resultAsset) {
    return [currentTask.resultAsset];
  }

  return [];
});

// 资产 URL 处理
const resultItems = ref<{ asset: Asset; url: string }[]>([]);
const resultUrls = computed(() => resultItems.value.map((item) => item.url));

const updateResultUrls = async () => {
  const assets = effectiveAssets.value;
  if (assets.length > 0) {
    try {
      const items = await Promise.all(
        assets.map(async (asset: Asset) => ({
          asset,
          url: await getAssetUrl(asset),
        }))
      );
      resultItems.value = items.filter(
        (item): item is { asset: Asset; url: string } => Boolean(item.url)
      );
      logger.debug("Result URLs updated", {
        taskId: task.value?.id,
        count: resultUrls.value.length,
      });
    } catch (error) {
      logger.error("Failed to get asset URLs", error, {
        taskId: task.value?.id,
      });
      resultItems.value = [];
    }
  } else {
    resultItems.value = [];
  }
};

const handleImageClick = (url: string) => {
  if (url) {
    imageViewer.show(url);
  }
};

const handleAddResultAsReference = (asset: Asset) => {
  const result = addReferenceImage(asset);
  if (result === "added") {
    customMessage.success("已添加到参考图输入");
  } else if (result === "duplicate") {
    customMessage.info("这张图片已在参考图输入中");
  } else {
    customMessage.warning(
      `参考图最多添加 ${store.maxAttachmentCount} 张，请先移除后再添加`
    );
  }
};

// 监听整个 task 的变化，确保状态切换（生成中 -> 已完成）时能及时触发 URL 更新
watch(
  task,
  (newTask) => {
    if (newTask) {
      logger.debug("Task state updated in message", {
        id: newTask.id,
        status: newTask.status,
        hasAsset: !!(newTask.resultAssets?.length || newTask.resultAsset),
      });
      updateResultUrls();
    }
  },
  { immediate: true, deep: true }
);

// 推理状态计算
const isReasoning = computed(() => {
  const metadata = props.message.metadata;

  return !!(
    props.message.status === "generating" &&
    getMessageReasoning(props.message) &&
    metadata.reasoningActive === true &&
    !metadata?.error
  );
});

const generationMetaForRenderer = computed(() => {
  const metadata = props.message.metadata;
  if (!metadata) return undefined;

  return {
    requestStartTime: metadata.requestStartTime,
    requestEndTime: metadata.requestEndTime,
    reasoningStartTime: metadata.reasoningStartTime,
    reasoningEndTime: metadata.reasoningEndTime,
    reasoningActive: metadata.reasoningActive,
    reasoningActiveSince: metadata.reasoningActiveSince,
    reasoningDurationMs: metadata.reasoningDurationMs,
    firstTokenTime: metadata.firstTokenTime,
    tokensPerSecond: metadata.tokensPerSecond,
    usage: metadata.usage,
    modelId: metadata.modelId,
  };
});
</script>

<template>
  <div class="message-content">
    <!-- 附件展示区域 - 非编辑模式 -->
    <div
      v-if="!isEditing && message.attachments?.length"
      class="attachments-section"
    >
      <div class="attachments-list">
        <AttachmentCard
          v-for="attachment in message.attachments"
          :key="attachment.id"
          :asset="attachment"
          :all-assets="message.attachments"
          :removable="false"
          :show-transcription="false"
          size="large"
        />
      </div>
    </div>

    <!-- 推理内容 (DeepSeek / O1) -->
    <LlmThinkNode
      v-if="getMessageReasoning(message)"
      raw-tag-name="reasoning"
      rule-id="reasoning-metadata"
      display-name="深度思考"
      :is-thinking="isReasoning"
      :collapsed-by-default="true"
      :raw-content="getMessageReasoning(message)"
      :generation-meta="generationMetaForRenderer"
    />
    <RichTextRenderer
      v-if="!isEditing"
      :content="getMessageText(message)"
      :generation-meta="generationMetaForRenderer"
      :llm-think-rules="llmThinkRules"
    />

    <!-- 编辑模式 -->
    <div
      v-if="isEditing"
      ref="editAreaRef"
      class="edit-mode"
      :class="{ 'is-dragging': isDraggingOver }"
    >
      <!-- 编辑模式的附件展示 -->
      <div
        v-if="attachmentManager.hasAttachments.value"
        class="attachments-section edit-attachments"
      >
        <div class="attachments-list">
          <AttachmentCard
            v-for="attachment in attachmentManager.attachments.value"
            :key="attachment.id"
            :asset="attachment"
            :all-assets="attachmentManager.attachments.value"
            :removable="true"
            :show-transcription="false"
            size="medium"
            @remove="attachmentManager.removeAttachment($event.id)"
          />
        </div>
      </div>

      <textarea
        v-model="editingContent"
        class="edit-textarea"
        rows="3"
        placeholder="编辑提示词、拖入或粘贴图片..."
        @keydown.ctrl.enter="saveEdit"
        @keydown.esc="cancelEdit"
      />
      <div class="edit-actions">
        <div class="edit-info">
          <span
            v-if="attachmentManager.attachmentCount.value > 0"
            class="attachment-count"
          >
            {{ attachmentManager.attachmentCount.value }} 个附件
          </span>
          <span class="drag-tip">拖拽文件到此区域添加附件</span>
        </div>
        <div class="edit-buttons">
          <el-button @click="saveEdit" type="primary" size="small"
            >保存 (Ctrl+Enter)</el-button
          >
          <el-button @click="saveToBranch" size="small" :icon="GitBranch"
            >保存到新分支</el-button
          >
          <el-button @click="cancelEdit" size="small">取消 (Esc)</el-button>
        </div>
      </div>
    </div>

    <!-- 助手生成结果 -->
    <div v-else class="generation-content">
      <!-- 任务状态展示 -->
      <div v-if="task && task.status !== 'completed'" class="task-status">
        <div
          v-if="task.status === 'processing' || task.status === 'pending'"
          class="status-loading"
        >
          <Loader2 class="animate-spin" :size="20" />
          <span>{{ task.statusText || "正在生成中..." }}</span>
          <span v-if="task.progress > 0" class="progress-text"
            >{{ task.progress }}%</span
          >
        </div>
        <!-- 流式预览图（gpt-image-2 partial_images 特性） -->
        <div
          v-if="
            (task.status === 'processing' || task.status === 'pending') &&
            task.previewUrls &&
            task.previewUrls.length > 0
          "
          class="partial-image-previews"
        >
          <div class="partial-image-grid">
            <div
              v-for="(url, idx) in task.previewUrls"
              :key="idx"
              class="partial-image-item"
            >
              <img
                :src="url"
                :alt="`预览图 ${idx + 1}`"
                class="partial-image"
                @click="handleImageClick(url)"
              />
              <div class="partial-image-badge">
                <Loader2 class="animate-spin" :size="10" />
                <span>渐进预览</span>
              </div>
            </div>
          </div>
        </div>
        <div v-else-if="task.status === 'error'" class="status-error">
          <AlertCircle :size="20" />
          <span class="error-text">{{ task.error || "生成失败" }}</span>
          <el-button
            @click="copyError"
            class="error-copy-btn"
            :class="{ copied: errorCopied }"
            :title="errorCopied ? '已复制' : '复制错误信息'"
            :icon="errorCopied ? Check : Copy"
            size="small"
            text
          />
        </div>
        <div v-else-if="task.status === 'cancelled'" class="status-cancelled">
          <XCircle :size="20" />
          <span>任务已取消</span>
        </div>
        <div
          v-if="task.status === 'error' && task.mediaAssetRetry"
          class="import-recovery-actions"
        >
          <el-button size="small" @click="store.retryTaskAssetImport(task.id)"
            >重试入库</el-button
          >
          <MediaSourceLinks :source="task.mediaAssetRetry" />
        </div>
      </div>

      <!-- 生成成功后的媒体展示 -->
      <div
        v-if="task?.status === 'completed'"
        class="media-result"
        :class="{
          'is-multi':
            resultUrls.length > 1 ||
            (task.previewUrls && task.previewUrls.length > 1),
        }"
      >
        <!-- 图像 -->
        <template v-if="task.type === 'image'">
          <div v-if="resultUrls.length > 0" class="image-grid">
            <div
              v-for="(item, index) in resultItems"
              :key="`${item.asset.id}-${index}`"
              class="media-item"
            >
              <img
                :src="item.url"
                :alt="task.input.prompt"
                class="media-preview clickable"
                @click="showResults(resultItems, index)"
              />
              <GalleryMarks
                class="result-marks"
                :asset-id="item.asset.id"
                source="media-generator"
              />
              <el-tooltip
                content="添加到参考图"
                placement="top"
                :show-after="500"
              >
                <button
                  type="button"
                  class="image-reference-btn"
                  :aria-label="`将第 ${index + 1} 张结果添加到参考图`"
                  @click.stop="handleAddResultAsReference(item.asset)"
                >
                  <ImagePlus :size="16" />
                </button>
              </el-tooltip>
              <div class="image-wallpaper-menu">
                <WallpaperAssetMenu :asset="item.asset" />
              </div>
            </div>
          </div>
          <div v-else-if="task.previewUrls?.length" class="image-grid">
            <div
              v-for="url in task.previewUrls"
              :key="url"
              class="media-item preview-placeholder"
            >
              <img :src="url" class="media-preview opacity-50" />
            </div>
          </div>
          <div v-else-if="task.previewUrl" class="image-grid">
            <div class="media-item preview-placeholder">
              <img :src="task.previewUrl" class="media-preview opacity-50" />
            </div>
          </div>
        </template>

        <!-- 视频 -->
        <template v-else-if="task.type === 'video'">
          <div v-if="resultUrls.length > 0" class="video-list">
            <div
              v-for="(item, index) in resultItems"
              :key="`${item.asset.id}-${index}`"
              class="media-item"
            >
              <GalleryMarks
                :asset-id="item.asset.id"
                source="media-generator"
              />
              <VideoPlayer :src="item.url" class="media-preview" />
            </div>
          </div>
        </template>

        <!-- 音频 -->
        <template v-else-if="isAudioOutputTaskType(task.type)">
          <div v-if="resultUrls.length > 0" class="audio-list">
            <div
              v-for="(item, index) in resultItems"
              :key="`${item.asset.id}-${index}`"
              class="media-item"
            >
              <GalleryMarks
                :asset-id="item.asset.id"
                source="media-generator"
              />
              <AudioPlayer
                :src="item.url"
                layout="compact"
                class="audio-preview"
              />
            </div>
          </div>
        </template>
      </div>
    </div>
  </div>
</template>

<style scoped>
.result-marks {
  position: absolute;
  top: 8px;
  left: 8px;
  z-index: 2;
}
.image-wallpaper-menu {
  position: absolute;
  left: 8px;
  bottom: 8px;
}
.message-content {
  position: relative;
  padding: 4px 0;
  box-sizing: border-box;
  width: 100%;
  overflow-wrap: break-word;
  word-break: break-word;
}

.prompt-content {
  font-size: 15px;
  line-height: 1.6;
  color: var(--text-color);
  white-space: pre-wrap;
  word-break: break-word;
  opacity: 0.9;
}

/* 编辑模式样式 */
.edit-mode {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
  border-radius: 12px;
  border: var(--border-width) solid var(--border-color);
  background: var(--input-bg);
  backdrop-filter: blur(var(--ui-blur));
  margin-bottom: 8px;
  transition:
    border-color 0.2s ease,
    background-color 0.2s ease;
}

.edit-mode.is-dragging {
  background-color: color-mix(in srgb, var(--primary-color) 10%, transparent);
  border-color: var(--primary-color);
}

.edit-textarea {
  width: 100%;
  padding: 10px;
  border: var(--border-width) solid var(--border-color);
  border-radius: 8px;
  background-color: var(--card-bg);
  color: var(--text-color);
  font-family: inherit;
  font-size: 14px;
  line-height: 1.6;
  resize: vertical;
  min-height: 120px;
  box-sizing: border-box;
  transition:
    border-color 0.2s ease,
    background-color 0.2s ease,
    box-shadow 0.2s ease;
}

.edit-textarea:focus {
  outline: none;
  border-color: var(--primary-color);
  background-color: var(--input-bg);
  box-shadow: 0 0 0 2px
    color-mix(in srgb, var(--primary-color) 15%, transparent);
}

.edit-actions {
  display: flex;
  gap: 8px;
  justify-content: space-between;
  align-items: center;
}

.edit-info {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--text-color-light);
}

.attachment-count {
  padding: 2px 8px;
  background-color: color-mix(in srgb, var(--primary-color) 10%, transparent);
  border-radius: 12px;
  color: var(--primary-color);
  font-weight: 500;
}

.drag-tip {
  opacity: 0.7;
}

.edit-buttons {
  display: flex;
  gap: 8px;
}

/* 附件展示区域样式 */
.attachments-section {
  margin-bottom: 12px;
  border-radius: 8px;
}

.attachments-list {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  padding: 4px 0;
}

.task-status {
  padding: 12px;
  border-radius: 8px;
  background-color: var(--card-bg);
  backdrop-filter: blur(var(--ui-blur));
  border: var(--border-width) solid var(--border-color);
  box-sizing: border-box;
  width: 100%;
  overflow-wrap: break-word;
  word-break: break-word;
}
.partial-image-previews {
  margin-top: 12px;
  border-top: 1px solid var(--border-color);
  padding-top: 12px;
}

.partial-image-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(120px, 1fr));
  gap: 12px;
}

.partial-image-item {
  position: relative;
  border-radius: 8px;
  border: 1px solid var(--border-color);
  aspect-ratio: 1;
  background: var(--input-bg);
}

.partial-image {
  width: 100%;
  height: 100%;
  object-fit: cover;
  cursor: pointer;
  transition: opacity 0.2s ease;
}

.partial-image:hover {
  opacity: 0.9;
}

.partial-image-badge {
  position: absolute;
  bottom: 0;
  left: 0;
  right: 0;
  background-color: var(--container-bg);
  backdrop-filter: blur(var(--ui-blur));
  color: var(--text-color);
  padding: 4px 8px;
  font-size: 10px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  border-top: var(--border-width) solid var(--border-color);
}

.status-loading {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 14px;
  min-width: 0;
}

.status-error {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 14px;
  min-width: 0;
  width: 100%;
}

.import-recovery-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 8px;
}

.error-text {
  flex: 1;
  overflow-wrap: break-word;
  word-break: break-word;
  min-width: 0;
}

.error-copy-btn {
  margin-left: auto;
  flex-shrink: 0;
}

.error-copy-btn.copied {
  color: var(--success-color, #67c23a);
}

.status-loading {
  color: var(--primary-color);
}

.status-error {
  color: var(--error-color);
}

.status-cancelled {
  color: var(--text-color-secondary);
}

.progress-text {
  font-weight: bold;
  margin-left: auto;
}

.media-result {
  margin-top: 8px;
  box-sizing: border-box;
  width: 100%;
}

.media-result.is-multi .image-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
  gap: 12px;
}

.media-item {
  position: relative;
  width: 100%;
  box-sizing: border-box;
}

.image-reference-btn {
  position: absolute;
  right: 10px;
  bottom: 10px;
  z-index: 2;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  padding: 0;
  border: 1px solid var(--border-color);
  border-radius: 6px;
  background: var(--card-bg);
  color: var(--text-color);
  cursor: pointer;
}

.image-reference-btn:hover {
  color: var(--el-color-primary);
  border-color: var(--el-color-primary);
}

.video-list,
.audio-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.media-preview {
  max-width: 100%;
  max-height: 480px;
  object-fit: contain;
  border-radius: 8px;
  box-shadow: var(--el-box-shadow-light);
  display: block;
  box-sizing: border-box;
}

.audio-preview {
  width: 100%;
  border-radius: 8px;
  box-shadow: var(--el-box-shadow-light);
}

.media-preview.clickable {
  cursor: zoom-in;
  transition: opacity 0.2s ease;
}

.media-preview.clickable:hover {
  opacity: 0.9;
}

.preview-placeholder {
  position: relative;
  display: inline-block;
}

.animate-spin {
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
</style>
