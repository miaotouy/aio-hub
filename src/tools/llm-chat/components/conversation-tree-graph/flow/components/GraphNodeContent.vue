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
  <div class="graph-node-content" :class="{ 'is-compact-density': compact }">
    <!-- 节点头部 -->
    <div v-if="!hideHeader" class="node-header">
      <!-- 压缩节点特殊头部 -->
      <div
        v-if="data.isCompressionNode"
        class="compression-header"
        @click.stop="emit('toggle-expand')"
      >
        <div class="compression-icon">
          <Package :size="compact ? 14 : 16" aria-hidden="true" />
        </div>
        <div class="node-info">
          <div class="node-title">
            <span class="node-name">上下文压缩</span>
            <span class="compression-badge">{{
              data.isExpanded ? "已展开" : "已折叠"
            }}</span>
          </div>
          <div class="node-subtitle">
            <span class="subtitle-text"
              >包含 {{ data.originalMessageCount || 0 }} 条消息</span
            >
          </div>
        </div>
      </div>

      <!-- 普通节点头部 -->
      <template v-else>
        <Avatar
          v-if="settings.uiPreferences.showAvatar && data.avatar"
          :src="data.avatar"
          :alt="data.name"
          :size="compact ? 22 : 30"
          shape="square"
          :radius="compact ? 7 : 8"
        />
        <div class="node-info">
          <div class="node-title">
            <span class="node-name">{{ data.name }}</span>
            <span v-if="greetingLabel" class="greeting-tag">{{
              greetingLabel
            }}</span>
            <Target
              v-if="data.isActiveLeaf"
              :size="12"
              class="active-indicator"
              aria-label="当前分支末端"
            />
            <span v-if="showMetaRow" class="node-title-meta">
              <span
                v-if="settings.uiPreferences.showTimestamp"
                class="meta-time"
              >
                {{ formatRelativeTime(data.timestamp) }}
              </span>
              <span
                v-if="
                  settings.uiPreferences.showMessageStatus && statusPresentation
                "
                class="node-status"
                :class="`status-${statusPresentation.status}`"
                :title="statusPresentation.detail || statusPresentation.label"
                role="status"
              >
                {{ statusPresentation.label }}
              </span>
            </span>
          </div>
          <!-- 副标题：模型和渠道信息 -->
          <div
            v-if="shouldShowSubtitle && data.subtitleInfo"
            class="node-subtitle"
          >
            <!-- 模型信息 -->
            <span class="subtitle-item">
              <DynamicIcon
                :src="data.subtitleInfo.modelIcon || ''"
                :alt="data.subtitleInfo.modelName"
                class="subtitle-icon"
              />
              <span class="subtitle-text">{{
                data.subtitleInfo.modelName
              }}</span>
            </span>
            <!-- 分隔符 -->
            <span class="subtitle-separator">·</span>
            <!-- 渠道信息 -->
            <span class="subtitle-item">
              <DynamicIcon
                :src="data.subtitleInfo.profileIcon || ''"
                :alt="data.subtitleInfo.profileName"
                class="subtitle-icon"
              />
              <span class="subtitle-text">{{
                data.subtitleInfo.profileName
              }}</span>
            </span>
          </div>
        </div>
      </template>
    </div>

    <template v-if="!headerOnly">
      <!-- 思考内容标签 -->
      <div
        v-if="data.hasThinking"
        class="thinking-row"
        :title="data.thinkingPreview || '包含思考内容'"
      >
        <Lightbulb :size="12" class="thinking-icon" aria-hidden="true" />
        <span class="thinking-label">思考</span>
        <span v-if="data.thinkingPreview" class="thinking-preview">{{
          data.thinkingPreview
        }}</span>
      </div>

      <!-- 内容预览：行数随卡片宽度增长 -->
      <div
        class="node-preview"
        :style="{ '--node-preview-lines': String(previewLines) }"
      >
        {{ data.contentPreview }}
        <!-- 生成中指示器 -->
        <div v-if="isStreaming" class="streaming-indicator">
          <span class="dot"></span>
          <span class="dot"></span>
          <span class="dot"></span>
        </div>
      </div>

      <!-- 附件列表 -->
      <GraphMessageActions
        v-if="message && data.actions?.length"
        :message="message"
        :actions="data.actions"
      />
      <div
        v-if="data.attachments && data.attachments.length > 0"
        class="node-attachments"
      >
        <AttachmentCard
          v-for="asset in data.attachments"
          :key="asset.id"
          :asset="asset"
          :size="compact ? 'medium' : 'extra-large'"
          :removable="false"
          :all-assets="data.attachments"
          :will-use-transcription="getWillUseTranscription(asset)"
          class="mini-attachment-card"
        />
      </div>

      <!-- 错误信息 -->
      <div v-if="diagnostic" class="error-info">
        <el-button
          @click="copyError"
          class="error-copy-btn"
          :class="{ copied: errorCopied }"
          :title="errorCopied ? '已复制' : '复制错误信息'"
          :icon="errorCopied ? Check : Copy"
          size="small"
          text
        />
        <div class="error-text">
          <span>{{ truncateError(diagnostic) }}</span>
          <details
            v-if="message?.metadata?.errorDetail"
            class="error-detail nodrag nowheel"
          >
            <summary>错误详情</summary>
            <pre>{{ message.metadata.errorDetail }}</pre>
          </details>
        </div>
      </div>
      <MessageStatistics v-if="message && showStatistics" :message="message" />
    </template>
  </div>
</template>

<script setup lang="ts">
import { getBrowserClipboard } from "@/platform/browser";

import { ref, computed } from "vue";
import { Copy, Check, Lightbulb, Package, Target } from "lucide-vue-next";
import Avatar from "@/components/common/Avatar.vue";
import DynamicIcon from "@/components/common/DynamicIcon.vue";
import AttachmentCard from "@/tools/llm-chat/components/AttachmentCard.vue";
import type { Asset } from "@/types/asset-management";
import { useChatSettings } from "@/tools/llm-chat/composables/settings/useChatSettings";
import { useTranscriptionManager } from "@/tools/llm-chat/composables/features/useTranscriptionManager";
import { customMessage } from "@/utils/customMessage";
import { formatRelativeTime } from "@/utils/time";
import type { ChatMessageNode } from "@/shared/chat/types/message";
import { getMessageStatusPresentation } from "@/shared/chat/message-status";
import MessageStatistics from "../../../message/MessageStatistics.vue";
import GraphMessageActions from "./GraphMessageActions.vue";

import type { GraphNodeData as NodeData } from "../composables/graphNodeTypes";
import { resolveGraphPreviewLines } from "../composables/graphNodeMetrics";

interface Props {
  data: NodeData;
  message?: ChatMessageNode;
  compact?: boolean;
  hideHeader?: boolean;
  headerOnly?: boolean;
  showStatistics?: boolean;
}

interface Emits {
  (e: "toggle-expand"): void;
}

const props = withDefaults(defineProps<Props>(), { showStatistics: true });
const emit = defineEmits<Emits>();

const { settings } = useChatSettings();
const { computeWillUseTranscription } = useTranscriptionManager();

const greetingLabel = computed(() => {
  if (!props.message?.metadata?.isGreeting) return "";
  return props.message.metadata.greetingLive ? "开局" : "开局快照";
});

// 直接观察当前消息，状态和用量变化只更新本卡片，沿用图层的局部传播。
const statusPresentation = computed(() =>
  props.message ? getMessageStatusPresentation(props.message) : null
);
const isStreaming = computed(() =>
  ["generating", "waiting"].includes(
    statusPresentation.value?.status ?? props.data.status
  )
);
const diagnostic = computed(
  () => statusPresentation.value?.detail || props.data.errorMessage || ""
);

// 错误信息复制状态
const errorCopied = ref(false);

// 是否显示副标题
const shouldShowSubtitle = computed(() => {
  return (
    settings.value.uiPreferences.showModelInfo &&
    props.data.role === "assistant" &&
    !!props.data.subtitleInfo
  );
});

// 标题行右侧的时间与状态
const showMetaRow = computed(
  () =>
    settings.value.uiPreferences.showTimestamp ||
    (settings.value.uiPreferences.showMessageStatus &&
      !!statusPresentation.value)
);

// 预览行数跟随卡片宽度，宽卡片能容纳更多行正文
const previewLines = computed(() =>
  resolveGraphPreviewLines(props.data.nodeWidth, !!props.compact)
);

// 截断错误信息
const truncateError = (error: string, maxLength: number = 100): string => {
  if (error.length <= maxLength) return error;
  return error.substring(0, maxLength) + "...";
};

// 判断附件是否会使用转写
const getWillUseTranscription = (asset: Asset): boolean | undefined => {
  const { modelId, profileId } = props.data;
  if (!modelId || !profileId) {
    return undefined; // 如果没有模型信息，则无法确定
  }
  // 注意：对话树图中的节点没有明确的“深度”概念，因此我们不传递 messageDepth
  return computeWillUseTranscription(asset, modelId, profileId);
};

// 复制错误信息
const copyError = async () => {
  if (!diagnostic.value) return;

  try {
    await getBrowserClipboard().writeText(
      [diagnostic.value, props.message?.metadata?.errorDetail]
        .filter(Boolean)
        .join("\n\n")
    );
    errorCopied.value = true;
    customMessage.success("错误信息已复制");

    // 2秒后重置复制状态
    setTimeout(() => {
      errorCopied.value = false;
    }, 2000);
  } catch (err) {
    customMessage.error("复制失败");
  }
};
</script>

<style scoped>
.graph-node-content {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

/* 节点头部 */
.node-header {
  display: flex;
  align-items: flex-start;
  gap: 9px;
}

.node-info {
  display: flex;
  flex-direction: column;
  gap: 1px;
  flex: 1;
  min-width: 0;
}

.node-title {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}

.node-name {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-color);
  line-height: 1.35;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.active-indicator {
  flex-shrink: 0;
  color: var(--el-color-warning);
}

.greeting-tag {
  flex-shrink: 0;
  font-size: 11px;
  line-height: 1;
  color: var(--primary-color);
  border: var(--border-width) solid
    color-mix(in srgb, var(--primary-color) 50%, transparent);
  border-radius: 4px;
  padding: 2px 5px;
  background-color: color-mix(in srgb, var(--primary-color) 8%, transparent);
  white-space: nowrap;
}

.node-title-meta {
  margin-inline-start: auto;
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
  font-size: 10.5px;
  line-height: 1.35;
  color: var(--text-color-light);
  font-variant-numeric: tabular-nums;
}

.meta-time,
.node-status {
  white-space: nowrap;
}

.node-status {
  color: var(--primary-color);
}

.status-error,
.status-abnormal {
  color: var(--el-color-danger);
}

.status-queued,
.status-waiting {
  color: var(--el-color-warning);
}

.node-subtitle {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  color: var(--text-color-light);
  line-height: 1.4;
  min-width: 0;
}

.subtitle-item {
  display: flex;
  align-items: center;
  gap: 3px;
  min-width: 0;
}

.subtitle-icon {
  width: 11px;
  height: 11px;
  object-fit: contain;
  flex-shrink: 0;
}

.subtitle-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.subtitle-separator {
  flex-shrink: 0;
  color: var(--text-color-light);
  opacity: 0.45;
}

.error-detail {
  margin-top: 4px;
}
.error-detail summary {
  cursor: pointer;
}
.error-detail pre {
  max-height: 160px;
  overflow: auto;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  user-select: text;
}

/* 思考内容：单行注释样式，不与正文争层级 */
.thinking-row {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  font-size: 11px;
  line-height: 1.5;
  color: var(--text-color-light);
}

.thinking-icon,
.thinking-label {
  flex-shrink: 0;
  color: var(--el-color-warning);
}

.thinking-label {
  font-weight: 500;
}

.thinking-preview {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 内容预览 */
.node-preview {
  font-size: 12px;
  color: var(--text-color-light);
  overflow: hidden;
  text-overflow: ellipsis;
  display: -webkit-box;
  line-clamp: var(--node-preview-lines, 6);
  -webkit-line-clamp: var(--node-preview-lines, 6);
  -webkit-box-orient: vertical;
  line-height: 1.6;
  word-break: break-word;
}

/* 生成中指示器 */
.streaming-indicator {
  display: inline-flex;
  gap: 3px;
  margin-left: 4px;
  vertical-align: middle;
}

.streaming-indicator .dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background-color: var(--primary-color);
  animation: pulse 1.4s infinite ease-in-out;
}

.streaming-indicator .dot:nth-child(2) {
  animation-delay: -0.16s;
}

/* 附件列表样式 */
.node-attachments {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 4px;
}

/* 调整附件卡片在节点中的样式 */
.mini-attachment-card {
  /* 覆盖默认宽度，使其在节点中更紧凑 */
  max-width: 100%;
}

@keyframes pulse {
  0%,
  80%,
  100% {
    opacity: 0.3;
    transform: scale(0.8);
  }
  40% {
    opacity: 1;
    transform: scale(1);
  }
}

/* 错误信息 */
.error-info {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  padding: 6px 8px;
  background-color: color-mix(in srgb, var(--el-color-danger) 9%, transparent);
  border-radius: 6px;
  border-left: 2px solid var(--el-color-danger);
}

.error-copy-btn {
  flex-shrink: 0;
  padding: 2px;
  min-height: auto;
  height: auto;
}

.error-copy-btn.copied {
  color: var(--success-color, #67c23a);
}

.error-text {
  flex: 1;
  color: var(--el-color-danger, #f56c6c);
  font-size: 11px;
  line-height: 1.4;
  word-break: break-word;
}

/* 压缩节点样式 */
.compression-header {
  display: flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
  cursor: pointer;
}

.compression-icon {
  width: 30px;
  height: 30px;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background-color: var(--container-bg);
  border-radius: 8px;
  color: var(--text-color-light);
}

.compression-badge {
  font-size: 10px;
  padding: 1px 5px;
  border-radius: 4px;
  font-weight: 500;
  background-color: color-mix(in srgb, var(--primary-color) 12%, transparent);
  color: var(--primary-color);
}
.graph-node-content :deep(.message-meta-summary) {
  font-size: 11px;
  gap: 2px 8px;
}

.is-compact-density {
  gap: 4px;
}
.is-compact-density .node-header {
  gap: 7px;
  align-items: center;
}
.is-compact-density .node-info {
  gap: 0;
}
.is-compact-density .node-name {
  font-size: 12px;
}
.is-compact-density .node-title-meta {
  font-size: 10px;
  gap: 5px;
}
.is-compact-density .node-subtitle {
  font-size: 10px;
}
.is-compact-density .subtitle-icon {
  width: 10px;
  height: 10px;
}
.is-compact-density .node-preview {
  font-size: 11.5px;
}
.is-compact-density .thinking-row {
  font-size: 10px;
}
.is-compact-density :deep(.message-meta-summary) {
  font-size: 10px;
}
</style>
