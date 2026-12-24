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
import type { AgentEditorLocation } from "@/presentation/agent-editor";
import VirtualTextAttachments from "../VirtualTextAttachments.vue";
import type { VirtualTextAttachment } from "@/shared/chat/types/virtual-attachment";
import { useLlmChatUiState } from "@/tools/llm-chat/composables/ui/useLlmChatUiState";
import {
  ref,
  toRef,
  computed,
  onMounted,
  watch,
  nextTick,
  onBeforeUnmount,
  unref,
} from "vue";
import { TriangleAlert, X } from "lucide-vue-next";
import { useElementSize, useWindowSize } from "@vueuse/core";
import { invoke } from "@/platform/native/core";
import { isNativeRuntime } from "@/platform/core/env";
import { hasQqRichClipboard } from "@/platform/native/clipboard";
import { getCurrentWindow, currentMonitor } from "@/platform/native/window";
import { useDetachable } from "@/composables/useDetachable";
import { useWindowResize } from "@/composables/useWindowResize";
import { useChatFileInteraction } from "@/composables/useFileInteraction";
import { useChatInputManager } from "@/tools/llm-chat/composables/input/useChatInputManager";
import { useLlmChatStore } from "../../stores/llmChatStore";
import { useAgentStore } from "@/tools/agent-manager/stores/agentStore";
import { useChatSettings } from "@/tools/llm-chat/composables/settings/useChatSettings";
import { useMessageInputStore } from "../../stores/messageInputStore";
import type { Asset } from "@/types/asset-management";
import type { ModelIdentifier } from "@/shared/chat/llm";
import type { KnowledgeReference } from "@/shared/knowledge/types";
import { customMessage } from "@/utils/customMessage";
import { useTranscriptionManager } from "@/tools/llm-chat/composables/features/useTranscriptionManager";
import { createModuleLogger } from "@utils/logger";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import ComponentHeader from "@/components/ComponentHeader.vue";
import MessageInputToolbar from "./MessageInputToolbar.vue";
import InputPanelHost from "@/components/common/input-panel/InputPanelHost.vue";
import { provideInputPanel } from "@/composables/useInputPanel";
import ChatCodeMirrorEditor from "./ChatCodeMirrorEditor.vue";
import ChatTextareaEditor from "./ChatTextareaEditor.vue";
import CharacterCardIntake from "./CharacterCardIntake.vue";
import MessageInputAttachments from "./MessageInputAttachments.vue";
import BranchQueueDock from "./BranchQueueDock.vue";
import KnowledgeReferenceChips from "./KnowledgeReferenceChips.vue";

// Composables
import { useMessageInputResize } from "../../composables/input/useMessageInputResize";
import { provideChatContext } from "../../composables/chat/useChatContext";
import { getQqClipboardImagePaths } from "../../services/qqClipboardImages";

const logger = createModuleLogger("MessageInput");
const errorHandler = createModuleErrorHandler("MessageInput");
// 获取聊天 store 以访问流式输出开关
const chatStore = useLlmChatStore();
const {
  settings,
  updateSettings,
  isLoaded: settingsLoaded,
  loadSettings,
} = useChatSettings();
const transcriptionManager = useTranscriptionManager();

// 计算流式输出状态，在设置加载前默认为 false（非流式）
const isStreamingEnabled = computed(() => {
  return settingsLoaded.value
    ? settings.value.uiPreferences.isStreaming
    : false;
});

const inputStore = useMessageInputStore();
// 计算当前分支是否正在生成
const isCurrentBranchGenerating = computed(
  () => !!chatStore.currentBranchGenerationNodeId
);

// 切换流式输出模式
const toggleStreaming = () => {
  if (!isCurrentBranchGenerating.value) {
    updateSettings({
      uiPreferences: {
        isStreaming: !isStreamingEnabled.value,
      },
    }).catch((error) =>
      errorHandler.error(error, "流式输出设置保存失败，请重试")
    );
  }
};

interface Props {
  disabled: boolean;
  isDetached?: boolean; // 是否在悬浮窗中
  readingHistory?: boolean;
  /** 聊天搜索面板是否打开；由 ChatArea 提供 */
  searchOpen?: boolean;
  /** 宿主是否提供聊天搜索；独立分离的输入框窗口不提供 */
  searchAvailable?: boolean;
}

interface Emits {
  (
    e: "send",
    payload: {
      sessionId?: string;
      parentId?: string;
      content: string;
      attachments?: Asset[];
      virtualAttachments?: VirtualTextAttachment[];
      temporaryModel?: ModelIdentifier | null;
      thinkingOverride?: import("@/shared/chat/llm").ThinkingOverride;
      knowledgeReference?: KnowledgeReference | null;
      disableMacroParsing?: boolean;
    }
  ): void;
  (e: "abort", nodeId: string): void;
  (
    e: "complete-input",
    content: string,
    options?: { modelId?: string; profileId?: string }
  ): void;
  (e: "select-continuation-model"): void;
  (e: "clear-continuation-model"): void;
  (e: "open-agent-settings", location?: AgentEditorLocation): void;
  (e: "toggle-search"): void;
}

const props = defineProps<Props>();
const emit = defineEmits<Emits>();

const textareaRef = ref<
  | InstanceType<typeof ChatCodeMirrorEditor>
  | InstanceType<typeof ChatTextareaEditor>
>();
const containerRef = ref<HTMLDivElement>();
const headerRef = ref<InstanceType<typeof ComponentHeader>>();
const extraContentRef = ref<HTMLDivElement>();
const panelHostRef = ref<InstanceType<typeof InputPanelHost>>();
const toolbarRef = ref<InstanceType<typeof MessageInputToolbar>>();
const panel = provideInputPanel(
  () => inputStore.settings.panelRepeatClickAction
);
const { activePanel, collapsed: panelCollapsed } = panel;
const panelProps = computed(() =>
  Object.fromEntries(
    Object.entries(activePanel.value?.props ?? {}).map(([key, value]) => [
      key,
      unref(value),
    ])
  )
);
function completePanel() {
  panel.close();
  void nextTick(() => textareaRef.value?.focus());
}
const { height: viewportHeight } = useWindowSize();
const detachedAvailableHeight = ref(window.screen.availHeight);
const { height: panelHeight } = useElementSize(
  computed(() => panelHostRef.value?.$el)
);
const { height: extraContentHeight } = useElementSize(extraContentRef);
const { height: containerHeight } = useElementSize(containerRef);
const extraHeight = computed(
  () =>
    extraContentHeight.value + (activePanel.value ? panelHeight.value + 12 : 0)
);
const panelMaxHeight = computed(() =>
  Math.max(
    0,
    Math.min(
      activePanel.value?.maxHeight ?? 260,
      (props.isDetached
        ? detachedAvailableHeight.value * 0.75
        : viewportHeight.value * 0.6) -
        extraContentHeight.value -
        180
    )
  )
);

// 状态
const isExpanded = ref(false);
const isUpdatingSize = ref(false); // 锁，防止并发调整大小导致抖动
let detachedSizePending = false;
let inputUnmounted = false;

// 使用全局输入管理器
const inputManager = useChatInputManager();
const inputText = inputManager.inputText;
const hasExtraContent = computed(
  () =>
    !!inputManager.knowledgeReference.value ||
    inputManager.attachmentCount.value > 0 ||
    inputManager.virtualAttachments.value.length > 0 ||
    inputManager.saveStatus.value === "error"
);
const textAttachmentsRef = ref<InstanceType<
  typeof VirtualTextAttachments
> | null>(null);
let textEditorSessionId: string | null = null;
async function retryDraftSave() {
  try {
    await inputManager.flushDrafts();
  } catch (error) {
    customMessage.error(
      error instanceof Error ? error.message : "草稿保存失败，请复制内容后重试"
    );
  }
}
function onTextEditing(editing: boolean) {
  inputStore.isEditingTextAttachment = editing;
  if (editing) textEditorSessionId = inputManager.activeSessionId.value;
}
async function saveTextAttachment(
  original: VirtualTextAttachment | null,
  updated: VirtualTextAttachment
) {
  await inputManager.commitVirtualAttachment(
    original,
    updated,
    textEditorSessionId
  );
}
function insertTextAttachment(attachment: VirtualTextAttachment) {
  if (textEditorSessionId !== inputManager.activeSessionId.value) {
    inputManager.addContent(attachment.text, "append", textEditorSessionId);
  } else {
    const editor = textareaRef.value;
    const selection = editor?.getSelectionRange();
    if (editor && selection)
      editor.insertText(attachment.text, selection.start, selection.end);
    else inputManager.addContent(attachment.text);
  }
  inputManager.removeVirtualAttachment(attachment.id, textEditorSessionId);
  void nextTick(() => textareaRef.value?.focus());
}

// 附件管理
const attachmentManager = {
  attachments: inputManager.attachments,
  isProcessing: inputManager.isProcessingAttachments,
  hasAttachments: inputManager.hasAttachments,
  count: inputManager.attachmentCount,
  isFull: inputManager.isAttachmentsFull,
  addAttachments: inputManager.addAttachments,
  addAsset: inputManager.addAsset,
  removeAttachment: (asset: Asset) => {
    inputManager.removeAttachment(asset.id);
    transcriptionManager.cancelTranscription(asset.id);
  },
  clearAttachments: () => {
    for (const asset of inputManager.attachments.value) {
      transcriptionManager.cancelTranscription(asset.id);
    }
    inputManager.clearAttachments();
    for (const attachment of inputManager.virtualAttachments.value) {
      inputManager.removeVirtualAttachment(attachment.id);
    }
  },
  maxAttachmentCount: inputManager.maxAttachmentCount,
};

// 1. 高度调整逻辑
const {
  editorHeight,
  editorMaxHeight,
  isCustomHeightLocked,
  handleInputResizeStart,
  handleResizeDoubleClick,
  resetCustomHeight,
} = useMessageInputResize({
  isDetached: props.isDetached || false,
  textareaRef,
  extraHeight,
  isExpanded,
  onResizeStart: () => {
    isExpanded.value = false;
  },
});

const { currentAgentId } = useLlmChatUiState();
const toolPromptDismissed = ref(false);
watch([currentAgentId, () => chatStore.currentSessionId], () => {
  toolPromptDismissed.value = false;
  if (activePanel.value && activePanel.value.id !== "input-settings")
    panel.close();
});

const agentStore = useAgentStore();
const savingToolPrompt = ref(false);
const showToolPromptHint = computed(() => {
  const id = currentAgentId.value;
  if (!id || props.readingHistory || toolPromptDismissed.value) return false;
  const config = agentStore.getAgentById(id)?.toolCallConfig;
  return (
    chatStore.contextStats?.missingToolPrompt &&
    !chatStore.contextStatsError &&
    config?.enabled &&
    config.formatMode !== "native" &&
    !config.autoInjectIfMacroMissing
  );
});
async function enableToolPrompt() {
  const id = currentAgentId.value;
  if (!id || savingToolPrompt.value || !showToolPromptHint.value) return;
  savingToolPrompt.value = true;
  try {
    await agentStore.saveAgentDraft(id, ({ toolCallConfig }) => ({
      toolCallConfig: { ...toolCallConfig!, autoInjectIfMacroMissing: true },
    }));
    customMessage.success("已为该智能体开启保底注入，下次发送时生效");
  } catch (error) {
    errorHandler.error(error, "保存工具设置失败，请重试");
  } finally {
    savingToolPrompt.value = false;
  }
}

/**
 * 检查附件是否会使用转写
 */
const getWillUseTranscription = (asset: Asset): boolean => {
  let modelId = "";
  let profileId = "";
  const temporaryModel = inputStore.temporaryModel;
  if (temporaryModel) {
    modelId = temporaryModel.modelId;
    profileId = temporaryModel.profileId;
  } else if (currentAgentId.value) {
    const agent = agentStore.getAgentById(currentAgentId.value);
    if (agent) {
      modelId = agent.modelId;
      profileId = agent.profileId;
    }
  }
  return transcriptionManager.computeWillUseTranscription(
    asset,
    modelId,
    profileId,
    undefined
  );
};
const cardIntake = ref<InstanceType<typeof CharacterCardIntake>>();

async function addSelectedPaths(paths: string[]) {
  if (!paths.length || !cardIntake.value) return;
  const selected = await cardIntake.value.selectAttachments(paths);
  if (!selected.length) return;
  const beforeIds = new Set(inputManager.attachments.value.map((a) => a.id));
  await inputManager.addAttachments(selected);
  const newAssets = inputManager.attachments.value.filter(
    (a) => !beforeIds.has(a.id)
  );
  if (newAssets.length) {
    inputManager.handleAssetsAddition(
      newAssets,
      textareaRef.value,
      settings.value.transcription.autoInsertPlaceholder
    );
  }
}

async function handleQqImagePaste(event: ClipboardEvent) {
  const data = event.clipboardData;
  if (
    props.disabled ||
    !event.isTrusted ||
    !isNativeRuntime() ||
    !data ||
    data.files.length ||
    !data.types.includes("text/html")
  )
    return;

  const paths = getQqClipboardImagePaths(data.getData("text/html"));
  if (!paths.length) return;
  if (!data.getData("text/plain").trim()) event.preventDefault();

  const sessionId = inputManager.activeSessionId.value;
  const agentId = currentAgentId.value;
  try {
    if (
      (await hasQqRichClipboard()) &&
      sessionId === inputManager.activeSessionId.value &&
      agentId === currentAgentId.value &&
      containerRef.value
    ) {
      await addSelectedPaths(paths);
    }
  } catch (error) {
    errorHandler.handle(error, {
      userMessage: "无法粘贴 QQ 图片，请重新复制或保存图片后添加附件",
    });
  }
}

// 统一的文件交互处理
const { isDraggingOver, isPathOnlyDrop } = useChatFileInteraction({
  element: containerRef,
  onPathsOnly: (paths) => {
    const text = paths.join("\n");
    const editor = textareaRef.value;
    const selection = editor?.getSelectionRange();
    if (editor && selection)
      editor.insertText(text, selection.start, selection.end);
    else inputManager.addContent(text);
    void nextTick(() => textareaRef.value?.focus());
  },
  onPaths: addSelectedPaths,
  beforeAssetImport: async (files) =>
    cardIntake.value?.selectAttachments(files) ?? [],
  onAssets: async (assets) => {
    logger.info("文件粘贴触发", { count: assets.length });
    const addedAssets: Asset[] = [];
    for (const asset of assets) {
      if (inputManager.addAsset(asset)) {
        addedAssets.push(asset);
      }
    }
    if (addedAssets.length > 0) {
      const message =
        addedAssets.length === 1
          ? `已粘贴文件: ${addedAssets[0].name}`
          : `已粘贴 ${addedAssets.length} 个文件`;
      customMessage.success(message);

      inputManager.handleAssetsAddition(
        addedAssets,
        textareaRef.value,
        settings.value.transcription.autoInsertPlaceholder
      );
    }
  },
  disabled: toRef(props, "disabled"),
});

const toggleExpand = () => {
  if (props.isDetached) return;
  isExpanded.value = !isExpanded.value;
};

const handleOpenAgentSettings = (location?: AgentEditorLocation) => {
  emit("open-agent-settings", location);
};

// 计算 placeholder 文本
const placeholderText = computed(() => {
  const sendKey = settings.value.shortcuts.send;
  const sendHint =
    sendKey === "ctrl+enter"
      ? "Ctrl/Cmd + Enter 发送"
      : "Enter 发送, Shift + Enter 换行";
  return `输入消息、拖入或粘贴文件... (${sendHint})`;
});

// 监听聚焦请求
watch(inputManager.focusRequest, () => {
  textareaRef.value?.focus();
});

/**
 * 动态调整分离窗口高度以适应菜单显示或内容变化
 * @param expanding 是否强制展开高度（用于菜单显示）
 */
const updateDetachedWindowSize = async (
  expanding: boolean = inputStore.anyMenuOpen
) => {
  if (!props.isDetached || inputUnmounted || containerHeight.value <= 0) return;
  if (isUpdatingSize.value) {
    detachedSizePending = true;
    return;
  }
  isUpdatingSize.value = true;
  try {
    const scale = window.devicePixelRatio || 1;

    // 获取当前容器的实际像素高度
    // 这里的计算需要考虑到 DetachedComponentContainer.vue 中的 padding (32px * 2)
    // 以及组件自身的 top: 12px 定位和底部留出的缓冲空间
    const currentContentHeight = Math.ceil(
      (containerHeight.value + 12 + 64 + 16) * scale
    );

    let targetHeight;
    if (expanding) {
      // 展开菜单时，窗口高度至少为 650，但不能小于内容高度
      targetHeight = Math.max(currentContentHeight, 650 * scale);
    } else {
      // 关闭菜单时，精确收缩到内容高度
      targetHeight = currentContentHeight;
    }

    const monitor = await currentMonitor();
    if (monitor) {
      const position = await getCurrentWindow().outerPosition();
      const availableHeight =
        monitor.workArea.position.y + monitor.workArea.size.height - position.y;
      // Panel budget follows the screen work area, independent of the window's auto-sized viewport.
      detachedAvailableHeight.value = Math.max(0, availableHeight / scale);
      targetHeight = Math.min(
        targetHeight,
        Math.max(180 * scale, availableHeight)
      );
    }
    // 使用全局尺寸处理方法，指定 anchor 为 top 以实现“向下增长”，避免抖动
    await animateWindowSize({
      height: targetHeight,
      anchor: "top",
      threshold: 2,
    });
  } catch (e) {
    logger.warn("动态调整分离窗口大小失败", e);
  } finally {
    isUpdatingSize.value = false;
    if (detachedSizePending) {
      detachedSizePending = false;
      void nextTick(() => updateDetachedWindowSize());
    }
  }
};
onBeforeUnmount(() => {
  inputUnmounted = true;
  panel.close();
});
// 监听菜单状态变化
watch(
  () => inputStore.anyMenuOpen,
  (val) => {
    updateDetachedWindowSize(val);
  }
);

// 监听容器内容高度变化 (如输入多行、添加附件、手动拖拽高度)
watch(containerHeight, () => {
  if (props.isDetached) {
    updateDetachedWindowSize();
  }
});

// Provide context for child components (MessageInputToolbar)
provideChatContext({
  state: {
    isSending: isCurrentBranchGenerating,
    disabled: toRef(props, "disabled"),
  },
  actions: {
    send: async () => {
      await inputStore.handleSend();
    },
    abort: () => {
      const nodeId = chatStore.currentBranchGenerationNodeId;
      if (nodeId) emit("abort", nodeId);
    },
    triggerAttachment: async (paths) => {
      if (!props.disabled)
        await addSelectedPaths(
          paths ?? (await inputStore.selectAttachmentPaths())
        );
    },
  },
});

// A detached input owns its own window view; discover already accepted queue items on mount/switch.
watch(
  () => props.isDetached && chatStore.currentSessionId,
  (id) => {
    if (id)
      void chatStore
        .observeInputQueue(id)
        .catch((error) => logger.warn("待发送消息暂未同步", error));
  },
  { immediate: true }
);

// 初始加载
onMounted(async () => {
  inputStore.isDetached = props.isDetached ?? false;

  // 注册编辑器到 inputManager，以便执行精准的文本替换
  if (textareaRef.value) {
    inputManager.registerEditor(textareaRef.value);
  }
  // 注册回调到 Store
  inputStore.registerTextareaRef(textareaRef);
  inputStore.registerSendCallback((payload: any) => {
    isExpanded.value = false;
    emit("send", payload);
  });
  inputStore.registerCompleteInputCallback((content: string, options: any) => {
    emit("complete-input", content, options);
  });

  if (inputManager.attachments.value.length > 0) {
    inputManager.attachments.value.forEach((asset) => {
      transcriptionManager.markAsProcessed(asset.id);
    });
  }
  transcriptionManager.init();
  if (!settingsLoaded.value) {
    await loadSettings();
  }
  if (props.isDetached) {
    // 同步设置已就绪时，也需要按渲染后的输入区尺寸初始化窗口。
    setTimeout(() => updateDetachedWindowSize(), 300);
  }
});

/**
 * 获取分离窗口的配置
 */
const getDetachConfig = (e?: MouseEvent) => {
  if (!headerRef.value) return null;

  const config = headerRef.value.getDetachableConfig(e);

  // 应用开发者设置：强制允许原生缩放
  if (settings.value.developer.forceNativeResize) {
    config.disableNativeResize = false;
  }

  const rect = containerRef.value?.getBoundingClientRect();
  if (rect) {
    config.width = rect.width + 80;
    config.height = rect.height + 80;

    // 重新计算手柄偏移量
    const headerEl = headerRef.value.$el as HTMLElement;
    const headerRect = headerEl.getBoundingClientRect();
    config.handleOffsetX = headerRect.left - rect.left + headerRect.width / 2;
    config.handleOffsetY = headerRect.top - rect.top + headerRect.height / 2;

    if (!e) {
      // 菜单点击模式，使用中心点
      config.mouseX = window.screenX + rect.left + rect.width / 2;
      config.mouseY = window.screenY + rect.top + rect.height / 2;
    }
  }

  return config;
};

// 处理从菜单打开悬浮窗
const handleDetach = async () => {
  const config = getDetachConfig();
  if (!config) {
    errorHandler.error(new Error("Container rect is null"), "无法获取容器尺寸");
    return;
  }

  try {
    const sessionId = await invoke<string>("begin_detach_session", { config });
    if (sessionId) {
      await invoke("finalize_detach_session", {
        sessionId,
        shouldDetach: true,
      });
    }
  } catch (error) {
    errorHandler.error(error, "通过菜单分离窗口失败");
  }
};

// ===== 窗口大小调整功能 =====
const { createResizeHandler, animateWindowSize } = useWindowResize();
const handleResizeEast = createResizeHandler("East");
const handleResizeWest = createResizeHandler("West");
// ===== 拖拽与分离功能 =====
const { startDetaching } = useDetachable();
const handleDragStart = (e: MouseEvent) => {
  // 排除掉具有交互性的元素，只允许在背景区域触发拖拽
  const target = e.target as HTMLElement;

  // 0. 排除交互性元素（按钮、输入框等），防止拦截它们的点击事件
  if (
    target.closest("button") ||
    target.closest("input") ||
    target.closest("textarea") ||
    target.closest(".el-dropdown")
  ) {
    return;
  }

  // 1. 检查是否点击了手柄区域 (ComponentHeader 或显式标记的手柄)
  const isHandle = target.closest(".detachable-handle");

  // 2. 检查是否点击在非交互的背景区域
  const isBackground =
    target === containerRef.value ||
    target.classList.contains("main-content") ||
    target.classList.contains("input-content") ||
    target.classList.contains("input-wrapper") ||
    target.classList.contains("detached-wallpaper");

  if (props.isDetached) {
    // 分离模式下：手柄或背景区域均可触发原生窗口拖拽
    if (isHandle || isBackground) {
      getCurrentWindow().startDragging();
    }
    return;
  }

  // 非分离模式下：只有点击手柄区域才允许触发分离拖拽
  if (!isHandle) return;

  const config = getDetachConfig(e);
  if (!config) {
    errorHandler.error(
      new Error("Container rect is null"),
      "无法获取容器尺寸，无法开始拖拽"
    );
    return;
  }

  startDetaching(config);
};
</script>

<template>
  <div
    ref="containerRef"
    data-testid="chat-message-input"
    :class="[
      'message-input-container',
      { 'detached-mode': isDetached, 'dragging-over': isDraggingOver },
    ]"
    @mousedown="handleDragStart"
    @paste.capture="handleQqImagePaste"
  >
    <div v-if="showToolPromptHint" class="tool-prompt-hint" role="status">
      <TriangleAlert :size="15" aria-hidden="true" />
      <span title="模型可能把工具调用直接写进回复"
        >VCP 文本缺少工具调用说明</span
      >
      <el-button
        link
        type="primary"
        size="small"
        :loading="savingToolPrompt"
        @click="enableToolPrompt"
      >
        开启保底注入
      </el-button>
      <button
        type="button"
        class="dismiss-hint"
        aria-label="关闭工具调用提示"
        @click="toolPromptDismissed = true"
      >
        <X :size="14" aria-hidden="true" />
      </button>
    </div>
    <div v-if="isDraggingOver" class="file-drop-hint" role="status">
      {{
        isPathOnlyDrop ? "松开插入路径" : "松开添加附件 · 按住 Alt 仅插入路径"
      }}
    </div>
    <!-- 分离模式下的壁纸层 -->
    <div
      v-if="isDetached && settings.uiPreferences.showWallpaperInDetachedMode"
      class="detached-wallpaper"
    ></div>

    <!-- 调整高度手柄 - 非悬浮模式下在顶部 -->
    <div
      v-if="!isDetached"
      class="resize-handle"
      @mousedown="handleInputResizeStart"
      @dblclick="handleResizeDoubleClick"
      title="拖拽调整高度（双击重置）"
    ></div>

    <!-- 主内容区 -->
    <div class="main-content">
      <!-- 悬浮窗手柄：非悬浮模式用于触发分离，悬浮模式用于拖动窗口 -->
      <ComponentHeader
        v-if="isDetached || settings.uiPreferences.enableDetachableHandle"
        ref="headerRef"
        id="llm-chat:chat-input"
        position="left"
        :drag-mode="isDetached ? 'window' : 'detach'"
        show-actions
        :collapsible="false"
        class="detachable-handle"
        @mousedown="handleDragStart"
        @detach="handleDetach"
      />

      <!-- 输入内容区 -->
      <div class="input-content">
        <BranchQueueDock />
        <InputPanelHost
          v-if="activePanel"
          ref="panelHostRef"
          v-model:collapsed="panelCollapsed"
          :panel="activePanel"
          :content-id="panel.contentId"
          :style="{ '--input-panel-max-height': `${panelMaxHeight}px` }"
          @close="panel.close(true)"
        >
          <component
            :is="activePanel.component"
            :key="activePanel.id"
            v-bind="panelProps"
            @close="panel.close(true)"
            @focus-editor="textareaRef?.focus()"
            @complete="completePanel"
            @open-advanced="toolbarRef?.openAdvanced($event)"
            @customize="toolbarRef?.openCustomizer()"
          />
        </InputPanelHost>
        <div
          v-show="hasExtraContent"
          ref="extraContentRef"
          class="input-extra-content"
        >
          <KnowledgeReferenceChips />
          <MessageInputAttachments
            v-slot="{ sorting, startSorting }"
            :attachments="attachmentManager.attachments.value"
            :count="attachmentManager.count.value"
            :max-count="attachmentManager.maxAttachmentCount"
            :text-count="inputManager.virtualAttachments.value.length"
            :get-will-use-transcription="getWillUseTranscription"
            :key="inputManager.activeSessionId.value ?? 'draft'"
            @reorder="inputManager.reorderAttachments"
            @remove="attachmentManager.removeAttachment"
            @clear="attachmentManager.clearAttachments"
            @transcribe-all="inputStore.handleTranscribeAll"
            @smart-transcribe-all="
              inputStore.handleSmartTranscribeAll(getWillUseTranscription)
            "
            @force-transcribe-all="inputStore.handleForceTranscribeAll"
            @stop-all="inputStore.handleStopAllTranscriptions"
          >
            <VirtualTextAttachments
              ref="textAttachmentsRef"
              :sorting="sorting"
              @sort="startSorting"
              @reorder="inputManager.virtualAttachments.value = $event"
              :restore-paste-id="inputStore.restorableTextPasteId"
              @restore-paste="inputStore.restoreTextPaste"
              :attachments="inputManager.virtualAttachments.value"
              draft
              inline
              :busy="disabled"
              :commit="saveTextAttachment"
              @editing-change="onTextEditing"
              @remove="inputManager.removeVirtualAttachment($event.id)"
              @insert="insertTextAttachment"
            />
          </MessageInputAttachments>
          <div
            v-if="inputManager.saveStatus.value === 'error'"
            class="draft-save-error"
            role="alert"
          >
            草稿保存失败，内容仍保留。
            <button type="button" @click="retryDraftSave">重试保存</button>
          </div>
        </div>
        <div class="input-wrapper">
          <ChatCodeMirrorEditor
            v-if="!settings.uiPreferences.useNativeTextarea"
            ref="textareaRef"
            v-model:value="inputText"
            :disabled="disabled"
            :placeholder="placeholderText"
            :height="editorHeight"
            :max-height="editorMaxHeight"
            :send-key="settings.shortcuts.send"
            :is-detached="props.isDetached"
            @submit="inputStore.handleSend()"
            @paste="inputStore.handlePaste"
          />
          <ChatTextareaEditor
            v-else
            ref="textareaRef"
            v-model:value="inputText"
            :disabled="disabled"
            :placeholder="placeholderText"
            :height="editorHeight"
            :max-height="editorMaxHeight"
            :send-key="settings.shortcuts.send"
            :is-detached="props.isDetached"
            @submit="inputStore.handleSend()"
            @paste="inputStore.handlePaste"
          />
          <MessageInputToolbar
            ref="toolbarRef"
            :is-detached="props.isDetached"
            :is-expanded="isExpanded"
            :is-streaming-enabled="isStreamingEnabled"
            :context-stats="chatStore.contextStats"
            :request-usage="chatStore.requestUsage"
            :context-stats-error="chatStore.contextStatsError"
            :context-stats-loading="chatStore.isLoadingContextStats"
            @retry-context-stats="chatStore.refreshContextStats('retry')"
            :input-text="inputText"
            :is-processing-attachments="attachmentManager.isProcessing.value"
            :has-attachments="attachmentManager.hasAttachments.value"
            :search-open="props.searchOpen"
            :search-available="props.searchAvailable"
            :translation-enabled="settings.translation.enabled"
            :is-compressing="inputStore.isCompressing"
            :is-input-height-locked="isCustomHeightLocked"
            @new-text-attachment="textAttachmentsRef?.openNew()"
            @toggle-streaming="toggleStreaming"
            @toggle-expand="toggleExpand"
            @unlock-input-height="resetCustomHeight"
            @open-agent-settings="handleOpenAgentSettings"
            @toggle-search="emit('toggle-search')"
          />
        </div>
      </div>
    </div>
    <CharacterCardIntake ref="cardIntake" />
    <!-- 左侧调整宽度手柄，仅在分离模式下显示 -->
    <div
      v-if="props.isDetached"
      class="resize-handle-left"
      @mousedown="handleResizeWest"
      title="拖拽调整宽度"
    ></div>
    <!-- 右侧调整宽度手柄，仅在分离模式下显示 -->
    <div
      v-if="props.isDetached"
      class="resize-handle-right"
      @mousedown="handleResizeEast"
      title="拖拽调整宽度"
    ></div>
  </div>
</template>

<style scoped>
.draft-save-error {
  color: var(--text-secondary);
  font-size: 12px;
  margin: 4px 0;
}
.draft-save-error button {
  padding: 0 4px;
  border: 0;
  background: transparent;
  color: var(--el-color-primary);
  cursor: pointer;
}
.draft-save-error {
  color: var(--el-color-danger);
}

.message-input-container {
  position: relative; /* For resize handle */
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
  padding-top: 8px; /* 为拖拽手柄留出空间 */
  border-radius: 24px;
  border: var(--border-width) solid var(--border-color);
  background: var(--container-bg);
  isolation: isolate;
  transition:
    border-color 0.2s,
    background-color 0.2s;
}

/* 输入框和上方浮条分别模糊各自的背景，避免父级滤镜隔断浮条的取样。 */
.message-input-container::before {
  content: "";
  position: absolute;
  inset: 0;
  border-radius: inherit;
  pointer-events: none;
  backdrop-filter: blur(var(--ui-blur));
}

.tool-prompt-hint {
  position: absolute;
  z-index: 2;
  bottom: calc(100% + 10px);
  inset-inline: 0;
  margin-inline: auto;
  width: fit-content;
  max-width: 100%;
  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 5px 6px 5px 12px;
  border: var(--border-width) solid var(--border-color);
  border-radius: 18px;
  color: var(--el-text-color-primary);
  background: var(--floating-container-bg);
  backdrop-filter: blur(var(--ui-blur));
  box-shadow: var(--el-box-shadow-light);
  font-size: 12px;
  line-height: 18px;
}
.tool-prompt-hint > svg {
  flex: none;
  color: var(--el-color-warning);
}
.tool-prompt-hint > span {
  min-width: 0;
}
.tool-prompt-hint .el-button {
  flex: none;
  color: color-mix(
    in srgb,
    var(--el-color-primary) 70%,
    var(--el-text-color-primary)
  );
}
.tool-prompt-hint .el-button:hover {
  text-decoration: underline;
}
.dismiss-hint {
  display: grid;
  place-items: center;
  flex: none;
  width: 20px;
  height: 20px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: var(--el-text-color-secondary);
  cursor: pointer;
}
.dismiss-hint:hover {
  color: var(--el-text-color-primary);
  background: color-mix(in srgb, currentColor 10%, transparent);
}
.tool-approval-bar + .message-input-container .tool-prompt-hint {
  display: none;
}
/* 分离输入窗顶部只有 32px 的留白。 */
.detached-mode .tool-prompt-hint {
  bottom: calc(100% + 4px);
  padding-block: 1px;
}
.detached-mode .tool-prompt-hint > span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.message-input-container.dragging-over {
  background-color: var(--primary-color-alpha, rgba(64, 158, 255, 0.1));
  border-color: var(--primary-color);
}

.file-drop-hint {
  position: absolute;
  inset: 0;
  z-index: 10;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: inherit;
  background: var(--container-bg);
  color: var(--primary-color);
  backdrop-filter: blur(var(--ui-blur));
  pointer-events: none;
}

/* 分离模式下组件完全一致，只是添加更强的阴影 */
.message-input-container.detached-mode {
  /* 移除原本的沉底逻辑，改为绝对定位在顶部，向下生长 */
  position: absolute;
  top: 32px;
  left: 32px;
  right: 32px;
  bottom: auto;
  height: auto;
  margin: 0;
  border-bottom: var(--border-width) solid var(--border-color);
  border-bottom-left-radius: 24px; /* 恢复圆角 */
  border-bottom-right-radius: 24px;
  box-shadow:
    0 4px 8px rgba(0, 0, 0, 0.3),
    0 2px 4px rgba(0, 0, 0, 0.1);
  background-color: transparent;
}

.message-input-container.detached-mode::before {
  background-color: var(--detached-base-bg, var(--container-bg));
}

/* 分离模式壁纸层 */
.detached-wallpaper {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: -1;
  background-image: var(--wallpaper-url);
  background-size: cover;
  background-position: center;
  background-repeat: no-repeat;
  opacity: var(--wallpaper-opacity);
  pointer-events: none;
  border-radius: inherit;
}

.main-content {
  display: flex;
  flex: 1;
  gap: 6px;
  align-items: stretch;
  min-width: 0;
  background: transparent; /* Ensure it doesn't have its own background */
  /* 提升层级，确保在壁纸之上 */
  position: relative;
  z-index: 1;
}

/* 分离手柄的特定样式 */
.detachable-handle {
  flex-shrink: 0;
  width: 26px;
  padding: 0;
  /* MessageInput 的手柄是侧边的，补上边框和背景以保持可见性 */
  border: var(--border-width) solid var(--border-color);
  cursor: move;
  border-radius: 8px;
  align-self: flex-start;
}

/* 分离模式下，手柄也可以用于拖动窗口 */
.message-input-container.detached-mode .detachable-handle {
  cursor: move;
}

.input-content {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}

.input-extra-content {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 8px;
}

.input-wrapper {
  flex: 1;
  display: flex;
  flex-direction: column;
  border-radius: 8px; /* Slightly smaller radius for nesting */
}

.message-input-container:focus-within {
  border-color: var(--primary-color);
}

/* 分离模式下输入框沉底 */
.message-input-container.detached-mode .input-content {
  justify-content: flex-start; /* 分离模式下顶部对齐 */
}

.message-input-container.detached-mode .input-wrapper {
  flex: 1; /* 允许占据剩余空间 */
}

/* 拖拽调整大小手柄 - 位于顶部 */
.resize-handle {
  position: absolute;
  top: -3px; /* 向上偏移，与父容器上边框重合 */
  left: 50%;
  transform: translateX(-50%);
  width: 94%;
  height: 6px; /* 创建一个足够灵敏的拖拽热区 */
  cursor: row-resize; /* 提示用户此处可拖拽 */
  z-index: 10; /* 确保在最上层，高于内容和壁纸 */
  border-radius: 3px;
  transition: background-color 0.2s;
}

.resize-handle:hover {
  background-color: rgba(var(--primary-color-rgb, 64, 158, 255), 0.3);
}

.resize-handle:active {
  background-color: rgba(var(--primary-color-rgb, 64, 158, 255), 0.4);
}

/* 左侧调整宽度手柄 - 扩展的透明热区 */
.resize-handle-left {
  position: absolute;
  top: 0;
  bottom: 0;
  left: -8px; /* 热区超出容器边界 8px，更容易触发 */
  width: 24px; /* 扩展的热区宽度 */
  cursor: w-resize;
  z-index: 20;
}

/* 右侧调整宽度手柄 - 扩展的透明热区 */
.resize-handle-right {
  position: absolute;
  top: 0;
  bottom: 0;
  right: -8px; /* 热区超出容器边界 8px，更容易触发 */
  width: 16px; /* 扩展的热区宽度 */
  cursor: e-resize;
  z-index: 20;
}

/* 当左侧手柄被 hover 时，给容器添加左侧描边 */
.message-input-container.detached-mode:has(.resize-handle-left:hover) {
  border-left: 2px solid var(--primary-color);
}

/* 当右侧手柄被 hover 时，给容器添加右侧描边 */
.message-input-container.detached-mode:has(.resize-handle-right:hover) {
  border-right: 2px solid var(--primary-color);
}

/* 当手柄被激活（拖拽中）时，描边 */
.message-input-container.detached-mode:has(.resize-handle-left:active) {
  border-left: 2px solid var(--primary-color);
  box-shadow: -2px 0 8px rgba(var(--primary-color-rgb, 64, 158, 255), 0.3);
}

.message-input-container.detached-mode:has(.resize-handle-right:active) {
  border-right: 2px solid var(--primary-color);
  box-shadow: 2px 0 8px rgba(var(--primary-color-rgb, 64, 158, 255), 0.3);
}
</style>
