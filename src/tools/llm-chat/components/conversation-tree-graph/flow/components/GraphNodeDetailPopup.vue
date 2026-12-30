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
import type { MessageEditSubmission } from "@/tools/llm-chat/utils/messageEditAttempt";
import type { ScreenshotSelection } from "@/tools/llm-chat/components/screenshot/useMessageSelection";
import { useOverlayZIndex } from "@/composables/useDialogZIndex";
import { computed, ref, watch, nextTick } from "vue";
import { X } from "lucide-vue-next";
import { useAgentStore } from "@/tools/agent-manager/stores/agentStore";
import { useLlmChatUiState } from "@/tools/llm-chat/composables/ui/useLlmChatUiState";
import PresetCompositionSourceEditor from "@/tools/agent-manager/components/editors/PresetCompositionSourceEditor.vue";
import { useDraggable } from "@vueuse/core";
import type { ChatMessageNode } from "../../../../../../shared/chat/types/message";
import type {
  ChatSessionIndex,
  ChatSessionDetail,
} from "../../../../../../shared/chat/session";
import type { MessageRole } from "../../../../../../shared/chat/types/common";
import type { Asset } from "@/types/asset-management";
import ChatMessage from "../../../message/ChatMessage.vue";
import CompressionMessage from "../../../message/CompressionMessage.vue";
import { useLlmChatStore } from "../../../../stores/llmChatStore";
import { useChatInputManager } from "../../../../composables/input/useChatInputManager";
import { useContextCompressor } from "../../../../composables/features/useContextCompressor";
import { customMessage } from "@/utils/customMessage";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import type {
  LlmThinkRule,
  RichTextRendererStyleOptions,
} from "@/shared/rich-text/types";

interface Props {
  sessionIndex: ChatSessionIndex | null;
  sessionDetail: ChatSessionDetail | null;
  message: ChatMessageNode | null;
  llmThinkRules?: LlmThinkRule[];
  richTextStyleOptions?: RichTextRendererStyleOptions;
  visible: boolean;
  readonly?: boolean;
  initialPosition?: { x: number; y: number };
}

interface Emits {
  (e: "close"): void;
  (e: "screenshot", messageId: string, picks?: ScreenshotSelection): void;
}

const props = defineProps<Props>();
const { zIndex } = useOverlayZIndex(() => props.visible);
const emit = defineEmits<Emits>();

const store = useLlmChatStore();
const inputManager = useChatInputManager();
const { manualCompress } = useContextCompressor();
const errors = createModuleErrorHandler("GraphNodeDetailPopup");
type GenerationOptions = Parameters<typeof store.regenerateFromNode>[1];
const agentStore = useAgentStore();
const { currentAgentId } = useLlmChatUiState();
const sourceEditorOpen = ref(false);
const sourceAgentId = computed(
  () =>
    (props.message?.metadata?.agentId as string) || currentAgentId.value || ""
);
const structuredSource = computed(
  () =>
    agentStore
      .getAgentById(sourceAgentId.value)
      ?.presetMessages?.find((item) => item.id === props.message?.id)
      ?.presetComposition
);

const chatMessage = ref<InstanceType<typeof ChatMessage> | null>(null);
const compressionMessage = ref<InstanceType<typeof CompressionMessage> | null>(null);
const handleClose = () => {
  if (chatMessage.value?.isSaving || compressionMessage.value?.isSaving) return;
  emit("close");
};

type NativeArgumentEdit = import("@/shared/chat/native-tool-history").NativeArgumentEdit;
const handleEdit = (
  newContent: string | ChatMessageNode["content"],
  attachments?: Asset[],
  virtualAttachments?: ChatMessageNode["virtualAttachments"],
  nativeArgumentEdits?: NativeArgumentEdit[],
  ...submission: MessageEditSubmission
) => {
  if (!props.readonly && props.message && props.sessionDetail) {
    return store.editMessage(
      props.message.id,
      newContent,
      attachments,
      props.sessionDetail.id,
      virtualAttachments,
      nativeArgumentEdits,
      ...submission
    );
  }
};

const handleSaveToBranch = (
  newContent: string | ChatMessageNode["content"],
  attachments?: Asset[],
  virtualAttachments?: ChatMessageNode["virtualAttachments"],
  nativeArgumentEdits?: NativeArgumentEdit[],
  ...submission: MessageEditSubmission
) => {
  if (!props.readonly && props.message && props.sessionDetail) {
    return store.createBranchFromEdit(
      props.message.id,
      newContent,
      attachments,
      props.sessionDetail.id,
      virtualAttachments ? { virtualAttachments } : undefined,
      nativeArgumentEdits,
      ...submission
    );
  }
};

const handleRegenerate = (options?: GenerationOptions) => {
  if (!props.readonly && props.message && props.sessionDetail) {
    store.regenerateFromNode(props.message.id, {
      ...options,
      sessionId: props.sessionDetail.id,
    });
    handleClose(); // 重新生成通常会跳转到新分支，关闭弹窗体验更好
  }
};

const handleToggleEnabled = () => {
  if (!props.readonly && props.message && props.sessionDetail) {
    store.toggleNodeEnabled(props.message.id, props.sessionDetail.id);
  }
};

const handleDelete = () => {
  if (!props.readonly && props.message && props.sessionDetail) {
    store.deleteMessage(props.message.id, props.sessionDetail.id);
    handleClose();
  }
};

const handleUpdateRole = (role: MessageRole) => {
  if (!props.readonly && props.message && props.sessionDetail) {
    store.updateNodeData(props.message.id, { role }, props.sessionDetail.id);
  }
};

const handleContinue = (options?: GenerationOptions) => {
  if (props.readonly || !props.message || !props.sessionDetail) return;
  store.continueGeneration(props.message.id, {
    ...options,
    sessionId: props.sessionDetail.id,
  });
};
const handleCreateBranch = () => {
  if (props.readonly || !props.message || !props.sessionDetail) return;
  store.createBranch(props.message.id, props.sessionDetail.id);
};
const handleAnalyzeContext = () => {
  if (props.readonly || !props.message) return;
  store.contextAnalyzerNodeId = props.message.id;
  store.contextAnalyzerVisible = true;
};
const handleAbort = () => {
  if (!props.readonly && props.message)
    store.abortNodeGeneration(props.message.id);
};
const handleUpdateTranslation = (
  translation: NonNullable<ChatMessageNode["metadata"]>["translation"]
) => {
  if (props.readonly || !props.message || !props.sessionDetail) return;
  store.updateMessageTranslation(
    props.message.id,
    translation,
    props.sessionDetail.id
  );
};
const handleReparseTools = async (options?: GenerationOptions) => {
  if (props.readonly || !props.message || !props.sessionDetail) return;
  try {
    const accepted = await store.reparseNodeToolsInSession(
      props.message.id,
      props.sessionDetail.id,
      {
        temporaryModel:
          options?.modelId && options?.profileId
            ? { modelId: options.modelId, profileId: options.profileId }
            : null,
      }
    );
    if (accepted) customMessage.success("已提交工具重新解析");
  } catch (error) {
    errors.handle(error, { userMessage: error instanceof Error ? error.message : "工具重新解析失败，请重试" });
  }
};
const handleCompressToHere = async () => {
  if (
    props.readonly ||
    !props.message ||
    !props.sessionIndex ||
    !props.sessionDetail
  )
    return;
  const model = inputManager.getDraftSnapshot(
    props.sessionDetail.id
  ).temporaryModel;
  try {
    const result = await manualCompress(
      props.sessionIndex,
      props.sessionDetail,
      props.message.id,
      model ?? undefined
    );
    if (result.failureReason === "request-failed") {
      customMessage.error(
        result.error || "上下文压缩失败，请检查模型设置后重试"
      );
    }
  } catch (error) {
    errors.handle(error, { userMessage: "上下文压缩失败，请重试" });
  }
};
const handleScreenshot = (...args: [picks?: ScreenshotSelection]) => {
  if (props.message) emit("screenshot", props.message.id, ...args);
};

// --- 拖拽逻辑 ---
const popupRef = ref<HTMLElement | null>(null);
const headerRef = ref<HTMLElement | null>(null);
const { x, y, isDragging } = useDraggable(popupRef, {
  handle: headerRef,
  initialValue: props.initialPosition,
});

watch(
  () => props.visible,
  (isVisible) => {
    if (isVisible && !isDragging.value && props.initialPosition) {
      // 重置为自动高度以适应内容
      height.value = null;
      // 设置初始位置以便渲染和测量
      x.value = props.initialPosition.x;
      y.value = props.initialPosition.y;

      nextTick(() => {
        if (popupRef.value && props.initialPosition) {
          const popupRect = popupRef.value.getBoundingClientRect();
          const viewportWidth = window.innerWidth;
          const viewportHeight = window.innerHeight;

          // 调整位置
          let newX = props.initialPosition.x;
          let newY = props.initialPosition.y;

          if (newX + popupRect.width > viewportWidth) {
            newX = viewportWidth - popupRect.width - 20;
          }
          newX = Math.max(20, newX);

          if (newY + popupRect.height > viewportHeight) {
            newY = viewportHeight - popupRect.height - 20;
          }
          newY = Math.max(20, newY);

          x.value = newX;
          y.value = newY;

          // 如果内容导致溢出，则明确设置高度以触发滚动条
          const maxHeight = viewportHeight * 0.8;
          if (popupRect.height > maxHeight) {
            height.value = maxHeight;
          }
        }
      });
    }
  }
);

// --- 缩放逻辑 ---
const width = ref(600); // Initial width
const height = ref<number | null>(null); // Initial height is auto

const initResize = (e: MouseEvent) => {
  // 如果高度是自动的，在开始调整大小前捕获当前渲染的高度
  if (height.value === null && popupRef.value) {
    height.value = popupRef.value.offsetHeight;
  }

  const startX = e.clientX;
  const startY = e.clientY;
  const startWidth = width.value;
  const startHeight = height.value ?? 500; // Fallback if somehow null

  const doDrag = (moveEvent: MouseEvent) => {
    const newWidth = startWidth + moveEvent.clientX - startX;
    const newHeight = startHeight + moveEvent.clientY - startY;
    // 添加约束
    width.value = Math.max(500, newWidth);
    height.value = Math.max(300, newHeight);
  };

  const stopDrag = () => {
    window.removeEventListener("mousemove", doDrag);
    window.removeEventListener("mouseup", stopDrag);
    document.body.style.cursor = "";
  };

  window.addEventListener("mousemove", doDrag);
  window.addEventListener("mouseup", stopDrag);
  e.preventDefault();
  document.body.style.cursor = "se-resize";
};

// 为 ChatMessage 组件准备 props
const chatMessageProps = computed(() => {
  if (!props.message || !props.sessionIndex || !props.sessionDetail) {
    return null;
  }
  return {
    sessionIndex: props.sessionIndex,
    sessionDetail: props.sessionDetail,
    message: props.message,
    siblings: [props.message], // 传自身组成的数组，禁用分支切换
    currentSiblingIndex: 0, // 索引为0
    llmThinkRules: props.llmThinkRules,
    richTextStyleOptions: props.richTextStyleOptions,
    buttonVisibility: {
      copy: true,
      edit: !structuredSource.value,
      createBranch: true,
      delete: true,
      regenerate: true,
      toggleEnabled: true,
      abort: true,
      analyzeContext: true,
      exportBranch: true,
      moreMenu: true,
      translate: true,
    },
  };
});
</script>

<template>
  <div
    ref="popupRef"
    class="graph-node-detail-popup-wrapper"
    data-overlay-layer
    v-show="visible"
    :style="{
      zIndex,
      top: `${y}px`,
      left: `${x}px`,
      width: `${width}px`,
      height: height ? `${height}px` : 'auto',
    }"
  >
    <div class="graph-node-detail-popup">
      <div ref="headerRef" class="popup-header">
        <span class="title">节点详情</span>
        <button
          class="close-btn"
          aria-label="关闭节点详情"
          :disabled="chatMessage?.isSaving || compressionMessage?.isSaving"
          @click="handleClose"
        >
          <X :size="16" />
        </button>
      </div>
      <div class="detail-popup-content">
        <el-button
          v-if="!readonly && structuredSource"
          size="small"
          @click="sourceEditorOpen = true"
          >编辑组合消息来源</el-button
        >
        <template v-if="message?.metadata?.isCompressionNode">
          <CompressionMessage
            ref="compressionMessage"
            :session-index="sessionIndex"
            :session-detail="sessionDetail"
            :message="message"
            :readonly="readonly"
            @toggle-enabled="handleToggleEnabled"
            @delete="handleDelete"
            :on-edit="(content, operation) => handleEdit(content, undefined, undefined, undefined, operation)"
            @update-role="handleUpdateRole"
          />
        </template>
        <template v-else>
          <ChatMessage
            v-if="chatMessageProps"
            ref="chatMessage"
            v-bind="chatMessageProps"
            :readonly="readonly"
            :on-edit="handleEdit"
            :on-save-to-branch="handleSaveToBranch"
            @regenerate="handleRegenerate"
            @continue="handleContinue"
            @create-branch="handleCreateBranch"
            @toggle-enabled="handleToggleEnabled"
            @delete="handleDelete"
            @analyze-context="handleAnalyzeContext"
            @reparse-tools="handleReparseTools"
            @compress-to-here="handleCompressToHere"
            @update-translation="handleUpdateTranslation"
            @screenshot="handleScreenshot"
            @abort="handleAbort"
          />
        </template>
      </div>
      <PresetCompositionSourceEditor
        v-if="sourceEditorOpen && !readonly && message && structuredSource"
        v-model:visible="sourceEditorOpen"
        :agent-id="sourceAgentId"
        :message-id="message.id"
      />
      <div class="resize-handle" @mousedown="initResize"></div>
    </div>
  </div>
</template>

<style scoped>
.graph-node-detail-popup-wrapper {
  position: fixed;
  max-height: 80vh;
  display: flex; /* Make wrapper a flex container */
  flex-direction: column;
  /* Size is now controlled by JS */
}

.graph-node-detail-popup {
  display: flex;
  flex-direction: column;
  width: 100%;
  flex: 1; /* Allow this to grow and shrink */
  min-height: 0; /* Crucial for nested flex scrolling */
  background-color: var(--floating-card-bg);
  border: var(--border-width) solid var(--border-color);
  border-radius: 8px;
  box-shadow: var(--el-box-shadow-light);
  backdrop-filter: blur(var(--ui-blur));
  overflow: hidden; /* Ensures content respects border-radius */
}

.popup-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 8px 12px;
  background-color: var(--sidebar-bg);
  border-bottom: var(--border-width) solid var(--border-color);
  cursor: move;
  user-select: none;
}

.popup-header .title {
  font-weight: 500;
  color: var(--el-text-color-primary);
}

.close-btn {
  background: none;
  border: none;
  padding: 2px;
  border-radius: 4px;
  cursor: pointer;
  color: var(--el-text-color-secondary);
  display: flex;
  align-items: center;
  justify-content: center;
}

.close-btn:hover {
  background-color: color-mix(in srgb, var(--el-color-info) 22%, transparent);
  color: var(--el-text-color-primary);
}

.detail-popup-content {
  flex: 1;
  min-height: 0; /* Important for flexbox scrolling */
  overflow-y: auto;
  padding: 16px;
}

/* 覆盖内部 ChatMessage 的样式，使其与弹窗融合 */
.detail-popup-content :deep(.chat-message) {
  /* 在弹窗内，外层容器已提供 padding，故移除组件自身的 padding 以免双重边距 */
  padding: 0;
  /* 移除过渡效果 */
  transition: none;
}

/* 移除 ChatMessage 自带的边框层 (伪元素) */
.detail-popup-content :deep(.chat-message::after) {
  display: none;
}

/* 移除 ChatMessage 自带的背景层容器 */
.detail-popup-content :deep(.message-background-container) {
  display: none;
}

/* 适配 CompressionMessage 在弹窗中的样式 */
.detail-popup-content :deep(.compression-message) {
  margin: 0;
  padding: 0;
}

.detail-popup-content :deep(.compression-message::after) {
  display: none;
}

.resize-handle {
  position: absolute;
  bottom: 0;
  right: 0;
  width: 16px;
  height: 16px;
  cursor: se-resize;
  z-index: 1;
}

.resize-handle::after {
  content: "";
  position: absolute;
  bottom: 3px;
  right: 3px;
  width: 8px;
  height: 8px;
  border-bottom: 2px solid var(--el-text-color-placeholder);
  border-right: 2px solid var(--el-text-color-placeholder);
  opacity: 0.7;
  border-bottom-right-radius: 6px;
}
</style>
