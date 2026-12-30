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
import type { ScreenshotSelection } from "@/tools/llm-chat/components/screenshot/useMessageSelection";
import type { SessionMentions } from "@/shared/chat/session-mentions";
import MessageBackdrop from "./MessageBackdrop.vue";
import { getMessageText } from "../../../../shared/chat/content";

import { ref, computed, inject, defineAsyncComponent } from "vue";
const CanvasDelivery = defineAsyncComponent(
  () => import("./CanvasDelivery.vue")
);
const NovaDiaryGuide = defineAsyncComponent(
  () => import("./NovaDiaryGuide.vue")
);
const PresetCompositionSourceEditor = defineAsyncComponent(
  () =>
    import("@/tools/agent-manager/components/editors/PresetCompositionSourceEditor.vue")
);
import type { ChatMessageNode } from "../../../../shared/chat/types/message";
import type {
  ChatSessionIndex,
  ChatSessionDetail,
} from "../../../../shared/chat/session";
import type { Asset } from "@/types/asset-management";
import MessageHeader from "./MessageHeader.vue";
import NativeRecordCards from "./NativeRecordCards.vue";
import { useLlmChatStore } from "../../stores/llmChatStore";
import { hasNativeRecord, isRecordCall } from "../../utils/nativeRecords";
import MessageContent from "./MessageContent.vue";
import MessageMenubar from "./MessageMenubar.vue";
import {
  useMessageBodyPresence,
  useMessageToolbarPresence,
} from "../../composables/ui/useMessageReadingArea";
import { getStaticMessageText } from "../../composables/ui/useMessageHeightSource";
import MessageKnowledgeReference from "./MessageKnowledgeReference.vue";

import type { ButtonVisibility } from "../../types/ui";
import { useTranslation } from "../../composables/chat/useTranslation";
import { useChatSettings } from "../../composables/settings/useChatSettings";
import { customMessage } from "@/utils/customMessage";
import { resolveMessageDisplayStatus } from "../../../../shared/chat/message-status";
import {
  createMessageEditAttempt,
  type MessageEditHandler,
} from "../../utils/messageEditAttempt";

interface Props {
  continuous?: boolean;
  hideStatistics?: boolean;
  hideDiagnostics?: boolean;
  hideStreamingIndicator?: boolean;
  compactActions?: boolean;
  toolbarTarget?: HTMLElement | null;
  sessionIndex: ChatSessionIndex | null;
  sessionDetail: ChatSessionDetail | null;
  message: ChatMessageNode;
  siblings: ChatMessageNode[];
  currentSiblingIndex: number;
  llmThinkRules?: import("@/shared/rich-text/types").LlmThinkRule[];
  richTextStyleOptions?: import("@/shared/rich-text/types").RichTextRendererStyleOptions;
  buttonVisibility?: ButtonVisibility;
  messageDepth?: number;
  preparation?: string;
  isCompressed?: boolean; // 是否因为上下文压缩而视作禁用
  /** 是否隐藏消息头部内的头像（气泡模式外置头像场景使用） */
  hideHeaderAvatar?: boolean;
  /** 是否隐藏整个消息头部（气泡模式外置 header 场景使用） */
  hideHeader?: boolean;
  /** 气泡模式下让状态紧随消息名称 */
  inlineStatus?: boolean;
  /** 是否处于截图模式：隐藏 menubar,屏蔽 hover 边框变色 */
  screenshotMode?: boolean;
  /** 阻断所有消息写操作，用于会话只读透视 */
  readonly?: boolean;
  pairedToolResult?: ChatMessageNode;
  onEdit?: MessageEditHandler;
  onSaveToBranch?: MessageEditHandler;
}

type NativeArgumentEdit = import("@/shared/chat/native-tool-history").NativeArgumentEdit;
interface Emits {
  (e: "delete"): void;
  (e: "regenerate", options?: { modelId?: string; profileId?: string }): void;
  (e: "switch-sibling", direction: "prev" | "next"): void;
  (e: "switch-branch", nodeId: string): void;
  (e: "toggle-enabled"): void;
  (e: "abort"): void;
  (e: "continue", options?: { modelId?: string; profileId?: string }): void;
  (e: "create-branch"): void;
  (e: "analyze-context"): void;
  (
    e: "reparse-tools",
    options?: { modelId?: string; profileId?: string }
  ): void;
  (
    e: "update-translation",
    translation:
      | NonNullable<NonNullable<ChatMessageNode["metadata"]>["translation"]>
      | undefined
  ): void;
  (e: "screenshot", picks?: ScreenshotSelection): void;
  (e: "compress-to-here"): void;
}

const props = defineProps<Props>();
const emit = defineEmits<Emits>();
const { toolbarAnchor, toolbar, showToolbar, openContextMenu } =
  useMessageToolbarPresence();

// 翻译相关
const { translateText } = useTranslation();
const { settings } = useChatSettings();
const isTranslating = ref(false);
const translationContent = ref("");

// 编辑状态
const isEditing = ref(false);
const savingEdit = ref<"edit" | "branch">();
let editAttempt = createMessageEditAttempt();
const sourceEditorOpen = ref(false);

// 计算属性
const parentSessionReadOnly = inject(
  "isSessionReadOnly",
  computed(() => false)
);
const isSessionReadOnly = computed(
  () => props.readonly || parentSessionReadOnly.value
);
const isDisabled = computed(
  () => props.message.isEnabled === false || props.isCompressed
);
const isPresetDisplay = computed(
  () => props.message.metadata?.isPresetDisplay === true
);
const isLiveGreeting = computed(
  () =>
    props.message.metadata?.isGreeting === true &&
    props.message.metadata?.greetingLive === true
);

const messageDisplayStatus = computed(
  () =>
    resolveMessageDisplayStatus(props.message, props.preparation) ||
    props.message.status
);

const messageRef = ref<HTMLElement | null>(null);
const chatStore = useLlmChatStore();
const inlineRecords = computed(() =>
  !props.continuous && props.message.role === 'assistant' &&
  (hasNativeRecord(props.message, props.pairedToolResult) ||
    (!props.screenshotMode && chatStore.nativeToolPreviews?.get(props.message.id)?.calls.some(isRecordCall)))
);
const showMessageBody = useMessageBodyPresence(
  messageRef,
  () =>
    !!props.screenshotMode ||
    isEditing.value ||
    isTranslating.value ||
    getStaticMessageText(props.message) === undefined
);
// 开始编辑
const startEdit = () => {
  if (isSessionReadOnly.value || isEditing.value) return;
  if (props.message.presetComposition && props.message.metadata?.agentId) {
    sourceEditorOpen.value = true;
    return;
  }
  editAttempt = createMessageEditAttempt();
  isEditing.value = true;
};

const submitEdit = async (
  mode: "edit" | "branch",
  newContent: ChatMessageNode["content"],
  attachments?: Asset[],
  virtualAttachments?: ChatMessageNode["virtualAttachments"],
  nativeArgumentEdits?: NativeArgumentEdit[],
  mentions?: SessionMentions
) => {
  if (savingEdit.value || isSessionReadOnly.value || !isEditing.value) return;
  const save = mode === "edit" ? props.onEdit : props.onSaveToBranch;
  if (!save) return;
  savingEdit.value = mode;
  try {
    const input = [
      newContent,
      attachments,
      virtualAttachments,
      nativeArgumentEdits,
    ] as const;
    let sessionMentions: SessionMentions | undefined =
      props.message.metadata?.sessionMentions && mentions ? {} : undefined;
    if (mentions && Object.keys(mentions).length) {
      try {
        const resolved = await chatStore.resolveSessionMentions(mentions);
        sessionMentions = Object.fromEntries(
          Object.entries(resolved).map(
            ([key, { sessionId, label, pinnedLeafId }]) => [
              key,
              { sessionId, label, leafId: pinnedLeafId },
            ]
          )
        );
      } catch (error) {
        customMessage.error(
          error instanceof Error ? error.message : "引用分支已失效"
        );
        return;
      }
    }
    const operation = editAttempt(
      mode,
      props.sessionDetail?.id,
      props.message.id,
      ...input,
      sessionMentions
    );
    const job = save(...input, operation, sessionMentions);
    if (!job) return;
    await job;
    isEditing.value = false;
  } catch {
    // The tree command reports the failure. Keep the form and draft in place.
  } finally {
    savingEdit.value = undefined;
  }
};

// 事件处理函数（避免模板中的隐式 any）
const onRegenerate = (options?: { modelId?: string; profileId?: string }) => {
  if (!isSessionReadOnly.value) emit("regenerate", options);
};
const onContinue = (options?: { modelId?: string; profileId?: string }) => {
  if (!isSessionReadOnly.value) emit("continue", options);
};
const onSwitchSibling = (direction: "prev" | "next") => {
  if (!isSessionReadOnly.value) emit("switch-sibling", direction);
};
const onSwitchBranch = (nodeId: string) => {
  if (!isSessionReadOnly.value) emit("switch-branch", nodeId);
};

// 取消编辑
const cancelEdit = () => {
  if (!savingEdit.value) isEditing.value = false;
};

// 暴露给虚拟列表用于精确测量的 ref
const getElement = () => messageRef.value;

// 翻译消息
const handleTranslate = async (targetLang?: string) => {
  if (isSessionReadOnly.value || isTranslating.value) return;

  const content = getMessageText(props.message);
  if (!content.trim()) {
    customMessage.warning("消息内容为空，无法翻译");
    return;
  }

  // 确定目标语言
  const lang =
    targetLang || settings.value.translation.messageTargetLang || "Chinese";

  isTranslating.value = true;
  translationContent.value = "";

  try {
    const result = await translateText(
      content,
      (chunk) => {
        translationContent.value += chunk;
      },
      undefined,
      lang // 传递目标语言
    );

    // 翻译完成，发射事件更新消息节点
    const translation = {
      content: result,
      targetLang: lang,
      modelIdentifier: settings.value.translation.modelIdentifier,
      timestamp: Date.now(),
      displayMode: "both" as const, // 默认显示双语
      visible: true, // 翻译完成后默认显示
    };

    emit("update-translation", translation);
    customMessage.success("翻译完成");
  } catch (error) {
    // 错误已在 useTranslation 中处理
  } finally {
    isTranslating.value = false;
  }
};

// 切换翻译模式
const handleChangeTranslationMode = (mode: any) => {
  if (isSessionReadOnly.value || !props.message.metadata?.translation) return;

  const newTranslation = {
    ...props.message.metadata.translation,
    displayMode: mode,
  };

  emit("update-translation", newTranslation);
};

// 切换翻译显示状态
const handleToggleTranslationVisible = () => {
  if (isSessionReadOnly.value || !props.message.metadata?.translation) return;

  const newTranslation = {
    ...props.message.metadata.translation,
    visible: !props.message.metadata.translation.visible,
  };

  emit("update-translation", newTranslation);
};

// 暴露方法供父组件调用
defineExpose({
  isSaving: computed(() => !!savingEdit.value),
  openContextMenu,
  startEdit,
  getElement,
});
</script>

<template>
  <div
    ref="messageRef"
    :data-message-id="message.id"
    data-testid="chat-message"
    :data-message-role="message.role"
    :data-message-status="messageDisplayStatus"
    :data-agent-id="message.metadata?.agentId || undefined"
    :class="[
      'chat-message',
      `message-${message.role}`,
      {
        'has-inline-records': inlineRecords,
        'is-disabled': isDisabled,
        'is-preset-display': isPresetDisplay,
        'is-live-greeting': isLiveGreeting,
        'screenshot-mode': props.screenshotMode,
      },
    ]"
  >
    <!-- 气泡视觉层只承载消息内容；操作栏作为同级的外置区域，不占气泡内部空间。 -->
    <div class="message-surface" :class="{ 'chat-message-surface': !continuous }">
      <!-- 背景层：分块渲染以规避浏览器对大尺寸 backdrop-filter 的限制 -->
      <MessageBackdrop v-if="!continuous" class="chat-message-background" />

      <!-- 内容层：提高层级 -->
      <div
        class="message-inner"
        :class="{ 'chat-message-layout': !continuous }"
        data-testid="chat-message-status"
        :data-message-status="messageDisplayStatus"
      >
        <MessageHeader
          v-if="!hideHeader"
          :message="message"
          :preparation="preparation"
          :hide-avatar="hideHeaderAvatar"
          :inline-status="props.inlineStatus"
          :screenshot-mode="props.screenshotMode"
          :readonly="isSessionReadOnly"
        />

        <MessageKnowledgeReference
          v-if="message.knowledgeReference"
          :reference="message.knowledgeReference"
        />

        <MessageContent
          v-if="showMessageBody"
          :session-index="props.sessionIndex"
          :session-detail="props.sessionDetail"
          :message="message"
          :is-editing="isEditing"
          :saving-edit="savingEdit"
          :paired-tool-result="pairedToolResult"
          :is-translating="isTranslating"
          :translation-content="translationContent"
          :llm-think-rules="llmThinkRules"
          :rich-text-style-options="richTextStyleOptions"
          :message-depth="messageDepth"
          :hide-statistics="hideStatistics"
          :hide-diagnostics="hideDiagnostics"
          :hide-streaming-indicator="hideStreamingIndicator"
          :screenshot-mode="props.screenshotMode"
          :readonly="isSessionReadOnly"
          @save-edit="(...args) => submitEdit('edit', ...args)"
          @cancel-edit="cancelEdit"
          @save-to-branch="(...args) => submitEdit('branch', ...args)"
        />
        <NativeRecordCards
          v-if="inlineRecords && showMessageBody && !isEditing"
          :message="message"
          :session-detail="sessionDetail"
          :paired-tool-result="pairedToolResult"
          :screenshot-mode="screenshotMode"
        />
        <template
          v-if="
            message.role === 'assistant' &&
            !isSessionReadOnly &&
            !isEditing &&
            !screenshotMode
          "
        >
          <CanvasDelivery
            v-for="review in message.metadata?.canvasReviews"
            :key="review.draftId"
            :canvas-id="review.canvasId"
            :draft-id="review.draftId"
          />
        </template>
        <NovaDiaryGuide
          v-if="
            isLiveGreeting &&
            message.metadata?.greetingId === 'nova-arrival' &&
            !isSessionReadOnly &&
            !isEditing &&
            !screenshotMode
          "
          :key="message.id"
          :agent-id="message.metadata.agentId"
        />
      </div>
    </div>

    <!-- 外置操作栏使用零高度浮层，悬停和聚焦均不改变消息间距。 -->
    <Teleport :to="toolbarTarget ?? 'body'" :disabled="!toolbarTarget">
      <div
        ref="toolbarAnchor"
        class="menubar-wrapper"
        v-if="!isEditing && !props.screenshotMode && !isSessionReadOnly"
      >
        <MessageMenubar
          v-if="showToolbar"
          ref="toolbar"
          :compact="compactActions"
          :message="message"
          :siblings="props.siblings"
          :current-sibling-index="props.currentSiblingIndex"
          :button-visibility="props.buttonVisibility"
          :session-detail="props.sessionDetail"
          :session-index="props.sessionIndex"
          @edit="startEdit"
          @delete="emit('delete')"
          @regenerate="onRegenerate"
          @toggle-enabled="emit('toggle-enabled')"
          @switch="onSwitchSibling"
          @switch-branch="onSwitchBranch"
          @abort="emit('abort')"
          @continue="onContinue"
          @create-branch="emit('create-branch')"
          @analyze-context="emit('analyze-context')"
          @screenshot="emit('screenshot', $event)"
          @compress-to-here="emit('compress-to-here')"
          @reparse-tools="(opts: any) => emit('reparse-tools', opts)"
          @translate="handleTranslate"
          @change-translation-mode="handleChangeTranslationMode"
          @toggle-translation-visible="handleToggleTranslationVisible"
        />
      </div>
    </Teleport>
  </div>
  <PresetCompositionSourceEditor
    v-if="sourceEditorOpen && message.metadata?.agentId"
    v-model:visible="sourceEditorOpen"
    :agent-id="String(message.metadata.agentId)"
    :message-id="message.id"
  />
</template>

<style scoped>
.chat-message {
  display: flow-root; /* 创建 BFC，确保包含外置操作栏并让虚拟列表测得完整高度 */
  min-width: 0;
  /* 严禁在虚拟滚动的子项上使用高度相关的 transition，会导致测量偏移 */
}

/* 气泡视觉层：背景、边框和正文都在这里，外置操作栏不再属于气泡。 */
.message-surface {
  --message-backdrop-blur: var(--chat-message-bg-blur, var(--ui-blur));
  position: relative;
  display: flow-root;
  padding: var(--chat-message-padding, 16px);
  border-radius: var(--chat-message-radius, var(--_chat-default-radius, 8px));
}

.message-surface > .message-background-container {
  transform: translateZ(0);
}

/* 独立的边框层：避免被 overflow: hidden 裁剪圆角 */
.message-surface::after {
  content: "";
  position: absolute;
  inset: 0;
  z-index: 2;
  pointer-events: none;
  border-radius: inherit;
  border: var(--border-width) solid var(--chat-message-border-color, var(--border-color));
  transition: border-color 0.2s;
}

/* 内容层样式 */
.message-inner {
  position: relative;
  z-index: 1;
}

/* Hover 效果迁移：hover 父容器，改变独立边框层的颜色 */
.chat-message:hover .message-surface::after {
  border-color: var(--primary-color);
}

.chat-message.is-live-greeting .message-surface::after {
  border-color: color-mix(
    in srgb,
    var(--primary-color) 45%,
    var(--border-color)
  );
  border-style: dashed;
}

/* 悬停或键盘聚焦时显示操作栏；弹层归还的鼠标焦点保留在入口。 */
.chat-message:hover .menubar-wrapper,
.chat-message:has(:focus-visible) .menubar-wrapper,
.chat-message:has(.message-menubar.has-open-popover) .menubar-wrapper {
  opacity: 1;
}

.menubar-wrapper {
  position: sticky;
  /* 抵消列表底部留白，让吸附位置以可视区底边为准。 */
  bottom: calc(0px - var(--message-list-bottom-space, 0px));
  display: flex;
  justify-content: flex-end;
  align-items: flex-end;
  height: 0;
  z-index: 10;
  padding-right: 12px;

  opacity: 0;
  transition: opacity 0.2s ease;
  pointer-events: none; /* 避免透明层阻挡点击 */
}

.menubar-wrapper > * {
  /* 卡片模式与右侧留白保持一致；气泡模式在 MessageList 中覆写外置偏移。 */
  transform: translateY(-12px);
  pointer-events: none;
}

.chat-message:hover .menubar-wrapper > *,
.chat-message:has(:focus-visible) .menubar-wrapper > *,
.chat-message:has(.message-menubar.has-open-popover) .menubar-wrapper > *,
.chat-message:hover .menubar-wrapper::before,
.chat-message:has(:focus-visible) .menubar-wrapper::before {
  pointer-events: auto;
}

/* 禁用状态样式 */
.chat-message.is-disabled {
  opacity: 0.5;
}

.chat-message.is-disabled :deep(.message-text) {
  color: var(--text-color-light);
}
</style>
