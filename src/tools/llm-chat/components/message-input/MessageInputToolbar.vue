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

<script lang="ts">
// Re-export for backward compatibility
export type { InputToolbarSettings } from "../../stores/messageInputStore";
</script>

<script setup lang="ts">
import type { AgentEditorLocation } from "@/presentation/agent-editor";
import { useLlmChatUiState } from "@/tools/llm-chat/composables/ui/useLlmChatUiState";
import { useElementSize } from "@vueuse/core";
import { ArrowUp, MoreHorizontal, LoaderCircle } from "lucide-vue-next";
import { WebCanvasIcon } from "@aiohub/tool-icons";
import MacroInputPanel from "./MacroInputPanel.vue";
import MiniCanvasControl from "./MiniCanvasControl.vue";
import MiniSessionList from "./MiniSessionList.vue";
import MiniToolCallingSettings from "./MiniToolCallingSettings.vue";
import VcpConnectionWarning from "./toolbar/VcpConnectionWarning.vue";
import GenerationPreparationStatus from "./GenerationPreparationStatus.vue";
import QuickActionsBar from "./toolbar/QuickActionsBar.vue";
import ToolbarMoreMenu from "./toolbar/ToolbarMoreMenu.vue";
import InputSettingsPanel from "./toolbar/InputSettingsPanel.vue";
import { useInputPanel } from "@/composables/useInputPanel";
import {
  describeContext,
  type ToolbarUsage,
} from "@/shared/chat/context-usage-display";
import ToolbarStatusCapsules from "./toolbar/ToolbarStatusCapsules.vue";
import KnowledgeReferencePanel from "./KnowledgeReferencePanel.vue";
import type { ContextPreviewData } from "../../../../shared/chat/context";
import { useQuickActionStore } from "../../stores/quickActionStore";
import { useAgentStore } from "@/tools/agent-manager/stores/agentStore";
import ToolbarActionButton from "./toolbar/ToolbarActionButton.vue";
import {
  resolveInputToolbarActions,
  type ToolbarAction,
} from "./toolbar/inputToolbarActions";
import {
  normalizeInputToolbarLayout,
  partitionToolbarActions,
  visibleToolbarActionCount,
} from "../../../../shared/chat/input-toolbar";
import { useActiveQuickActionSets } from "../../composables/input/useActiveQuickActionSets";
import { CHAT_WORKSPACE_CONTEXT } from "../../types/workspaceContext";
import { useChatWorkspace } from "../../composables/ui/useChatWorkspace";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { useCanvasStore } from "@/tools/web-canvas/stores/canvasStore";
import { useWindowSyncBus } from "@/composables/useWindowSyncBus";
import { customMessage } from "@/utils/customMessage";
import { useChatSettings } from "../../composables/settings/useChatSettings";
import { useIsVcpChannel } from "../../composables/useIsVcpChannel";
import { useMessageInputStore } from "../../stores/messageInputStore";

import {
  computed,
  inject,
  ref,
  onMounted,
  onBeforeUnmount,
  defineAsyncComponent,
  watch,
  type Component,
} from "vue";
import { storeToRefs } from "pinia";
import { useChatContext } from "../../composables/chat/useChatContext";

const QuickActionManagerDialog = defineAsyncComponent(
  () => import("../quick-action/QuickActionManagerDialog.vue")
);

const quickActionManagerVisible = ref(false);

interface Props {
  isDetached?: boolean;
  isExpanded: boolean;
  compactStatistics: boolean;
  isStreamingEnabled: boolean;
  contextStats: ContextPreviewData["statistics"] | null;
  requestUsage?: ToolbarUsage;
  contextStatsError?: string | null;
  contextStatsLoading?: boolean;
  inputText: string;
  isProcessingAttachments: boolean;
  hasAttachments: boolean;
  isTranslating?: boolean;
  translationEnabled?: boolean;
  isCompressing?: boolean;
  isCompleting?: boolean;
  isInputHeightLocked?: boolean;
  searchOpen?: boolean;
  searchAvailable?: boolean;
}

const props = withDefaults(defineProps<Props>(), {
  isTranslating: false,
  translationEnabled: false,
  isCompressing: false,
  isCompleting: false,
  isInputHeightLocked: false,
  searchOpen: false,
  searchAvailable: false,
});

const emit = defineEmits<{
  (e: "new-text-attachment"): void;
  (e: "retry-context-stats"): void;
  (e: "toggle-streaming"): void;
  (e: "toggle-expand"): void;
  (e: "unlock-input-height"): void;
  (e: "open-agent-settings", location?: AgentEditorLocation): void;
  (e: "toggle-search"): void;
}>();

const ChatMaterialsDialog = defineAsyncComponent(
  () => import("../materials/ChatMaterialsDialog.vue")
);
const libraryOpen = ref(false);
const context = useChatContext();
const { isSending, disabled } = context.state;
const { send, abort, triggerAttachment } = context.actions;

const inputStore = useMessageInputStore();
const panel = useInputPanel();
const { moreMenuVisible, toolbarCustomizeVisible } = storeToRefs(inputStore);

const { currentAgentId } = useLlmChatUiState();
const quickActionStore = useQuickActionStore();
const agentStore = useAgentStore();
const workspace = useChatWorkspace();
const workspaceContext = inject(CHAT_WORKSPACE_CONTEXT, null);
const toolbarErrorHandler = createModuleErrorHandler("InputToolbar");
const bus = useWindowSyncBus();
const { settings: chatSettings } = useChatSettings();

const currentAgent = computed(() =>
  currentAgentId.value
    ? agentStore.getAgentById(currentAgentId.value)
    : undefined
);
const isToolCallingEnabled = computed(
  () => currentAgent.value?.toolCallConfig?.enabled ?? false
);

const isContextCompressionEnabled = computed(
  () => currentAgent.value?.parameters?.contextCompression?.enabled ?? false
);

const effectiveProfileId = computed(() => inputStore.temporaryModel?.profileId);
const { isVcpChannel, usesVcpChannel } = useIsVcpChannel(effectiveProfileId);

onMounted(() => {
  void quickActionStore.loadQuickActions().catch(() => {});
});

const activeActionSets = useActiveQuickActionSets();

const isCanvasEnabled = computed(() => {
  if (!isToolCallingEnabled.value) return false;
  const agent = currentAgentId.value
    ? agentStore.getAgentById(currentAgentId.value)
    : null;
  return agent?.toolCallConfig?.toolToggles?.["web-canvas"] === true;
});

const boundCanvasId = computed(() => {
  const agent = currentAgentId.value
    ? agentStore.getAgentById(currentAgentId.value)
    : null;
  return agent?.toolCallConfig?.toolSettings?.["web-canvas"]?.canvasId || null;
});

watch(
  [isCanvasEnabled, boundCanvasId],
  ([enabled, canvasId]) => {
    if (enabled && canvasId) useCanvasStore().loadCanvasList();
  },
  { immediate: true }
);

const hasCanvasPendingChanges = computed(() => {
  if (!boundCanvasId.value) return false;
  try {
    const canvas = useCanvasStore().canvasList.find(
      (c: any) => c.metadata.id === boundCanvasId.value
    );
    return (canvas?.dirtyFileCount || 0) > 0;
  } catch {
    return false;
  }
});

const canvasBindingInfo = computed(() => {
  if (!boundCanvasId.value) return null;
  try {
    const canvas = useCanvasStore().canvasList.find(
      (c: any) => c.metadata.id === boundCanvasId.value
    );
    return canvas
      ? { id: boundCanvasId.value, name: canvas.metadata.name }
      : null;
  } catch {
    return null;
  }
});

const handleOpenAdvanced = (location: AgentEditorLocation | undefined) => {
  panel.close();
  if (props.isDetached) {
    bus.requestAction("llm-chat:open-agent-settings", { location });
    customMessage.info("正在主窗口中打开智能体设置...");
  } else {
    emit("open-agent-settings", location);
  }
};

const handleOpenQuickActionManager = () => {
  panel.close();
  if (props.isDetached) {
    bus.requestAction("llm-chat:open-quick-action-manager", {});
    customMessage.info("正在主窗口中打开快捷操作管理...");
  } else {
    quickActionManagerVisible.value = true;
  }
};

const toolActionsRef = ref<HTMLElement>();
const toolGapRef = ref<HTMLElement>();
const moreButtonRef = ref<HTMLButtonElement>();
const moreMenuRef = ref<InstanceType<typeof ToolbarMoreMenu>>();
// “更多”与固定工具同宽。单独测量间距，主题仅修改间距时也会重新收纳。
const { width: availableWidth } = useElementSize(toolActionsRef);
const { width: toolWidth } = useElementSize(moreButtonRef, undefined, {
  box: "border-box",
});
const { width: toolGap } = useElementSize(toolGapRef);
const layout = computed(() =>
  normalizeInputToolbarLayout(chatSettings.value.uiPreferences.inputToolbar)
);
const compactTokenStatistics = computed(() => {
  if (!props.compactStatistics) return undefined;
  const showContext = layout.value.statusIds.includes("context-tokens");
  const showInput = layout.value.statusIds.includes("input-tokens");
  const summary = describeContext(props.requestUsage, props.contextStats);
  const contextTokens = showContext ? summary.input : undefined;
  const inputTokens = showInput ? inputStore.tokenCount : undefined;
  if (!(contextTokens || inputTokens)) return undefined;
  return {
    contextTokens,
    inputTokens,
    contextEstimated: summary.estimated,
    contextLabel: props.requestUsage ? `${summary.label}输入` : summary.label,
    inputEstimated: inputStore.tokenEstimated,
  };
});
const openPanel = computed(() => panel.activePanel.value?.id);
const panelComponents: Partial<Record<ToolbarAction["id"], Component>> = {
  macro: MacroInputPanel,
  sessions: MiniSessionList,
  "tool-settings": MiniToolCallingSettings,
  knowledge: KnowledgeReferencePanel,
  "input-settings": InputSettingsPanel,
};
const actions = computed(() =>
  resolveInputToolbarActions({
    disabled: disabled.value,
    hasAgent: Boolean(currentAgentId.value),
    hasText: Boolean(props.inputText.trim()),
    hasAttachments: props.hasAttachments,
    hasTextAttachments: inputStore.virtualAttachments.length > 0,
    isSending: isSending.value,
    isCompleting: props.isCompleting,
    isTranslating: inputStore.isTranslating,
    isCompressing: inputStore.isCompressing,
    translationEnabled: props.translationEnabled,
    compressionEnabled: isContextCompressionEnabled.value,
    isDetached: Boolean(props.isDetached),
    isExpanded: props.isExpanded,
    isStreamingEnabled: props.isStreamingEnabled,
    isInputHeightLocked: props.isInputHeightLocked,
    hasClipboardDraft: inputStore.hasClipboardDraft,
    toolCallingEnabled: isToolCallingEnabled.value,
    isVcpChannel: isVcpChannel.value,
    knowledgeCount: inputStore.knowledgeReference?.libraryIds.length ?? 0,
    temporaryModelName: inputStore.temporaryModelInfo?.modelName,
    continuationModelName: inputStore.continuationModelInfo?.modelName,
    openPanel: openPanel.value,
    searchOpen: props.searchOpen,
    searchAvailable: props.searchAvailable,
    parametersOpen:
      workspaceContext?.paneVisible.value &&
      workspace.activeView.value === "parameters",
  }).map((action) =>
    action.kind === "panel"
      ? {
          ...action,
          controls: panel.contentId,
          expanded:
            panel.activePanel.value?.id === action.id && !panel.collapsed.value,
        }
      : action
  )
);
const actionPlacement = computed(() =>
  partitionToolbarActions(actions.value, layout.value.pinnedActionIds)
);
const visiblePinnedCount = computed(() =>
  visibleToolbarActionCount(
    availableWidth.value,
    actionPlacement.value.pinned.length,
    toolWidth.value,
    toolGap.value
  )
);
const pinnedActions = computed(() =>
  actionPlacement.value.pinned.slice(0, visiblePinnedCount.value)
);
const overflowActions = computed(() =>
  actionPlacement.value.pinned.slice(visiblePinnedCount.value)
);
const hasCollectedActivity = computed(() =>
  [...actionPlacement.value.menu, ...overflowActions.value].some(
    (action) =>
      action.busy ||
      (action.id === "tool-settings" &&
        (action.active || isVcpChannel.value)) ||
      (action.id === "knowledge" && action.active)
  )
);
function closePanels() {
  panel.close();
}
function openCanvasPanel(anchor: HTMLElement) {
  if (!isCanvasEnabled.value) return;
  moreMenuRef.value?.close();
  panel.toggle(
    {
      id: "canvas",
      title: "画布管理",
      icon: WebCanvasIcon,
      component: MiniCanvasControl,
    },
    () => (anchor.isConnected ? anchor : moreButtonRef.value)
  );
}
async function executeAction(action: ToolbarAction, anchor?: HTMLElement) {
  const current = actions.value.find((item) => item.id === action.id);
  if (!current || !current.visible || current.disabled) return;
  moreMenuRef.value?.close();
  const component = panelComponents[action.id];
  if (component) {
    panel.toggle(
      {
        id: action.id,
        title: action.label,
        icon: action.icon,
        component,
        maxHeight: action.id === "sessions" ? 360 : undefined,
        scroll:
          action.id === "sessions" || action.id === "macro"
            ? "content"
            : action.id === "tool-settings" || action.id === "knowledge"
              ? "layout"
              : "host",
        props:
          action.id === "tool-settings"
            ? { isVcp: isVcpChannel }
            : action.id === "knowledge"
              ? { disabled }
              : undefined,
      },
      () => (anchor?.isConnected ? anchor : moreButtonRef.value)
    );
    return;
  }
  try {
    switch (action.id) {
      case "new-session":
        if (inputStore.handleNewSession()) panel.close();
        break;
      case "search":
        panel.close();
        emit("toggle-search");
        break;
      case "agent-parameters":
        panel.close();
        if (current.active) {
          workspace.setExpanded(false);
        } else {
          workspace.openPanel("parameters");
        }
        break;
      case "streaming":
        emit("toggle-streaming");
        break;
      case "expand":
        emit("toggle-expand");
        break;
      case "text-attachment":
        emit("new-text-attachment");
        break;
      case "attachment":
        await triggerAttachment?.();
        break;
      case "temporary-model":
        panel.close();
        await inputStore.handleSelectTemporaryModel();
        break;
      case "complete":
        await inputStore.handleCompleteInput(props.inputText);
        break;
      case "continuation-model":
        panel.close();
        await inputStore.handleSelectContinuationModel();
        break;
      case "translate":
        await inputStore.handleTranslateInput();
        break;
      case "compress":
        await inputStore.handleCompressContext();
        break;
      case "convert-paths":
        await inputStore.handleConvertPaths();
        break;
      case "cleanup-placeholders":
        inputStore.handleCleanupPlaceholders();
        break;
      case "analyze-context":
        panel.close();
        await inputStore.handleAnalyzeContextWithInput();
        break;
      case "cut-draft":
        inputStore.handleCutDraft();
        break;
      case "paste-draft":
        inputStore.handlePasteDraft();
        break;
      case "unlock-height":
        emit("unlock-input-height");
        break;
    }
  } catch (error) {
    toolbarErrorHandler.error(error, "操作执行失败，请重试");
  }
}
function openInputSettings() {
  const action = actions.value.find((item) => item.id === "input-settings");
  if (action) void executeAction(action);
}
async function openCustomizer() {
  moreMenuRef.value?.close();
  closePanels();
  try {
    if (props.isDetached || bus.windowType === "detached-component") {
      await bus.requestAction("llm-chat:open-toolbar-customizer", {});
      customMessage.info("已在主窗口打开工具栏设置");
    } else toolbarCustomizeVisible.value = true;
  } catch (error) {
    toolbarErrorHandler.error(error, "打开工具栏设置失败，请重试");
  }
}
watch(isCanvasEnabled, (enabled) => {
  if (!enabled && panel.activePanel.value?.id === "canvas") panel.close();
});
defineExpose({ openCustomizer, openAdvanced: handleOpenAdvanced });
onBeforeUnmount(closePanels);
</script>

<template>
  <div class="input-toolbar-container chat-input-toolbar">
    <QuickActionsBar
      v-if="activeActionSets.length"
      class="chat-input-quick"
      :active-action-sets="activeActionSets"
      :group-quick-actions-by-set="layout.groupQuickActionsBySet"
      @execute-quick-action="inputStore.handleQuickAction($event)"
    />

    <div
      ref="toolActionsRef"
      class="tool-actions chat-input-tools"
      @contextmenu.self.prevent="openCustomizer"
    >
      <span ref="toolGapRef" class="tool-gap" aria-hidden="true"></span>
      <ToolbarActionButton
        v-for="action in pinnedActions"
        :key="action.id"
        :action="action"
        @execute="executeAction"
      />
      <ToolbarMoreMenu
        ref="moreMenuRef"
        :is-detached="props.isDetached"
        :actions="actionPlacement.menu"
        :overflow-actions="overflowActions"
        :statistics="compactTokenStatistics"
        @execute="executeAction"
        @open-materials="
          closePanels();
          libraryOpen = true;
        "
        @open-input-settings="openInputSettings"
        @open-quick-action-manager="handleOpenQuickActionManager"
        @customize="openCustomizer"
        @visible-change="moreMenuVisible = $event"
      >
        <button
          ref="moreButtonRef"
          type="button"
          class="more-button chat-input-tool chat-input-more"
          :class="{ active: moreMenuVisible }"
          aria-label="更多工具"
          title="更多工具"
          data-testid="chat-toolbar-more"
          :aria-expanded="moreMenuVisible"
          aria-haspopup="menu"
        >
          <MoreHorizontal :size="16" /><span
            v-if="hasCollectedActivity"
            class="activity-dot"
          ></span>
        </button>
      </ToolbarMoreMenu>
    </div>
    <div class="chat-input-activity">
      <GenerationPreparationStatus />
      <div
        v-if="props.isProcessingAttachments || props.isCompressing"
        class="processing-status chat-input-processing"
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >
        <span v-if="props.isProcessingAttachments" title="正在处理文件…">
          <LoaderCircle :size="12" class="spinner" aria-hidden="true" />
          <span>处理文件…</span>
        </span>
        <span v-if="props.isCompressing" title="正在压缩上下文…">
          <LoaderCircle :size="12" class="spinner" aria-hidden="true" />
          <span>压缩上下文…</span>
          <button
            class="compression-cancel"
            type="button"
            title="取消压缩"
            aria-label="取消压缩"
            @click="inputStore.handleCancelCompression()"
          >
            取消
          </button>
        </span>
      </div>
      <VcpConnectionWarning
        :agent="currentAgent"
        :vcp-channel="usesVcpChannel"
        :is-detached="props.isDetached"
      />
    </div>
    <div class="toolbar-statuses chat-input-status">
      <ToolbarStatusCapsules
        :compact-thinking="props.compactStatistics"
        :status-ids="layout.statusIds"
        :is-canvas-enabled="isCanvasEnabled"
        :canvas-binding-info="canvasBindingInfo"
        :has-canvas-pending-changes="hasCanvasPendingChanges"
        :context-stats="props.contextStats"
        :request-usage="props.requestUsage"
        :context-stats-error="props.contextStatsError"
        :context-stats-loading="props.contextStatsLoading"
        @retry-context-stats="emit('retry-context-stats')"
        @open-canvas="openCanvasPanel"
      />
    </div>
    <div class="input-actions chat-input-submit">
      <!-- 停止 & 发送 -->
      <button
        v-show="isSending"
        @click="abort?.()"
        class="btn-abort chat-input-stop"
        data-testid="chat-stop-generation"
        title="停止生成"
      >
        <svg
          xmlns="http://www.w3.org/2000/svg"
          width="20"
          height="20"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
        >
          <rect x="3" y="3" width="18" height="18" rx="2" ry="2"></rect>
        </svg>
      </button>
      <button
        @click="send?.()"
        :disabled="
          disabled ||
          props.isProcessingAttachments ||
          (!props.inputText.trim() && !props.hasAttachments)
        "
        class="btn-send chat-input-send"
        data-testid="chat-send-message"
        title="发送 (Ctrl/Cmd + Enter)"
      >
        <ArrowUp :size="20" />
      </button>
    </div>
  </div>
  <ChatMaterialsDialog
    v-if="libraryOpen && triggerAttachment"
    :attach="triggerAttachment"
    @close="libraryOpen = false"
  />
  <QuickActionManagerDialog
    v-if="quickActionManagerVisible"
    v-model:visible="quickActionManagerVisible"
  />
</template>

<style scoped>
.input-toolbar-container {
  display: contents;
}
.chat-input-quick {
  grid-area: quick;
  min-width: 0;
}
.tool-actions {
  grid-area: tools;
  position: relative;
  display: flex;
  --tool-gap: var(--chat-input-tool-gap, 2px);
  gap: var(--tool-gap);
  align-items: center;
  min-width: 0;
  padding-block: 4px;
  overflow: hidden;
}
.tool-gap {
  position: absolute;
  visibility: hidden;
  width: var(--tool-gap);
}
:deep(.chat-input-tool) {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: var(--chat-input-tool-width, 32px);
  height: var(--chat-input-tool-height, 28px);
  padding: 0;
  border: 0;
  border-radius: var(--chat-input-tool-radius, 6px);
  background: transparent;
  color: var(--text-color-secondary);
  cursor: pointer;
  transition:
    background 0.15s,
    color 0.15s;
}
:deep(.chat-input-tool:where(.active, :enabled:hover)) {
  background: color-mix(in srgb, var(--primary-color) 10%, transparent);
  color: var(--primary-color);
}
:deep(.chat-input-tool:focus-visible) {
  outline: 2px solid var(--primary-color);
  outline-offset: -2px;
}
.activity-dot {
  position: absolute;
  right: 5px;
  top: 4px;
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--primary-color);
}
.chat-input-activity,
.toolbar-statuses {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 4px;
  flex-wrap: wrap;
  min-width: 0;
}
.chat-input-activity {
  grid-area: activity;
  max-width: var(--chat-input-activity-width, 32cqi);
}
@container chat-input (max-width: 380px) {
  .chat-input-activity {
    justify-self: start;
    max-width: var(--chat-input-activity-width, 48cqi);
  }
}
.toolbar-statuses {
  grid-area: status;
  justify-self: end;
  display: var(--chat-input-status-display, flex);
  max-width: var(--chat-input-status-width, max(80px, 42cqi));
}
.chat-input-activity:not(:empty),
.toolbar-statuses:not(:empty) {
  margin-inline-start: 6px;
}
.input-actions {
  grid-area: submit;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 8px 4px 6px;
}
.toolbar-statuses :deep(.temporary-model-indicator) {
  min-width: 0;
  max-width: 100%;
  box-sizing: border-box;
}
.toolbar-statuses :deep(.model-name) {
  min-width: 0;
  flex: 1;
}
.toolbar-statuses :deep(svg),
.toolbar-statuses :deep(.clear-btn) {
  flex: none;
}
.btn-send,
.btn-abort {
  display: flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: var(--chat-input-submit-size, 28px);
  height: var(--chat-input-submit-size, 28px);
  padding: 0;
  border: 0;
  border-radius: var(--chat-input-submit-radius, 50%);
  cursor: pointer;
  transition: background 0.15s;
}
.btn-send {
  background: var(--chat-input-send-bg, var(--primary-color));
  color: var(--el-color-white);
}
.btn-send:hover:not(:disabled) {
  background: var(--chat-input-send-hover-bg, var(--primary-hover-color));
}
.btn-send:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.btn-abort {
  background: var(--error-color);
  color: var(--el-color-white);
}
.btn-abort:hover {
  opacity: 0.85;
}
.processing-status {
  display: flex;
  align-items: center;
  flex: 0 1 auto;
  gap: 8px;
  min-width: 0;
  max-width: 100%;
  overflow: hidden;
  font-size: 12px;
  line-height: 20px;
  color: var(--text-color-secondary);
}
.processing-status > span {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  overflow: hidden;
}
.processing-status > span > span {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.compression-cancel {
  flex: none;
  padding: 0 4px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--text-color-secondary);
  font: inherit;
  white-space: nowrap;
  cursor: pointer;
}
.compression-cancel:hover {
  background: var(--hover-bg);
  color: var(--text-color-primary);
}
.processing-status .spinner {
  flex: none;
}
.spinner {
  animation: spin 1s linear infinite;
}
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
</style>

<style>
.detached-popover,
.detached-dropdown-menu {
  backdrop-filter: blur(var(--ui-blur));
  background: var(--card-bg) !important;
  border: 1px solid var(--border-color) !important;
}
.detached-dropdown-menu .el-dropdown-menu {
  background: transparent;
}
.detached-dropdown-menu .el-dropdown-menu__item {
  color: var(--text-color-primary);
}
.detached-dropdown-menu .el-dropdown-menu__item:hover {
  background: color-mix(in srgb, var(--primary-color) 10%, transparent);
}
</style>
