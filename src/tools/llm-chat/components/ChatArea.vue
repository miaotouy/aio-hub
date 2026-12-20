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
import type { VirtualTextAttachment } from "@/shared/chat/types/virtual-attachment";
import {
  ref,
  computed,
  toRef,
  onMounted,
  watch,
  shallowRef,
  defineAsyncComponent,
} from "vue";
import { useElementSize } from "@vueuse/core";
import type { ChatMessageNode } from "../../../shared/chat/types/message";
import { getBranchExportPath } from "@/shared/chat/export-content";
import type { Asset } from "@/types/asset-management";
import type { KnowledgeReference } from "@/shared/knowledge/types";
import { useDetachedManager } from "@/composables/useDetachedManager";
import { createModuleLogger } from "@utils/logger";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import ChatAreaHeader from "./ChatAreaHeader.vue";
import {
  buildSessionNavigation,
  sessionNavigationTitle,
} from "../composables/sidebar/sessionNavigation";
import { customMessage } from "@/utils/customMessage";
import { useAgentStore } from "@/tools/agent-manager/stores/agentStore";
import { gettingStarted } from "@/tools/interactive-guide/gettingStarted";
import { useChatEntryPreparation } from "../composables/ui/useChatEntryPreparation";
import MessageList from "./message/MessageList.vue";
import MessageInput from "./message-input/MessageInput.vue";
import ToolCallingApprovalBar from "./message-input/ToolCallingApprovalBar.vue";
import MessageNavigator from "./message/MessageNavigator.vue";
import EditUserProfileDialog from "@/tools/user-profile-manager/components/user-profile/EditUserProfileDialog.vue";
import EditAgentDialog from "@/tools/agent-manager/components/management/EditAgentDialog.vue";
import ChatSettingsDialog from "./settings/ChatSettingsDialog.vue";
import FlowTreeGraph from "./conversation-tree-graph/flow/FlowTreeGraph.vue";
import ChatSearchPanel from "./search/ChatSearchPanel.vue";
import ShareScreenshotDialog from "./screenshot/ShareScreenshotDialog.vue";
// 获取智能体和模型信息
import { useChatSettings } from "../composables/settings/useChatSettings";
import { useLlmChatUiState } from "../composables/ui/useLlmChatUiState";
import { useLlmChatStore } from "../stores/llmChatStore";
import { useMessageInputStore } from "../stores/messageInputStore";
import { useWindowSyncBus } from "@/composables/useWindowSyncBus";
import { mergeStyleOptions } from "@/tools/rich-text-renderer/utils/styleUtils";
import { isEqual } from "lodash-es";
import { initAgentAssetCache } from "../utils/agentAssetUtils";
import { useTaskReceiptMessages } from "../composables/ui/useTaskReceiptMessages";
import { provideChatAreaContext } from "../composables/useChatAreaContext";

const QuickActionManagerDialog = defineAsyncComponent(
  () => import("./quick-action/QuickActionManagerDialog.vue")
);

const logger = createModuleLogger("ChatArea");
const errorHandler = createModuleErrorHandler("ChatArea");

interface Props {
  messages?: ChatMessageNode[];
  isSending?: boolean;
  disabled?: boolean;
  isDetached?: boolean; // 是否在悬浮窗中
  currentAgentId?: string; // 当前智能体 ID
  currentModelId?: string; // 当前模型 ID
}

interface Emits {
  (
    e: "send",
    payload: {
      content: string;
      attachments?: Asset[];
      virtualAttachments?: VirtualTextAttachment[];
      temporaryModel?: any; // 保持与 LlmChat.vue 一致
      knowledgeReference?: KnowledgeReference | null;
      disableMacroParsing?: boolean;
    }
  ): void;
  (e: "abort", nodeId: string): void;
  (e: "drag-start", event: MouseEvent): void;
  (e: "detach"): void;
  (
    e: "complete-input",
    content: string,
    options?: { modelId?: string; profileId?: string }
  ): void;
  (e: "select-continuation-model"): void;
  (e: "clear-continuation-model"): void;
}

const props = withDefaults(defineProps<Props>(), {
  messages: () => [],
  isSending: false,
  disabled: true,
  isDetached: false,
});
const emit = defineEmits<Emits>();

const chatContentRef = ref<HTMLDivElement>();
const { width: chatContentWidth } = useElementSize(chatContentRef);
const chatAreaHeaderRef = ref<InstanceType<typeof ChatAreaHeader>>();
const messageListRef = ref<InstanceType<typeof MessageList>>();
const treeGraphRef = ref<InstanceType<typeof FlowTreeGraph>>();
// 截图分享弹窗状态
const screenshotDialogVisible = ref(false);
const screenshotFocusMessageId = ref<string | undefined>(undefined);
const screenshotMessages = shallowRef<ChatMessageNode[]>([]);
const handleScreenshot = (messageId: string) => {
  const session = llmChatStore.currentSessionDetail;
  screenshotMessages.value =
    session && !finalMessages.value.some((message) => message.id === messageId)
      ? getBranchExportPath(session, messageId, true)
      : finalMessages.value;
  screenshotFocusMessageId.value = messageId;
  screenshotDialogVisible.value = true;
};

// 暴露消息区当前宽度给截图对话框, 用于 auto 模式快照 (采样时拿, 不维护响应式引用)
const getMessageAreaWidth = (): number => {
  return messageListRef.value?.getMessageAreaWidth() ?? 0;
};

const GuideReader = defineAsyncComponent(
  () => import("@/tools/interactive-guide/GuideReader.vue")
);
const agents = useAgentStore();
const { ensureChatEntryReady } = useChatEntryPreparation();
const bus = useWindowSyncBus();
const { viewMode } = useLlmChatUiState();
const llmChatStore = useLlmChatStore();
const { loadSettings, settings } = useChatSettings();

// ----- 消息事件处理 -----
// ChatArea 现在是一个纯粹的视图组件，只负责接收 props 和发出 emits
// 所有分离逻辑都由 DetachedComponentContainer 通过适配器注入
const finalMessages = useTaskReceiptMessages(() => props.messages);
const finalIsSending = toRef(props, "isSending");
const screenshotDefaultFileName = computed(() => {
  const session = llmChatStore.currentSession;
  const baseTitle = (session?.name ?? "").trim() || "AIO-Hub-Chat";
  return `${baseTitle}-分享.png`;
});
const finalDisabled = toRef(props, "disabled");
const finalCurrentAgentId = toRef(props, "currentAgentId");
const finalCurrentModelId = toRef(props, "currentModelId");

const chatAreaContext = provideChatAreaContext({
  currentAgentId: finalCurrentAgentId,
  currentModelId: finalCurrentModelId,
});
const {
  currentAgent,
  currentModel,
  effectiveUserProfile,
  showEditAgentDialog,
  initialEditLocation,
  showEditProfileDialog,
  showQuickActionManager,
  showChatSettings,
  showSearchPanel,
  handleEditAgent,
  handleSaveAgent,
} = chatAreaContext;

// 计算用户消息的样式配置
const userRichTextStyleOptions = computed(() => {
  const profile = effectiveUserProfile.value;
  // 如果用户档案设置为自定义样式，则使用档案中的配置（合并全局样式）
  if (profile && profile.richTextStyleBehavior === "custom") {
    const globalStyle = settings.value.uiPreferences.markdownStyle;
    const userStyle = profile.richTextStyleOptions;
    return mergeStyleOptions(globalStyle, userStyle);
  }
  // 否则返回 undefined，MessageList 会自动回退到智能体样式
  return undefined;
});

// 计算最终的消息样式配置（合并全局设置和 Agent 设置）
const finalMessageStyleOptions = computed(() => {
  const globalStyle = settings.value.uiPreferences.markdownStyle;
  const agentStyle = currentAgent.value?.richTextStyleOptions;
  return mergeStyleOptions(globalStyle, agentStyle);
});

const { detachedComponents } = useDetachedManager();
const searchMessages = computed(() => {
  if (viewMode.value !== "force-graph") return finalMessages.value;
  const session = llmChatStore.currentSessionDetail;
  return session
    ? Object.values(session.nodes).filter(
        (node) => node.id !== session.rootNodeId
      )
    : [];
});
const handleSearchSelect = (messageId: string) => {
  if (viewMode.value === "force-graph") {
    treeGraphRef.value?.locateNode(messageId);
  } else {
    messageListRef.value?.scrollToMessageId(messageId);
  }
};

// 滚动阻断：防止任何意外的滚动位移（如内部 scrollIntoView 穿透）导致容器偏移
const handleContainerScroll = (e: Event) => {
  const el = e.currentTarget as HTMLElement;
  if (el.scrollTop !== 0) el.scrollTop = 0;
  if (el.scrollLeft !== 0) el.scrollLeft = 0;
};

const fullChild = computed(() =>
  llmChatStore.currentSession?.subAgent ? llmChatStore.currentSession : null
);
const parentSession = computed(() => {
  const child = fullChild.value;
  if (!child) return undefined;
  const navigation = buildSessionNavigation(llmChatStore.sessions);
  const parent = navigation.parent.get(child.id);
  return parent ? navigation.byId.get(parent) : undefined;
});
async function returnToParent() {
  if (!parentSession.value) return;
  try {
    await llmChatStore.switchSession(parentSession.value.id);
  } catch {
    customMessage.error("父会话暂时无法打开，请刷新后重试");
  }
}

const isInputVisible = computed(() => {
  // 只要输入框被独立分离出去，无论 ChatArea 在主窗口还是悬浮窗，都应隐藏内部的输入框。
  const isInputDetached = detachedComponents.value.includes(
    "llm-chat:chat-input"
  );
  logger.info("MessageInput 分离状态检查", {
    isInputDetached,
    isChatAreaDetached: props.isDetached,
    allDetached: detachedComponents.value,
  });
  return !isInputDetached;
});

// ----- 渲染配置引用稳定化 -----
// 防止切换智能体/保存配置时，即使内容未变也因引用变化触发全量重渲染
const stableLlmThinkRules = shallowRef(currentAgent.value?.llmThinkRules);
watch(
  () => currentAgent.value?.llmThinkRules,
  (newRules) => {
    if (!isEqual(newRules, stableLlmThinkRules.value)) {
      stableLlmThinkRules.value = newRules;
    }
  },
  { immediate: true }
);

const stableMessageStyleOptions = shallowRef(finalMessageStyleOptions.value);
watch(finalMessageStyleOptions, (newOptions) => {
  if (!isEqual(newOptions, stableMessageStyleOptions.value)) {
    stableMessageStyleOptions.value = newOptions;
  }
});

const stableUserRichTextStyleOptions = shallowRef(
  userRichTextStyleOptions.value
);
watch(userRichTextStyleOptions, (newOptions) => {
  if (!isEqual(newOptions, stableUserRichTextStyleOptions.value)) {
    stableUserRichTextStyleOptions.value = newOptions;
  }
});

const handleSendMessage = (payload: {
  content: string;
  attachments?: Asset[];
  virtualAttachments?: VirtualTextAttachment[];
  temporaryModel?: any;
  knowledgeReference?: KnowledgeReference | null;
  disableMacroParsing?: boolean;
}) => emit("send", payload);
const handleCompleteInput = (
  content: string,
  options?: { modelId?: string; profileId?: string }
) => emit("complete-input", content, options);

// ----- 内容宽度限制样式 -----
const contentWidthStyle = computed(() => {
  if (!settings.value.uiPreferences.enableContentWidthLimit) {
    return {};
  }
  const maxWidth = settings.value.uiPreferences.contentMaxWidth ?? 800;
  return {
    width: "100%",
    maxWidth: `${maxWidth}px`,
    alignSelf: "center",
  };
});

// ----- MessageNavigator 相关 -----
// 获取滚动容器引用
const scrollElement = computed(() => {
  return messageListRef.value?.getScrollElement() ?? null;
});

// 追踪是否有新消息
const hasNewMessages = ref(false);
const previousMessageCount = ref(finalMessages.value.length);

// 监听消息变化以更新新消息标记
watch(
  () => finalMessages.value.length,
  (newCount) => {
    if (newCount > previousMessageCount.value) {
      // 检查是否在底部附近
      const element = scrollElement.value;
      if (element) {
        const { scrollTop, scrollHeight, clientHeight } = element;
        const isNearBottom = scrollHeight - scrollTop - clientHeight < 100;
        if (!isNearBottom) {
          hasNewMessages.value = true;
        }
      }
    }
    previousMessageCount.value = newCount;
  }
);

// 导航器事件处理
const handleScrollToTop = () => {
  hasNewMessages.value = false;
  messageListRef.value?.scrollToTop();
};

const handleScrollToBottom = () => {
  hasNewMessages.value = false;
  messageListRef.value?.scrollToEnd();
};

const handleScrollToNext = () => {
  messageListRef.value?.scrollToNext();
};

const handleScrollToPrev = () => {
  messageListRef.value?.scrollToPrev();
};

const isReady = ref(false);

// ----- 键盘导航 -----
const handleKeyDown = (e: KeyboardEvent) => {
  // 处理 Ctrl+F 搜索快捷键 (无论焦点在哪里，只要在 ChatArea 内)
  // 但如果焦点在 CodeMirror 编辑器内，则让编辑器自己处理搜索
  if ((e.ctrlKey || e.metaKey) && e.key === "f") {
    const target = e.target as HTMLElement;
    const isInCodeMirror = target.closest(".cm-editor");
    if (!isInCodeMirror) {
      e.preventDefault();
      showSearchPanel.value = !showSearchPanel.value;
      return;
    }
    // 焦点在 CodeMirror 内，不拦截，让编辑器自己的搜索面板处理
    return;
  }

  // 检查焦点是否在输入框或其他可编辑元素上
  const target = e.target as HTMLElement;
  const isEditableElement =
    target.tagName === "INPUT" ||
    target.tagName === "TEXTAREA" ||
    target.isContentEditable;

  // 如果焦点在可编辑元素上，不拦截键盘事件
  if (isEditableElement) {
    return;
  }

  // 只处理上下箭头键
  if (e.key === "ArrowUp") {
    e.preventDefault(); // 阻止默认的缓慢滚动
    handleScrollToPrev();
  } else if (e.key === "ArrowDown") {
    e.preventDefault(); // 阻止默认的缓慢滚动
    handleScrollToNext();
  }
};

onMounted(async () => {
  // 1. 初始化智能体资产缓存 (必须在渲染内容前完成，以支持同步解析)
  try {
    await initAgentAssetCache();
    logger.info("智能体资产缓存已初始化");
  } catch (error) {
    errorHandler.error(error, "初始化智能体资产缓存失败");
  }

  // 2. 加载聊天设置
  await loadSettings();
  logger.info("聊天设置已加载");

  isReady.value = true;

  // 注册来自同步总线的 UI 请求处理器 (使用独立的 llm-chat-ui 命名空间，避免覆盖核心逻辑)
  // 无论在什么类型的窗口，只要 ChatArea 存在，就应该响应这些 UI 操作请求
  bus.onActionRequest("llm-chat-ui", async (action, data) => {
    if (action === "select-continuation-model") {
      logger.info("收到续写模型选择 UI 请求");
      emit("select-continuation-model");
      return true;
    } else if (action === "select-temporary-model") {
      logger.info("收到临时模型选择 UI 请求");
      const inputStore = useMessageInputStore();
      inputStore.handleSelectTemporaryModel();
      return true;
    } else if (action === "open-agent-settings") {
      logger.info("收到打开智能体设置 UI 请求", data);
      handleEditAgent(data?.location);
      return true;
    } else if (action === "open-quick-action-manager") {
      logger.info("收到打开快捷操作管理 UI 请求");
      showQuickActionManager.value = true;
      return true;
    }
    return null;
  });

  logger.info("ChatArea mounted", {
    props: {
      messagesCount: props.messages?.length,
      isSending: props.isSending,
      disabled: props.disabled,
      isDetached: props.isDetached,
      currentAgentId: props.currentAgentId,
      currentModelId: props.currentModelId,
    },
    agent: currentAgent.value?.name,
    model: currentModel.value?.name,
  });

  // 监视 props.messages 的数量变化，用于调试
  watch(
    () => props.messages?.length,
    (newCount) => {
      logger.debug("ChatArea props.messages 数量更新", {
        newCount,
        // 只打印第一条消息的内容以避免日志过长
        firstMessageContent:
          props.messages && props.messages.length > 0
            ? props.messages[0].content
            : "N/A",
      });
    },
    { immediate: true }
  );
});
defineExpose({
  headerRef: chatAreaHeaderRef,
  scrollToMessage: handleSearchSelect,
});
</script>

<template>
  <div
    v-if="isReady"
    class="chat-area-container"
    tabindex="0"
    @keydown="handleKeyDown"
    @scroll="handleContainerScroll"
  >
    <!-- 主内容区 -->
    <div class="main-content">
      <!-- 对话内容区 -->
      <div
        ref="chatContentRef"
        class="chat-content"
        :class="{ 'has-child-session': fullChild }"
      >
        <ChatAreaHeader
          ref="chatAreaHeaderRef"
          :container-width="chatContentWidth"
          :is-detached="props.isDetached"
          @drag-start="emit('drag-start', $event)"
          @detach="emit('detach')"
        />

        <div v-if="fullChild" class="child-session-banner">
          <el-button
            v-if="parentSession"
            text
            size="small"
            @click="returnToParent"
            >返回父会话</el-button
          >
          <span v-else class="child-session-owner">父会话不可用</span>
          <span
            class="child-session-title"
            :title="sessionNavigationTitle(fullChild)"
          >
            子会话 · {{ sessionNavigationTitle(fullChild) }}
          </span>
        </div>

        <!-- 消息列表容器 - 用于弹性布局 -->
        <GuideReader
          v-if="
            bus.windowType === 'main' &&
            !llmChatStore.currentSessionId &&
            !agents.agents.length &&
            !finalMessages.length &&
            llmChatStore.sessionRecovery.status === 'ready'
          "
          :guide="gettingStarted"
          embedded
          @choose="ensureChatEntryReady({ promptForModel: true })"
        />
        <div v-else class="message-list-wrapper">
          <!-- 根据 viewMode 动态渲染不同的视图 -->
          <template v-if="viewMode === 'linear'">
            <!-- 消息列表 -->
            <MessageList
              ref="messageListRef"
              :session-index="llmChatStore.currentSession"
              :session-detail="llmChatStore.currentSessionDetail"
              :messages="finalMessages"
              :readonly="!!fullChild"
              :llm-think-rules="stableLlmThinkRules"
              :rich-text-style-options="stableMessageStyleOptions"
              :user-rich-text-style-options="stableUserRichTextStyleOptions"
              :style="contentWidthStyle"
              @screenshot="handleScreenshot"
            />

            <!-- 消息导航器 -->
            <MessageNavigator
              v-if="settings.uiPreferences.showMessageNavigator"
              :scroll-element="scrollElement"
              :message-count="messageListRef?.navigationPoints.length ?? 0"
              :points="messageListRef?.navigationPoints"
              :compact="messageListRef?.isCompactMode"
              :current-index="messageListRef?.navigationIndex"
              :has-new-messages="hasNewMessages"
              @seen-new-messages="hasNewMessages = false"
              @scroll-to-top="handleScrollToTop"
              @scroll-to-bottom="handleScrollToBottom"
              @scroll-to-next="handleScrollToNext"
              @scroll-to-prev="handleScrollToPrev"
              @navigate="messageListRef?.scrollToMessageId($event)"
            />
          </template>

          <!-- V2 树图视图 (力导向布局) -->
          <template v-else-if="viewMode === 'force-graph'">
            <div class="force-graph-container conversation-tree-graph-box">
              <FlowTreeGraph
                ref="treeGraphRef"
                :readonly="!!fullChild"
                :session="llmChatStore.currentSessionDetail"
                @screenshot="handleScreenshot"
              />
            </div>
          </template>
        </div>

        <!-- 工具调用确认栏：后台与窗口请求共享处理入口 -->
        <ToolCallingApprovalBar
          v-if="!fullChild"
          :show-window-requests="isInputVisible"
          :waiting="
            llmChatStore.currentSessionWaitingApproval ||
            (isDetached && finalIsSending)
          "
          :style="contentWidthStyle"
        />

        <!-- 输入框 -->
        <MessageInput
          v-if="isInputVisible && !fullChild"
          class="chat-message-input"
          :disabled="finalDisabled"
          @send="handleSendMessage"
          @abort="emit('abort', $event)"
          @complete-input="handleCompleteInput"
          @select-continuation-model="emit('select-continuation-model')"
          @clear-continuation-model="emit('clear-continuation-model')"
          @open-agent-settings="handleEditAgent"
          :search-open="showSearchPanel"
          :search-available="true"
          @toggle-search="showSearchPanel = !showSearchPanel"
          :style="contentWidthStyle"
        />
      </div>
    </div>

    <!-- 编辑智能体对话框 -->
    <EditAgentDialog
      :visible="showEditAgentDialog"
      mode="edit"
      :agent="currentAgent"
      :initial-location="initialEditLocation"
      sync-to-chat
      @update:visible="showEditAgentDialog = $event"
      :save-agent="handleSaveAgent"
    />

    <!-- 编辑用户档案对话框 -->
    <EditUserProfileDialog
      :visible="showEditProfileDialog"
      :profile="effectiveUserProfile || null"
      @update:visible="showEditProfileDialog = $event"
    />

    <!-- 聊天设置对话框 -->
    <ChatSettingsDialog
      :visible="showChatSettings"
      @update:visible="showChatSettings = $event"
    />

    <!-- 搜索面板 -->
    <ChatSearchPanel
      v-if="showSearchPanel"
      :messages="searchMessages"
      @select="handleSearchSelect"
      @close="showSearchPanel = false"
    />

    <!-- 快捷操作管理弹窗 -->
    <QuickActionManagerDialog
      v-if="showQuickActionManager"
      v-model:visible="showQuickActionManager"
    />

    <!-- 消息截图分享弹窗 -->
    <ShareScreenshotDialog
      v-model:visible="screenshotDialogVisible"
      :messages="screenshotMessages"
      :session-index="llmChatStore.currentSession"
      :session-detail="llmChatStore.currentSessionDetail"
      :initial-focus-message-id="screenshotFocusMessageId"
      :llm-think-rules="stableLlmThinkRules"
      :rich-text-style-options="stableMessageStyleOptions"
      :user-rich-text-style-options="stableUserRichTextStyleOptions"
      :default-file-name="screenshotDefaultFileName"
      :get-message-area-width="getMessageAreaWidth"
      :get-process-choices="
        () => messageListRef?.getProcessChoices() ?? new Map()
      "
    />
  </div>
</template>

<style scoped>
.has-child-session {
  --chat-message-top-space: 24px;
}
.chat-content:has(> .guide-reader) :deep(.chat-header),
.has-child-session :deep(.chat-header) {
  position: relative;
  flex: none;
  margin-inline: -12px;
}
.has-child-session .message-list-wrapper::before {
  height: 22px;
}
.child-session-banner {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 6px 12px;
  border-bottom: 1px solid var(--border-color);
  font-size: 12px;
}
.child-session-title {
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.child-session-owner {
  flex: none;
  color: var(--text-color-secondary, var(--text-color-light));
}

.chat-area-container {
  position: relative;
  display: flex;
  flex-direction: column;
  height: 100%;
  overflow: hidden;
  /* 彻底阻断滚动链，并开启渲染隔离 */
  overscroll-behavior: none;
  contain: size layout style;
}

/* flex 容器通用样式 */
.main-content,
.chat-content {
  display: flex;
  flex: 1;
  min-width: 0;
  min-height: 0;
  /* 提升层级，确保在壁纸之上 */
  position: relative;
  z-index: 1;
  /* background-color: var(--card-bg); */
}

/* 分离模式下，如果启用了壁纸，可以让内容背景稍微透明一点，或者保持 card-bg (本身就是半透明的) */
/* 这里我们不做特殊处理，直接依赖 card-bg 的透明度 */

.main-content {
  overflow: hidden;
}

/* 消息列表容器 - 弹性增长，占据所有剩余空间 */
.message-list-wrapper {
  position: relative;
  display: flex;
  flex-direction: column;
  flex: 1 1 0%; /* 强制 flex-basis 为 0 */
  min-height: 0;
  height: 0; /* 确保在 flex 布局中高度被严格限制 */
  overflow: hidden; /* 防止内容溢出 */
  /* 布局隔离：防止内部滚动传播到上层容器 */
  overscroll-behavior: contain;
  contain: size layout style;
}

/* 使用伪元素叠加层实现顶部渐隐，避免 mask 与 backdrop-filter 冲突 */
.message-list-wrapper::before {
  content: "";
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 60px; /* 渐变的高度 */
  /* 关键：从 var(--card-bg) 开始渐变，它本身就包含了UI透明度 */
  background: linear-gradient(to bottom, var(--card-bg) 20%, transparent 100%);
  pointer-events: none; /* 允许鼠标事件穿透 */
  z-index: 2; /* 确保在消息列表内容之上 */
}

.chat-content {
  flex-direction: column;
  padding: 0 12px 12px; /* 左右和底部保留边距 */
  /* overflow: hidden; */ /* 解除限制，让 MessageList 可以滚动 */
}

/* MessageInput 两侧边距，增强层次感 */
.chat-message-input {
  margin-left: 8px;
  margin-right: 8px;
  padding-left: 8px;
  padding-right: 8px;
  flex-shrink: 0; /* 关键：防止输入框被压缩 */
}

.conversation-tree-graph-box {
  padding: 0 30px;
  box-sizing: border-box;
}

.force-graph-container {
  height: 100%;
  width: 100%;
}
</style>
