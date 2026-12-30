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
import AppearanceSlot from "@/appearance/AppearanceSlot.vue";
import ChatWallpaper from "@/appearance/ChatWallpaper.vue";
import { useChatAppearance } from "@/appearance/useChatAppearance";
import { useAppearanceInteractions } from "@/appearance/session";
import type { AgentEditorLocation } from "@/presentation/agent-editor";
import VirtualTextAttachments from "../VirtualTextAttachments.vue";
import type { VirtualTextAttachment } from "@/shared/chat/types/virtual-attachment";
import { useLlmChatUiState } from "@/tools/llm-chat/composables/ui/useLlmChatUiState";
import {
  ref,
  shallowRef,
  toRef,
  computed,
  onMounted,
  watch,
  nextTick,
  onBeforeUnmount,
  unref,
} from "vue";
import {
  useActiveElement,
  useDebounceFn,
  useElementSize,
  useResizeObserver,
  useWindowFocus,
  useWindowSize,
} from "@vueuse/core";
import { convertFileSrc, invoke } from "@/platform/native/core";
import { isNativeRuntime } from "@/platform/core/env";
import { hasQqRichClipboard } from "@/platform/native/clipboard";
import { getCurrentWindow, currentMonitor } from "@/platform/native/window";
import { useDetachable } from "@/composables/useDetachable";
import { useWindowSyncBus } from "@/composables/useWindowSyncBus";
import { chatWorkspaceWindowLabel } from "../../composables/ui/chatWorkspaceWindowLabel";
import { useWindowResize } from "@/composables/useWindowResize";
import { useChatFileInteraction } from "@/composables/useFileInteraction";
import { backendSessionsClient } from "@/services/backend-sessions-client";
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
import { applyCommand } from "../../services/slashCommandService";
import type { SlashCommandItem } from "../../types/slash-command";
import CharacterCardIntake from "./CharacterCardIntake.vue";
import MessageInputAttachments from "./MessageInputAttachments.vue";
import BranchQueueDock from "./BranchQueueDock.vue";
import KnowledgeReferenceChips from "./KnowledgeReferenceChips.vue";
import { assetManagerEngine } from "@/composables/useAssetManager";
import {
  useMaterialOwners,
  type ChatMaterial,
} from "../materials/chatMaterials";
import type { PlaceholderImage } from "./imagePlaceholderWidgets";
import {
  activeSessionMentions,
  type SessionMentions,
} from "@/shared/chat/session-mentions";
import SessionMentionPreview from "./SessionMentionPreview.vue";
import type { MentionAnchor } from "./sessionMentionEditor";
import { sessionMentionIcon } from "./sessionMentionWidgets";
import {
  sessionMentionDragEvent,
  type SessionMentionDrag,
} from "./sessionMentionDrag";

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
const bus = useWindowSyncBus();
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
  /** 聊天搜索面板是否打开；由 ChatArea 提供 */
  searchOpen?: boolean;
  /** 宿主是否提供聊天搜索；独立分离的输入框窗口不提供 */
  searchAvailable?: boolean;
}

interface MessageInputSendPayload {
  sessionId?: string;
  parentId?: string;
  content: string;
  attachments?: Asset[];
  virtualAttachments?: VirtualTextAttachment[];
  temporaryModel?: ModelIdentifier | null;
  thinkingOverride?: import("@/shared/chat/llm").ThinkingOverride;
  knowledgeReference?: KnowledgeReference | null;
  disableMacroParsing?: boolean;
  sessionMentions?: SessionMentions;
}

interface Emits {
  (e: "send", payload: MessageInputSendPayload): void;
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
async function runSlashCommand(item: SlashCommandItem) {
  const context = textareaRef.value?.getSlashCommandContext();
  if (!context || props.disabled) return;
  context.focus();
  await applyCommand(item, context);
}
const { height: viewportHeight } = useWindowSize();
const detachedAvailableHeight = ref(window.screen.availHeight);
const { height: panelHeight } = useElementSize(
  computed(() => panelHostRef.value?.$el)
);
const { height: extraContentHeight } = useElementSize(extraContentRef);
const { width: containerWidth, height: containerHeight } =
  useElementSize(containerRef);
const extraHeight = computed(
  () =>
    extraContentHeight.value + (activePanel.value ? panelHeight.value + 12 : 0)
);
const panelEnlarged = ref(false);
watch(
  () => activePanel.value?.id,
  () => {
    panelEnlarged.value = false;
  }
);
const regularLimit = computed(() => activePanel.value?.maxHeight ?? 360);
const detachedInsets = 92; // component offset, outer padding and bottom buffer
const fixedHeight = ref(80);
let measureFrame = 0;
// Read the three heights in the same layout pass. Separate observers can
// otherwise combine a new container height with the previous panel height.
useResizeObserver(
  () => [containerRef.value, panelHostRef.value?.$el, textareaRef.value?.$el],
  () => {
    if (measureFrame || !activePanel.value) return;
    measureFrame = requestAnimationFrame(() => {
      measureFrame = 0;
      const container = containerRef.value;
      const panel = panelHostRef.value?.$el;
      const editor = textareaRef.value?.$el;
      if (container && panel && editor) {
        fixedHeight.value = Math.max(
          0,
          Math.round(
            container.getBoundingClientRect().height -
              panel.getBoundingClientRect().height -
              editor.getBoundingClientRect().height
          )
        );
      }
    });
  }
);
const panelBudget = computed(() => {
  const available = props.isDetached
    ? detachedAvailableHeight.value - detachedInsets
    : viewportHeight.value - 156;
  const header = panelHostRef.value?.headerHeight || 36;
  return Math.max(
    0,
    Math.floor(available - fixedHeight.value - header - 40 - 4)
  );
});
const panelMaxHeight = computed(() =>
  Math.min(
    panelBudget.value,
    panelEnlarged.value ? Math.max(560, regularLimit.value) : regularLimit.value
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
const sessionMentionAvailability = computed(
  () => chatStore.contextStats?.sessionMentionUnavailable
);
const draftMentions = computed(() =>
  activeSessionMentions(inputText.value, inputManager.sessionMentions.value)
);
const mentionPreview = shallowRef<MentionAnchor>();
const mentionMenu = ref(false);
const expandWindow = computed(() =>
  inputStore.anyMenuOpen || !!mentionPreview.value || mentionMenu.value
);
const previewMention = computed(() =>
  mentionPreview.value
    ? draftMentions.value[mentionPreview.value.key]
    : undefined
);
const invalidPreviews = shallowRef<SessionMentions>({});
const invalidMentions = computed(() => {
  const invalid = new Set<string>();
  for (const [key, mention] of Object.entries(draftMentions.value)) {
    const source = chatStore.getSessionIndexById(mention.sessionId);
    const leaf = mention.pinnedLeafId ?? mention.leafId;
    const knownInvalid = invalidPreviews.value[key];
    if (
      !source ||
      (knownInvalid?.sessionId === mention.sessionId &&
        (knownInvalid.pinnedLeafId ?? knownInvalid.leafId) === leaf)
    )
      invalid.add(key);
  }
  return invalid;
});
const pinnedSources = computed(() =>
  Object.entries(draftMentions.value).flatMap(([key, mention]) => {
    const leaf = mention.pinnedLeafId ?? mention.leafId;
    if (!leaf) return [];
    const source = chatStore.getSessionIndexById(mention.sessionId);
    return [
      {
        key,
        sessionId: mention.sessionId,
        leaf,
        revision: source?.repositoryRevision ?? source?.updatedAt,
      },
    ];
  })
);
watch(
  () => JSON.stringify(pinnedSources.value),
  async (_current, _old, onCleanup) => {
    let active = true;
    onCleanup(() => {
      active = false;
    });
    const sources = new Map<
      string,
      ReturnType<typeof backendSessionsClient.get>
    >();
    await Promise.all(
      pinnedSources.value.map(async ({ key, sessionId, leaf }) => {
        if (!sources.has(sessionId))
          sources.set(sessionId, backendSessionsClient.get(sessionId));
        try {
          const source = await sources.get(sessionId);
          if (active) updateMentionInvalid(key, !source?.detail.nodes[leaf]);
        } catch (error) {
          if (active) logger.warn("检查引用分支失败", error);
        }
      })
    );
  },
  { immediate: true }
);
const draggingSession = ref(false);
let mentionCloseTimer: ReturnType<typeof setTimeout> | undefined;
function keepMentionPreview() {
  clearTimeout(mentionCloseTimer);
}
function closeMentionPreview(focusEditor = false) {
  keepMentionPreview();
  mentionPreview.value = undefined;
  if (focusEditor) textareaRef.value?.focus();
}
function openMentionPreview(target: MentionAnchor) {
  if (mentionPreview.value?.interactive && !target.interactive) return;
  keepMentionPreview();
  if (
    target.interactive &&
    mentionPreview.value?.interactive &&
    mentionPreview.value.anchor === target.anchor
  ) {
    closeMentionPreview(true);
    return;
  }
  mentionPreview.value = target;
}
function leaveMentionPreview() {
  if (mentionPreview.value?.interactive) return;
  keepMentionPreview();
  mentionCloseTimer = setTimeout(closeMentionPreview, 160);
}
function updateMentionInvalid(key: string, invalid: boolean) {
  const next = { ...invalidPreviews.value };
  if (invalid && draftMentions.value[key]) next[key] = draftMentions.value[key];
  else delete next[key];
  invalidPreviews.value = next;
}
function removePreviewMention() {
  const target = mentionPreview.value;
  if (!target) return;
  closeMentionPreview();
  textareaRef.value?.removeSessionMention(target.key);
}
function pinPreviewMention(leafId?: string) {
  const target = mentionPreview.value;
  if (target) textareaRef.value?.setSessionMentionBranch(target.key, leafId);
}
function handleMentionDrag(event: Event) {
  const { sessionId, phase } = (event as CustomEvent<SessionMentionDrag>)
    .detail;
  if (phase === "leave") {
    draggingSession.value = false;
    return;
  }
  if (
    props.disabled ||
    sessionId === chatStore.currentSessionId ||
    Object.values(draftMentions.value).some(
      (mention) => mention.sessionId === sessionId
    )
  )
    return;
  if (phase === "over") {
    draggingSession.value = true;
  } else if (!sessionMentionAvailability.value) {
    closeMentionPreview();
    textareaRef.value?.insertSessionMention(sessionId);
  }
}
function handleMentionEscape(event: KeyboardEvent) {
  if (event.isComposing) return;
  if (!mentionPreview.value?.interactive) return handleStickerEscape(event);
  event.preventDefault();
  event.stopPropagation();
  closeMentionPreview(true);
}
function closeMentionOnOutsideClick(event: PointerEvent) {
  if (!mentionPreview.value?.interactive) return;
  if (
    !(event.target as Element).closest(
      ".mention-preview, .chat-session-mention-chip"
    )
  )
    closeMentionPreview();
}
watch(
  [
    inputManager.activeSessionId,
    () => settings.value.uiPreferences.useNativeTextarea,
  ],
  () => {
    closeMentionPreview();
    invalidPreviews.value = {};
  }
);
watch(previewMention, (mention) => {
  if (!mention) closeMentionPreview();
});
const { profile: materialProfile } = useMaterialOwners();
let stickerSelection: { start: number; end: number } | undefined;
watch(
  () => activePanel.value?.id,
  () => {
    stickerSelection = undefined;
  },
  { flush: "sync" }
);
const assetBasePath = ref("");
const imageAttachments = computed(() =>
  inputManager.attachments.value.filter((asset) => asset.type === "image")
);
watch(
  () => imageAttachments.value.some((asset) => !asset.originalPath),
  async (needsBasePath) => {
    if (!needsBasePath || assetBasePath.value) return;
    try {
      assetBasePath.value = await assetManagerEngine.getAssetBasePath();
    } catch (error) {
      errorHandler.handle(error, { showToUser: false });
    }
  },
  { immediate: true }
);
const placeholderImages = computed(() => {
  const images = new Map<string, PlaceholderImage>();
  for (const asset of imageAttachments.value) {
    const status: PlaceholderImage["status"] =
      asset.importStatus === "error"
        ? "error"
        : asset.importStatus === "pending" || asset.importStatus === "importing"
          ? "pending"
          : undefined;
    const src = asset.originalPath
      ? asset.originalPath.startsWith("blob:")
        ? asset.originalPath
        : convertFileSrc(asset.originalPath)
      : assetBasePath.value
        ? assetManagerEngine.convertToAssetProtocol(
            asset.thumbnailPath || asset.path,
            assetBasePath.value
          )
        : "";
    const previewSrc =
      asset.thumbnailPath && assetBasePath.value
        ? assetManagerEngine.convertToAssetProtocol(
            asset.path,
            assetBasePath.value
          )
        : src;
    const image = { name: asset.name, src, previewSrc, status };
    images.set(asset.id, image);
    if (asset.uploadingId) images.set(asset.uploadingId, image);
  }
  for (const [id, image] of inputManager.pendingInlineImages.value)
    images.set(id, { ...image, status: "pending" });
  return images;
});

function saveStickerSelection() {
  stickerSelection = textareaRef.value?.getSelectionRange();
}
function dismissStickers() {
  stickerSelection = undefined;
  panel.close();
}
function closeStickers() {
  dismissStickers();
  textareaRef.value?.focus();
}
function handleStickerEscape(event: KeyboardEvent) {
  if (event.isComposing || activePanel.value?.id !== "stickers") return;
  event.preventDefault();
  event.stopPropagation();
  closeStickers();
}
async function selectSticker(image: ChatMaterial) {
  const editor = textareaRef.value;
  if (!editor || props.disabled) return "当前无法插入表情";
  const selection = stickerSelection ?? editor.getSelectionRange();
  stickerSelection = undefined;
  return inputManager.insertInlineImage(
    image,
    (text, pending) => {
      // 预览标记先放在选区末尾，导入成功后再替换原文。
      editor.insertText(
        text,
        pending ? selection.end : selection.start,
        selection.end,
        pending
      );
      inputText.value = editor.getValue();
      editor.focus();
    },
    editor.getValue().slice(selection.start, selection.end)
  );
}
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
watch(
  [
    currentAgentId,
    () => materialProfile.value?.id,
    () => chatStore.currentSessionId,
    inputManager.activeSessionId,
  ],
  () => {
    stickerSelection = undefined;
    inputManager.cancelInlineImageImports();
    if (activePanel.value?.id === "stickers") panel.close();
  },
  { flush: "sync" }
);
watch([currentAgentId, () => chatStore.currentSessionId], () => {
  if (activePanel.value && activePanel.value.id !== "input-settings")
    panel.close();
});

const agentStore = useAgentStore();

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

const activeElement = useActiveElement();
const windowFocused = useWindowFocus();
const inputFocused = computed(
  () =>
    windowFocused.value &&
    Boolean(containerRef.value?.contains(activeElement.value ?? null))
);
const hasDraft = computed(() => inputText.value.trim().length > 0);
const hasAttachments = computed(
  () =>
    attachmentManager.hasAttachments.value ||
    inputManager.virtualAttachments.value.length > 0 ||
    inputManager.pendingInlineImages.value.size > 0
);
const appearanceSources = {
  inputFocused: () => inputFocused.value,
  hasDraft: () => hasDraft.value,
  hasAttachments: () => hasAttachments.value,
  dragging: () => isDraggingOver.value,
};
const appearance = props.isDetached
  ? useChatAppearance(true, appearanceSources)
  : undefined;
if (!props.isDetached) useAppearanceInteractions(appearanceSources);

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
  expanding: boolean = expandWindow.value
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
      (containerHeight.value + detachedInsets) * scale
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
let stopWatchingPosition: (() => void) | undefined;
onBeforeUnmount(() => {
  inputUnmounted = true;
  stopWatchingPosition?.();
  cancelAnimationFrame(measureFrame);
  inputManager.cancelInlineImageImports();
  panel.close();
  keepMentionPreview();
  containerRef.value?.removeEventListener(
    sessionMentionDragEvent,
    handleMentionDrag
  );
  window.removeEventListener("pointerdown", closeMentionOnOutsideClick, true);
});
// 监听菜单状态变化
watch(
  expandWindow,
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

// 运行中切换编辑器后，附件占位符替换也要使用当前实例。
watch(textareaRef, (editor) => inputManager.registerEditor(editor), {
  flush: "post",
});

onMounted(async () => {
  inputStore.isDetached = props.isDetached ?? false;
  containerRef.value?.addEventListener(
    sessionMentionDragEvent,
    handleMentionDrag
  );
  window.addEventListener("pointerdown", closeMentionOnOutsideClick, true);

  // 注册回调到 Store
  inputStore.registerTextareaRef(textareaRef);
  inputStore.registerSendCallback((payload?: MessageInputSendPayload) => {
    if (!payload) return;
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
    const onMove = useDebounceFn(() => updateDetachedWindowSize(), 120);
    try {
      const stop = await getCurrentWindow().onMoved(() => {
        void onMove();
      });
      if (inputUnmounted) stop();
      else stopWatchingPosition = stop;
    } catch (error) {
      logger.warn("监听独立输入窗移动失败", error);
    }
  }
});

/**
 * 获取分离窗口的配置
 */
const getDetachConfig = (e?: MouseEvent) => {
  if (!headerRef.value) return null;

  const config = headerRef.value.getDetachableConfig(e);
  config.metadata = {
    ...config.metadata,
    chatWorkspaceWindowLabel: chatWorkspaceWindowLabel(
      bus.windowType,
      bus.windowLabel
    ),
  };

  // 应用开发者设置：强制允许原生缩放
  if (settings.value.developer.forceNativeResize) {
    config.disableNativeResize = false;
  }

  const rect = containerRef.value?.getBoundingClientRect();
  if (rect) {
    config.width = rect.width + 80;
    config.height = rect.height + 80;

    // 手柄随主题移动，以实际按下位置为拖动锚点。
    config.handleOffsetX = e ? e.clientX - rect.left : rect.width / 2;
    config.handleOffsetY = e ? e.clientY - rect.top : rect.height / 2;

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
// 手柄自身由 ComponentHeader 处理窗口拖动，空白处也可移动悬浮窗。
const handleBackgroundDrag = (event: MouseEvent) => {
  if (!props.isDetached || event.button !== 0 || event.detail > 1) return;
  const target = event.target as HTMLElement;
  if (
    target === containerRef.value ||
    target.matches(".input-content, .input-wrapper, .detached-wallpaper")
  ) {
    getCurrentWindow().startDragging();
  }
};

const handleDragStart = (e: MouseEvent) => {
  if (e.button !== 0) return;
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
    class="chat-input"
    v-bind="appearance ?? {}"
    :data-detached="Boolean(isDetached)"
    :data-expanded="isExpanded"
    :data-editor="
      settings.uiPreferences.useNativeTextarea ? 'native' : 'codemirror'
    "
    :class="[
      'message-input-container',
      { 'detached-mode': isDetached, 'dragging-over': isDraggingOver },
    ]"
    @mousedown="handleBackgroundDrag"
    @keydown.esc.capture="handleMentionEscape"
    @paste.capture="handleQqImagePaste"
  >
    <div v-if="isDraggingOver" class="file-drop-hint" role="status">
      {{
        isPathOnlyDrop ? "松开插入路径" : "松开添加附件 · 按住 Alt 仅插入路径"
      }}
    </div>
    <div v-else-if="draggingSession" class="file-drop-hint" role="status">
      {{ sessionMentionAvailability || "松开引用会话" }}
    </div>
    <SessionMentionPreview
      v-if="mentionPreview && previewMention"
      :target="mentionPreview"
      :mention="previewMention"
      :disabled="disabled"
      @enter="keepMentionPreview"
      @leave="leaveMentionPreview"
      @close="closeMentionPreview(true)"
      @pin="pinPreviewMention"
      @remove="removePreviewMention"
      @invalid="updateMentionInvalid"
    />
    <!-- 分离模式下的壁纸层 -->
    <ChatWallpaper
      v-if="isDetached && settings.uiPreferences.showWallpaperInDetachedMode"
      host="input"
    />

    <AppearanceSlot name="input.background" />
    <AppearanceSlot name="input.top" />
    <AppearanceSlot name="input.foreground" />
    <!-- 调整高度手柄 - 非悬浮模式下在顶部 -->
    <div
      v-if="!isDetached"
      class="resize-handle chat-input-resize"
      @mousedown="handleInputResizeStart"
      @dblclick="handleResizeDoubleClick"
      title="拖拽调整高度（双击重置）"
    ></div>

    <div class="main-content input-content chat-input-content">
      <BranchQueueDock class="chat-input-queue" />
      <InputPanelHost
        v-if="activePanel"
        ref="panelHostRef"
        class="chat-input-panel"
        :data-panel-id="activePanel.id"
        v-model:collapsed="panelCollapsed"
        v-model:enlarged="panelEnlarged"
        :can-enlarge="panelBudget > regularLimit && regularLimit < 560"
        :panel="activePanel"
        :content-id="panel.contentId"
        :style="{ '--input-panel-max-height': `${panelMaxHeight}px` }"
        @close="
          activePanel?.id === 'stickers' ? closeStickers() : panel.close(true)
        "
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
        class="input-extra-content chat-input-extras"
      >
        <KnowledgeReferenceChips class="chat-input-references" />
        <MessageInputAttachments
          class="chat-input-attachments"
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
      <div
        v-if="
          settings.uiPreferences.useNativeTextarea &&
          Object.keys(draftMentions).length
        "
        class="native-mention-chips"
      >
        <button
          v-for="(mention, key) in draftMentions"
          :key="key"
          class="chat-session-mention-chip"
          type="button"
          :data-invalid="invalidMentions.has(String(key)) || undefined"
          aria-haspopup="dialog"
          @pointerenter="
            openMentionPreview({
              key: String(key),
              anchor: $event.currentTarget as HTMLElement,
              interactive: false,
            })
          "
          @pointerleave="leaveMentionPreview"
          @click="
            openMentionPreview({
              key: String(key),
              anchor: $event.currentTarget as HTMLElement,
              interactive: true,
            })
          "
        >
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.6"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path :d="sessionMentionIcon" />
          </svg>
          <span>{{ mention.label }}</span>
        </button>
      </div>
      <div class="input-wrapper chat-input-layout" data-session-mention-drop>
        <component
          :is="
            settings.uiPreferences.useNativeTextarea
              ? ChatTextareaEditor
              : ChatCodeMirrorEditor
          "
          class="chat-input-editor"
          ref="textareaRef"
          v-model:value="inputText"
          :session-mentions="draftMentions"
          :session-mention-scope="inputManager.activeSessionId.value"
          :session-mention-availability="sessionMentionAvailability"
          :invalid-session-mentions="invalidMentions"
          v-bind="
            settings.uiPreferences.useNativeTextarea
              ? {}
              : { placeholderImages }
          "
          :disabled="disabled"
          :placeholder="placeholderText"
          :height="editorHeight"
          :max-height="editorMaxHeight"
          :send-key="settings.shortcuts.send"
          :is-detached="props.isDetached"
          @click="activePanel?.id === 'stickers' && dismissStickers()"
          @submit="inputStore.handleSend()"
          @paste="inputStore.handlePaste"
          @update-draft="inputManager.setDraftTextWithSessionMentions"
          @mention-menu="mentionMenu = $event"
          @preview-mention="openMentionPreview"
          @leave-mention="leaveMentionPreview"
        />
        <!-- 悬浮窗手柄：非悬浮模式用于触发分离，悬浮模式用于拖动窗口 -->
        <ComponentHeader
          v-if="isDetached || settings.uiPreferences.enableDetachableHandle"
          ref="headerRef"
          id="llm-chat:chat-input"
          position="inline"
          :drag-mode="isDetached ? 'window' : 'detach'"
          show-actions
          :collapsible="false"
          class="detachable-handle chat-input-handle"
          @mousedown="handleDragStart"
          @detach="handleDetach"
        />

        <MessageInputToolbar
          ref="toolbarRef"
          :compact-statistics="containerWidth < 650"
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
          :select-sticker="selectSticker"
          :save-sticker-selection="saveStickerSelection"
          :close-stickers="closeStickers"
          :run-slash-command="runSlashCommand"
          @new-text-attachment="textAttachmentsRef?.openNew()"
          @toggle-streaming="toggleStreaming"
          @toggle-expand="toggleExpand"
          @unlock-input-height="resetCustomHeight"
          @open-agent-settings="handleOpenAgentSettings"
          @toggle-search="emit('toggle-search')"
        />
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

<style scoped src="./inputLayout.css"></style>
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

.native-mention-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  padding: 4px 14px 0;
}

:global(.chat-session-mention-chip) {
  display: inline-flex;
  align-items: center;
  vertical-align: baseline;
  gap: 4px;
  max-width: min(30ch, 100%);
  padding: 0 5px;
  border: 1px solid transparent;
  border-radius: 4px;
  background: color-mix(in srgb, var(--primary-color) 12%, transparent);
  color: var(--primary-color);
  font: inherit;
  line-height: inherit;
  cursor: pointer;
}

:global(.chat-session-mention-chip:hover),
:global(.chat-session-mention-chip:focus-visible) {
  border-color: currentColor;
}

:global(.chat-session-mention-chip[data-invalid]) {
  color: var(--el-color-danger);
  background: color-mix(in srgb, var(--el-color-danger) 12%, transparent);
}

:global(.chat-session-mention-chip svg) {
  flex: none;
}

:global(.chat-session-mention-chip span) {
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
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
  box-shadow:
    0 4px 8px rgba(0, 0, 0, 0.3),
    0 2px 4px rgba(0, 0, 0, 0.1);
  background: transparent;
}

.message-input-container.detached-mode::before {
  background: var(
    --chat-input-bg,
    var(--detached-base-bg, var(--container-bg))
  );
}

.input-extra-content {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 8px;
}

.message-input-container:focus-within {
  border-color: var(--chat-input-focus-color, var(--primary-color));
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
  left: -12px; /* 热区止于内容起点，避开工具行的拖动柄 */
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
