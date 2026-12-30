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
import { parsePreviewEmbeds } from "@/shared/chat/preview-artifacts";
import { planMessageRegions, hostedToolProps } from "../../utils/planMessageRegions";
import ChatPreviewArtifact from "./ChatPreviewArtifact.vue";
import { applyRegexRulesToMessageParts } from "../../utils/chatRegexUtils";
import { useAttachmentCharacterCount } from "../../composables/features/useAttachmentCharacterCount";
import { backendChatAttachmentTextClient } from "@/services/backend-chat-attachment-text-client";
import { getBrowserClipboard } from "@/platform/browser";

import StreamingIndicator from "./StreamingIndicator.vue";
import NativeToolProgress from "./NativeToolProgress.vue";
import NativeToolArgumentEditor from "./NativeToolArgumentEditor.vue";
import {
  matchesNativeReceipt,
  nativeHistoryRequests,
  parseNativeArguments,
  receiptCalls,
  resolveNativeHistoryCall,
  type NativeArgumentEdit,
} from "@/shared/chat/native-tool-history";
import { previewToolError } from "../../utils/toolResultContent";
import { resolveToolDisplay, nativeRecordKind } from "@/shared/chat/tool-display";
import type { CollapseStrategy } from "../screenshot/screenshotTypes";
import { useMessageReading, useToolDisclosure } from "../../composables/ui/useMessageReadingState";
import MessageStatistics from "./MessageStatistics.vue";
import { reportMessageCharacterCount } from "../../composables/ui/useMessagePresentation";
import VirtualTextAttachments from "../VirtualTextAttachments.vue";
import {
  getMessageText,
  getMessageReasoning,
  replaceMessageText,
  type MessagePart,
} from "@/shared/chat/content";
import {
  getOrCreateStreamingMessageSource,
  isStreamingPartActive,
  ReplayableMessageStreamSource,
  streamingArtifacts,
} from "../../composables/chat/useStreamingMessageSources";
import type { VirtualTextAttachment } from "../../../../shared/chat/types/virtual-attachment";
import {
  cloneVirtualAttachments,
  textCharacterCount,
} from "../../../../shared/chat/virtual-attachments";
import { useLlmChatUiState } from "@/tools/llm-chat/composables/ui/useLlmChatUiState";
import {
  ref,
  computed,
  type Ref,
  watch,
  provide,
  nextTick,
  shallowRef,
  defineAsyncComponent,
  inject,
  h,
} from "vue";
import { convertFileSrc } from "@/platform/native/core";
import {
  Copy,
  Check,
  GitBranch,
  Languages,
  MessageSquareText,
  Loader2,
  Trash2,
  Wand2,
  FileAudio,
  Square,
} from "lucide-vue-next";
import { useResizeObserver, useIntersectionObserver } from "@vueuse/core";
import type {
  ChatMessageNode,
  TranslationDisplayMode,
} from "../../../../shared/chat/types/message";
import type {
  ChatSessionIndex,
  ChatSessionDetail,
} from "../../../../shared/chat/session";
import type { Asset } from "@/types/asset-management";
import { ElMessageBox } from "element-plus";
import {
  activeSessionMentions,
  mentionRanges,
  messageMentionBindings,
  type SessionMentions,
} from "@/shared/chat/session-mentions";
import { isUserIntentNode } from "@/shared/chat/user-intent";
import SessionMentionPreview from "../message-input/SessionMentionPreview.vue";
import type { MentionAnchor } from "../message-input/sessionMentionEditor";
import { customMessage } from "@/utils/customMessage";
import { createModuleLogger } from "@/utils/logger";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { useModelReselection } from "../../composables/ui/useModelReselection";
import { useChatSettings } from "../../composables/settings/useChatSettings";
import { messageActionContextKey } from "@/tools/rich-text-renderer/composables/useMessageAction";
import { provideMessageAssetContext } from "@/tools/agent-manager/composables/useAgentAssetContext";
import { messageAssetOwnerId } from "@/shared/agents/asset-bindings";
import { useAgentStore } from "@/tools/agent-manager/stores/agentStore";
import { useLlmChatStore } from "../../stores/llmChatStore";
import { useTranscriptionManager } from "../../composables/features/useTranscriptionManager";
import { useImageViewer } from "@/composables/useImageViewer";
import { useUserProfileStore } from "../../stores/userProfileStore";
import { assetManagerEngine } from "@/composables/useAssetManager";
import { MacroProcessor } from "../../macro-engine";
import {
  processMacros,
  buildMacroContext,
} from "../../core/context-utils/macro";
import {
  resolveRawRules,
  filterRulesByRole,
  filterRulesByDepth,
  processRulesWithMacros,
} from "../../utils/chatRegexUtils";
import { createMacroContext } from "../../../../shared/chat/macros/context";
import type { ChatRegexRule } from "../../../../shared/chat/chat-regex";
import { processMessageAssetsSync } from "../../utils/agentAssetUtils";
import { fixVcpEmoticonUrl } from "@/tools/vcp-connector/utils/emoticonFixer";
import { isEqual } from "lodash-es";
import { mergeStyleOptions } from "@/tools/rich-text-renderer/utils/styleUtils";
import {
  buildRichTextRendererSettings,
  resolveMessageEnterAnimationEnabled,
} from "../../utils/richTextRendererSettings";
import { planOrderedMarkdown } from "@/tools/rich-text-renderer/core/orderedMarkdown";
import RichTextRenderer from "@/tools/rich-text-renderer/RichTextRenderer.vue";
import { useMessageHeightSource } from "../../composables/ui/useMessageHeightSource";
import {
  rendererReadingAreaKey,
  rendererReadingScopeKey,
  rendererRowGeometryKey,
} from "@/tools/rich-text-renderer/composables/useRendererDisplay";
import LlmThinkNode from "@/tools/rich-text-renderer/components/nodes/LlmThinkNode.vue";
import VcpToolNode from "@/tools/rich-text-renderer/components/nodes/VcpToolNode.vue";
import AttachmentCard from "../AttachmentCard.vue";
import EditableAttachmentList from "../EditableAttachmentList.vue";
import ChatCodeMirrorEditor from "../message-input/ChatCodeMirrorEditor.vue";
import ChatTextareaEditor from "../message-input/ChatTextareaEditor.vue";
import { useAttachmentManager } from "../../composables/features/useAttachmentManager";
import { useMessageResources } from "../../composables/features/useMessageResources";
import MessageFileDialog from "./MessageFileDialog.vue";
import MessageEditFileArea from "./MessageEditFileArea.vue";
import { generateAssetPlaceholder } from "../../../../shared/chat/asset-placeholders";
import BaseDialog from "@/components/common/BaseDialog.vue";
import DocumentViewer from "@/components/common/DocumentViewer.vue";

const logger = createModuleLogger("MessageContent");
const { settings } = useChatSettings();
const rendererSettingsProps = computed(() =>
  buildRichTextRendererSettings(settings.value.uiPreferences, {
    streamEffect: currentAgent.value?.streamEffect,
    toolDisplay: currentAgent.value?.toolDisplay,
    defaultToolCallCollapsed: currentAgent.value?.defaultToolCallCollapsed,
    screenshotMode: props.screenshotMode,
  })
);
const transcriptionManager = useTranscriptionManager();
const { computeWillUseTranscription } = transcriptionManager;
const imageViewer = useImageViewer();
const macroProcessor = new MacroProcessor();

interface Props {
  hideStatistics?: boolean;
  hideDiagnostics?: boolean;
  hideStreamingIndicator?: boolean;
  sessionIndex: ChatSessionIndex | null;
  sessionDetail: ChatSessionDetail | null;
  pairedToolResult?: ChatMessageNode;
  message: ChatMessageNode;
  isEditing?: boolean;
  savingEdit?: "edit" | "branch";
  isTranslating?: boolean;
  translationContent?: string;
  llmThinkRules?: import("@/shared/rich-text/types").LlmThinkRule[];
  richTextStyleOptions?: import("@/shared/rich-text/types").RichTextRendererStyleOptions;
  messageDepth?: number;
  /** 截图模式: 隐藏编辑入口、流式指示器、渐进预览图等 */
  screenshotMode?: boolean;
  /** 阻断编辑提交，用于会话只读透视 */
  readonly?: boolean;
}

interface Emits {
  (e: "save-edit", newContent: MessagePart[], attachments?: Asset[], virtualAttachments?: VirtualTextAttachment[], nativeArgumentEdits?: NativeArgumentEdit[], sessionMentions?: SessionMentions): void;
  (e: "cancel-edit"): void;
  (e: "save-to-branch", newContent: MessagePart[], attachments?: Asset[], virtualAttachments?: VirtualTextAttachment[], nativeArgumentEdits?: NativeArgumentEdit[], sessionMentions?: SessionMentions): void;
}

const props = withDefaults(defineProps<Props>(), {
  isEditing: false,
  isTranslating: false,
  translationContent: "",
  messageDepth: 0,
  screenshotMode: false,
  readonly: false,
});

// 提供消息 ID 给后代组件（如可交互按钮）
provide("messageId", props.message.id);
// 提供设置给后代组件
provide("chatSettings", settings);
const emit = defineEmits<Emits>();
const parentSessionReadOnly = inject(
  "isSessionReadOnly",
  computed(() => false)
);
const isSessionReadOnly = computed(
  () => props.readonly || parentSessionReadOnly.value
);

const { currentAgentId } = useLlmChatUiState();
const agentStore = useAgentStore();
const llmChatStore = useLlmChatStore();
const firstDisplay = useMessageReading(props.message.id);
const nativePreview = computed(() => {
  if (props.screenshotMode || props.message.role !== "assistant" || props.message.metadata?.toolCallsRequested?.length) return;
  const preview = llmChatStore.nativeToolPreviews?.get(props.message.id);
  return preview?.interrupted ? undefined : preview;
});
const recoveryErrorHandler = createModuleErrorHandler("MessageContent");
const { openModelReselectDialog, getTemporaryModelPayload } =
  useModelReselection();
const recoveryBusy = ref(false);
const recovery = computed(() =>
  props.hideDiagnostics || props.screenshotMode
    ? undefined
    : props.message.metadata?.toolReplyRecovery
);
async function recoverToolReply(action: "reply" | "model" | "continue") {
  if (recoveryBusy.value || isSessionReadOnly.value) return;
  recoveryBusy.value = true;
  try {
    const selection =
      action === "model"
        ? await openModelReselectDialog(props.message.metadata)
        : undefined;
    if (action === "model" && !selection) return;
    const options = {
      sessionId: props.sessionDetail?.id,
      ...(selection
        ? { modelId: selection.model.id, profileId: selection.profile.id }
        : getTemporaryModelPayload()),
    };
    if (action === "continue")
      await llmChatStore.continueGeneration(props.message.id, options);
    else await llmChatStore.regenerateFromNode(props.message.id, options);
  } catch (error) {
    recoveryErrorHandler.handle(error, { userMessage: "重新请求回复失败" });
  } finally {
    recoveryBusy.value = false;
  }
}
const userProfileStore = useUserProfileStore();
async function saveTextAttachment(
  original: VirtualTextAttachment | null,
  updated: VirtualTextAttachment,
  branch: boolean
) {
  if (isSessionReadOnly.value || !original || !props.sessionDetail)
    throw new Error("当前消息只可预览");
  const session = props.sessionDetail;
  if (llmChatStore.isSessionGenerating(session.id))
    throw new Error("请完成或停止生成后再修改材料");
  const node = session.nodes[props.message.id];
  if (!node) throw new Error("消息已被删除，请复制内容后关闭编辑器");
  const current = node.virtualAttachments?.find(
    (item) => item.id === original.id
  );
  if (
    !current ||
    current.text !== original.text ||
    current.title !== original.title
  ) {
    throw new Error("材料已被修改，请复制当前内容后重新打开");
  }
  const attachments = cloneVirtualAttachments(node.virtualAttachments).map(
    (item) => (item.id === original.id ? updated : item)
  );
  if (branch) {
    await llmChatStore.createBranchFromEdit(
      node.id,
      node.content,
      node.attachments,
      session.id,
      { virtualAttachments: attachments }
    );
  } else {
    await llmChatStore.updateNodeData(
      node.id,
      { virtualAttachments: attachments },
      session.id
    );
  }
}

/**
 * 根据绑定模式获取 agentId 和 userProfileId
 */
function getAgentAndUserProfileIds(
  metadata: any,
  bindingMode: "message" | "session" = "message"
): { agentId: string | undefined; userProfileId: string | undefined } {
  let agentId: string | undefined;
  let userProfileId: string | undefined;

  if (bindingMode === "message") {
    // 消息绑定模式：优先使用消息元数据，回退到当前激活的 Agent/User 配置
    agentId = metadata?.agentId ?? currentAgentId.value ?? undefined;
    // 确定 User Profile ID (Message-Bound 优先，Agent 绑定回退，Global 回退)
    userProfileId = metadata?.userProfileId;
    if (!userProfileId) {
      const agent = agentId ? agentStore.getAgentById(agentId) : undefined;
      userProfileId = userProfileStore.getEffectiveProfile(
        agent?.userProfileId
      )?.id;
    }
  } else {
    // 会话绑定模式：忽略消息元数据，使用当前激活的 Agent 和全局档案
    agentId = currentAgentId.value ?? undefined;
    const agent = agentId ? agentStore.getAgentById(agentId) : undefined;
    userProfileId = userProfileStore.getEffectiveProfile(
      agent?.userProfileId
    )?.id;
  }

  return { agentId, userProfileId };
}

// 获取当前生效的 Agent
const currentAgent = computed(() => {
  const { agentId } = getAgentAndUserProfileIds(
    props.message.metadata,
    "message"
  );
  return agentId ? agentStore.getAgentById(agentId) : undefined;
});

// 提供 Agent 交互配置给后代组件
provide(
  "agentInteractionConfig",
  computed(() => currentAgent.value?.interactionConfig)
);

provide(
  messageActionContextKey,
  computed(() => ({
    messageId: props.message.id,
    sessionId: props.sessionDetail?.id,
    readonly: isSessionReadOnly.value,
    createBranch: currentAgent.value?.interactionConfig?.sendButtonCreateBranch,
    hasChildren: props.message.childrenIds.length > 0,
  }))
);

// 附件管理器 - 用于编辑模式（使用默认配置）
const attachmentManager = useAttachmentManager();
const sortingFiles = ref(false);
watch(attachmentManager.count, (count) => {
  if (count < 2) sortingFiles.value = false;
});

// 统一解析当前消息实际对应的模型和配置 ID
const resolvedModelAndProfile = computed(() => {
  const metadata = props.message.metadata;
  let modelId = metadata?.modelId;
  let profileId = metadata?.profileId;

  // 如果是用户消息，且没有模型信息，尝试从其子节点（助手消息）中获取发送时实际使用的模型
  if (
    (!modelId || !profileId) &&
    props.message.role === "user" &&
    props.sessionDetail?.nodes
  ) {
    for (const childId of props.message.childrenIds) {
      const childNode = props.sessionDetail.nodes[childId];
      if (
        childNode?.role === "assistant" &&
        childNode.metadata?.modelId &&
        childNode.metadata?.profileId
      ) {
        modelId = childNode.metadata.modelId;
        profileId = childNode.metadata.profileId;
        break;
      }
    }
  }

  // 回退到当前激活的 Agent 配置
  if (!modelId || !profileId) {
    const activeAgentId = currentAgentId.value;
    if (activeAgentId) {
      const agentConfig = agentStore.getAgentConfig(activeAgentId);
      if (agentConfig) {
        modelId = modelId || agentConfig.modelId;
        profileId = profileId || agentConfig.profileId;
      }
    }
  }

  return { modelId, profileId };
});

const getWillUseTranscription = (asset: Asset) => {
  if (!settings.value.transcription.enabled) {
    return false;
  }

  const { modelId, profileId } = resolvedModelAndProfile.value;

  // 如果仍然没有模型信息，返回 true（默认需要转写）
  if (!modelId || !profileId) {
    return true;
  }

  // 使用统一方法计算
  return computeWillUseTranscription(
    asset,
    modelId,
    profileId,
    props.messageDepth
  );
};

// 是否有附件 - 非编辑模式显示原始附件
const hasAttachments = computed(() => {
  return props.message.attachments && props.message.attachments.length > 0;
});

// 渲染内容
const displayedContent = ref(getMessageText(props.message));
const { viewer: assetViewer, libraries: assetLibraries } =
  provideMessageAssetContext(
    () => {
      const { metadata, role } = props.message;
      return metadata?.isPresetDisplay
        ? currentAgent.value?.id
        : messageAssetOwnerId(metadata, role);
    },
    () => agentStore.agents,
    () => `${displayedContent.value}\n${getMessageReasoning(props.message)}`,
    () => props.message.metadata?.assetBindings
  );
provide("currentAgent", assetViewer);
const renderedParts = computed(() =>
  replaceMessageText(props.message.content, "text", displayedContent.value)
);
const embeds = computed(() => {
  const { role, metadata } = props.message;
  if (
    role !== "assistant" ||
    metadata?.isPresetDisplay ||
    metadata?.isCompressionNode ||
    metadata?.vcpResponse?.toolRequest ||
    metadata?.toolCallsRequested?.length
  )
    return [];
  return parsePreviewEmbeds(displayedContent.value);
});
const artifacts = computed(() => {
  const works = new Map(streamingArtifacts(props.message.id));
  for (const artifact of props.message.metadata?.previewArtifacts ?? [])
    works.set(artifact.path, artifact);
  return works;
});
const singleText = computed(
  () =>
    !embeds.value.length &&
    !props.message.metadata?.hostedVcpBatches?.length &&
    renderedParts.value.filter((part) => part.type === "text").length === 1
);
const displayRegions = computed(() => {
  const plan = (parts: MessagePart[]) =>
    planOrderedMarkdown(
      singleText.value
        ? parts
        : applyRegexRulesToMessageParts(
            parts,
            processedRules.value,
            isGenerating.value
          ),
      {
        llmThinkRules: frozenLlmThinkRules.value,
        vcpFuzzyModeEnabled: rendererSettingsProps.value.vcpFuzzyModeEnabled,
        isStreaming: isGenerating.value,
      }
    );
  return planMessageRegions(
    renderedParts.value,
    embeds.value,
    props.message.metadata?.hostedVcpBatches,
    plan
  );
});

// 编辑状态
const removedTextIds = ref(new Set<string>());
const visibleTextAttachments = computed(() =>
  props.isEditing && removedTextIds.value.size
    ? props.message.virtualAttachments?.filter(item => !removedTextIds.value.has(item.id))
    : props.message.virtualAttachments
);
const draftParts = ref<MessagePart[]>([]);
const draftCalls = ref<Array<{
  id: string;
  requestId: string;
  toolName: string;
  original: string;
  arguments: string;
}>>([]);
const editingCall = computed(() => draftCalls.value.find((call) => call.id === editingPartId.value));
const argumentEdits = computed(() => draftCalls.value
  .filter((call) => call.arguments !== call.original)
  .map(({ requestId, arguments: raw }) => ({ requestId, arguments: raw })));
const editingPartId = ref("");
const editingContent = computed({
  get: () =>
    draftParts.value.find((part) => part.id === editingPartId.value)?.text ??
    "",
  set: (text: string) => {
    if (props.savingEdit) return;
    const part = draftParts.value.find(
      (item) => item.id === editingPartId.value
    );
    if (part) part.text = text;
  },
});
const editMentions = shallowRef<SessionMentions>({});
const editPreview = shallowRef<MentionAnchor>();
const partMentions = computed(() => {
  if (!props.isEditing || !isUserIntentNode(props.message) ||
      props.message.id.startsWith("preset-") ||
      !draftParts.value.some(part => part.id === editingPartId.value && part.type === "text"))
    return;
  return activeSessionMentions(editingContent.value, editMentions.value);
});
function updateEditDraft(text: string, bindings: SessionMentions) {
  if (props.savingEdit) return;
  editingContent.value = text;
  editMentions.value = activeSessionMentions(
    getMessageText({content:draftParts.value}),
    {...editMentions.value, ...bindings}
  );
}
function previewEditMention(anchor: MentionAnchor) {
  if (anchor.interactive) editPreview.value = anchor;
}
function changeEditMention(remove: boolean, leafId?: string) {
  const target = editPreview.value;
  if (!target) return;
  editPreview.value = undefined;
  if (remove) editorRef.value?.removeSessionMention(target.key);
  else editorRef.value?.setSessionMentionBranch(target.key, leafId);
}
watch(editingPartId, () => { editPreview.value = undefined; });
function removeEditingPart() {
  draftParts.value = draftParts.value.filter(
    (part) => part.id !== editingPartId.value
  );
  editingPartId.value = draftParts.value[0]?.id ?? draftCalls.value[0]?.id ?? "";
}
function addEditingText() {
  const id = crypto.randomUUID();
  draftParts.value.push({ id, type: "text", text: "" });
  editingPartId.value = id;
}

// 错误信息复制状态
const errorCopied = ref(false);
const emptyDiagnosticCopied = ref(false);

// 文档预览状态
const CollectAssetDialog = defineAsyncComponent(
  () => import("@/tools/agent-manager/components/CollectAssetDialog.vue")
);
const {
  resources,
  preview: filePreview,
  collectingId,
} = useMessageResources(props);
const documentPreviewVisible = ref(false);
const previewingAsset = ref<Asset | null>(null);
// 判断是否正在推理中
const isReasoning = computed(() => {
  const metadata = props.message.metadata;

  return !!(
    (props.message.status === "generating" ||
      props.message.status === "waiting") &&
    props.message.content.some(
      (part) =>
        part.type === "reasoning" &&
        isStreamingPartActive(props.message.id, part.id)
    ) &&
    !metadata?.error && // 如果有错误，停止动画
    llmChatStore.isNodeGenerating(props.message.id) // 增加 store 校验，确保 executor 还在运行
  );
});

// 判断是否正在生成内容（原文）
const isGenerating = computed(() => {
  return !!(
    (props.message.status === "generating" ||
      props.message.status === "waiting") &&
    !props.message.metadata?.error &&
    llmChatStore.isNodeGenerating(props.message.id) // 增加 store 校验
  );
});

// 节点生命周期也用于空白占位和作品状态。紧凑布局只接管三点的绘制。
// 不依赖运行时 generatingNodes 注册集合，避免「等待中 → 生成中」状态切换瞬间
// （运行时集合注册 / 跨窗口同步存在异步延迟）导致指示器闪断或丢失。
const showStreamingIndicator = computed(() => {
  return !!(
    (props.message.status === "generating" ||
      props.message.status === "waiting") &&
    !props.message.metadata?.error
  );
});

const streamingSource = computed(() => {
  if (!isGenerating.value || !singleText.value)
    return undefined;
  return getOrCreateStreamingMessageSource(
    props.message.id,
    displayedContent.value || getMessageText(props.message)
  );
});

// 渲染器在挂载时订阅。正文被重写时跟随新流，结束时保留已有 HTML 节点。
const originalRendererKey = ref(0);
watch([() => props.message.id, streamingSource], ([id, source], [oldId]) => {
  if (id !== oldId || source) originalRendererKey.value++;
});

const renderedMentions = computed(() =>
  messageMentionBindings(props.message, props.sessionDetail?.nodes)
);
function renderMentions(text: string) {
  if (!text.includes("【@")) return text;
  const bindings = renderedMentions.value;
  if (!bindings) return text;
  for (const {from, to, label, key} of mentionRanges(text, bindings).reverse()) {
    const title = label.replace(/[\\[\]<>*_~\x60&$]/gu, (char) => "\\" + char);
    text = text.slice(0, from) + "[@"+title+"](#chat-mention-"+key+")" + text.slice(to);
  }
  return text;
}

async function openSessionMention(event: MouseEvent) {
  const link = (event.target as Element).closest<HTMLAnchorElement>('a[href^="#chat-mention-"]');
  if (!link) return;
  const key = link.getAttribute("href")!.slice("#chat-mention-".length);
  const binding = renderedMentions.value?.[key];
  if (!binding?.leafId) return;
  event.preventDefault();
  event.stopPropagation();
  try {
    const detail = await llmChatStore.ensureSessionDetailLoaded(binding.sessionId);
    if (!detail?.nodes[binding.leafId]) {
      customMessage.warning("引用的会话或分支已失效");
      return;
    }
    await llmChatStore.switchSession(binding.sessionId);
    llmChatStore.switchBranch(binding.leafId, binding.sessionId);
  } catch (error) {
    customMessage.error(error instanceof Error ? error.message : "打开引用的会话失败");
  }
}

const originalRendererContent = computed(() =>
  streamingSource.value ? "" : displayedContent.value || ""
);

const originalRendererEnterAnimation = computed(() =>
  resolveMessageEnterAnimationEnabled(
    settings.value.uiPreferences.enableEnterAnimation && firstDisplay,
    props.screenshotMode
  )
);

// 提取生成元数据用于渲染器计时
const generationMetaForRenderer = computed(() => {
  const metadata = props.message.metadata;
  const { modelId } = resolvedModelAndProfile.value;

  if (!metadata) return { modelId };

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
    modelId, // 传递确定的模型 ID
  };
});

// 解析需要传递给渲染器的正则规则
const activeRules = computed(() => {
  const bindingMode = settings.value.regexConfig.bindingMode ?? "message";
  const { agentId, userProfileId } = getAgentAndUserProfileIds(
    props.message.metadata,
    bindingMode
  );

  // 获取配置源
  const agent = agentId ? agentStore.getAgentById(agentId) : undefined;
  const userProfile = userProfileStore.getEffectiveProfile(userProfileId);
  const globalConfig = settings.value.regexConfig;

  // 1. 解析原始规则 (全局 -> Agent -> UserProfile)
  const rawRules = resolveRawRules(
    "render",
    globalConfig,
    agent?.regexConfig,
    userProfile?.regexConfig
  );

  // 2. 按角色过滤
  const roleFiltered = filterRulesByRole(rawRules, props.message.role);

  // 3. 按深度过滤
  return filterRulesByDepth(roleFiltered, props.messageDepth ?? 0);
});

// 经过宏处理的最终规则列表
const processedRules = ref<ChatRegexRule[]>([]);

// 监听 activeRules 变化，进行宏处理
watch(
  [
    activeRules,
    () => props.sessionIndex,
    () => props.sessionDetail,
    () => props.message.metadata,
    () => settings.value.regexConfig.bindingMode,
  ],
  async ([rules, sessionIndex, sessionDetail, metadata, bindingMode]) => {
    if (!rules || rules.length === 0) {
      processedRules.value = [];
      return;
    }

    // 根据绑定模式确定 agent 和 userProfile
    const mode = bindingMode ?? "message";
    const { agentId, userProfileId } = getAgentAndUserProfileIds(
      metadata,
      mode
    );

    const agent = agentId ? agentStore.getAgentById(agentId) : undefined;
    const userProfile = userProfileStore.getEffectiveProfile(userProfileId);

    const macroContext = createMacroContext({
      agent,
      userProfile: userProfile ?? undefined,
      index: sessionIndex ?? undefined,
      detail: sessionDetail ?? undefined,
    });

    processedRules.value = await processRulesWithMacros(rules, macroContext);
  },
  { immediate: true }
);

// 编辑区域引用
const editorRef = ref<any>(null);
const editFileAreaRef = ref<InstanceType<typeof MessageEditFileArea> | null>(
  null
);
const editSaveBlockedReason = computed(() => {
  if (
    editFileAreaRef.value?.isProcessing ||
    attachmentManager.isProcessing.value
  ) {
    return "附件正在处理，请完成后再保存";
  }
  if (
    attachmentManager.attachments.value.some(
      (asset) => asset.importStatus === "error"
    )
  ) {
    return "附件上传失败，请移除失败附件后重新添加或保存";
  }
  return "";
});

function prepareEditSave() {
  if (isSessionReadOnly.value || props.savingEdit) return false;
  const invalid = draftCalls.value.find((call) =>
    call.arguments !== call.original && !parseNativeArguments(call.arguments));
  if (invalid) {
    editingPartId.value = invalid.id;
    customMessage.warning("工具参数须为有效的 JSON 对象");
    return false;
  }
  if (editSaveBlockedReason.value) {
    customMessage.warning(editSaveBlockedReason.value);
    return false;
  }
  const latestText = editorRef.value?.getValue?.();
  if (!editingCall.value && typeof latestText === "string")
    editingContent.value = latestText;
  return true;
}

// 当进入编辑模式时，初始化编辑内容和附件
const initEditMode = () => {
  if (isSessionReadOnly.value) return;
  removedTextIds.value.clear();
  editMentions.value = props.message.metadata?.sessionMentions ?? {};
  editPreview.value = undefined;
  draftParts.value = props.message.content.map((part) => ({ ...part }));
  draftCalls.value = nativeHistoryRequests(props.message).map((call, index) => {
    const raw = resolveNativeHistoryCall(call, props.message, props.sessionDetail?.nodes).arguments;
    const parsed = parseNativeArguments(raw);
    const original = parsed ? JSON.stringify(parsed, null, 2) : raw;
    return { id: `native-${index}`, requestId: call.requestId, toolName: call.toolName, original, arguments: original };
  });
  if (!draftParts.value.length && !draftCalls.value.length) addEditingText();
  editingPartId.value =
    draftParts.value.find((part) => part.type === "text")?.id ??
    draftCalls.value[0]?.id ?? draftParts.value[0].id;

  // 自动聚焦并移动光标到末尾
  nextTick(() => {
    if (editorRef.value) {
      editorRef.value.focus();
      const len = editingContent.value.length;
      editorRef.value.setSelectionRange(len, len);
    }
  });

  // 清空附件管理器
  attachmentManager.clearAttachments();

  // 加载现有附件
  if (props.message.attachments && props.message.attachments.length > 0) {
    props.message.attachments.forEach((asset) => {
      attachmentManager.addAsset(asset);
    });
  }
};

// 保存编辑
const saveEdit = () => {
  if (!prepareEditSave()) return;
  emit(
    "save-edit",
    draftParts.value.map((part) => ({ ...part })),
    attachmentManager.attachments.value,
    removedTextIds.value.size ? cloneVirtualAttachments(visibleTextAttachments.value) : undefined,
    argumentEdits.value.length ? argumentEdits.value : undefined,
    activeSessionMentions(getMessageText({ content: draftParts.value }), editMentions.value)
  );
};

// 取消编辑
const cancelEdit = () => {
  if (props.savingEdit) return;
  draftParts.value = [];
  draftCalls.value = [];
  editingPartId.value = "";
  attachmentManager.clearAttachments();
  emit("cancel-edit");
};

// 保存到新分支
const saveToBranch = () => {
  if (!prepareEditSave()) return;
  emit(
    "save-to-branch",
    draftParts.value.map((part) => ({ ...part })),
    attachmentManager.attachments.value,
    removedTextIds.value.size ? cloneVirtualAttachments(visibleTextAttachments.value) : undefined,
    argumentEdits.value.length ? argumentEdits.value : undefined,
    activeSessionMentions(getMessageText({ content: draftParts.value }), editMentions.value)
  );
};

// 处理附件移除
const handleRemoveAttachment = (asset: Asset) => {
  attachmentManager.removeAttachment(asset);
};

// 编辑模式附件快捷操作
const handleEditTranscribeAll = async () => {
  for (const asset of attachmentManager.attachments.value) {
    const latestAsset = await assetManagerEngine.getAssetById(asset.id);
    const assetToCheck = latestAsset || asset;
    const status = transcriptionManager.getTranscriptionStatus(assetToCheck);
    if (status === "none" || status === "error") {
      transcriptionManager.addTask(assetToCheck);
    }
  }
};

const handleEditSmartTranscribeAll = async () => {
  for (const asset of attachmentManager.attachments.value) {
    const latestAsset = await assetManagerEngine.getAssetById(asset.id);
    const assetToCheck = latestAsset || asset;
    if (getWillUseTranscription(assetToCheck)) {
      const status = transcriptionManager.getTranscriptionStatus(assetToCheck);
      if (status === "none" || status === "error") {
        transcriptionManager.addTask(assetToCheck);
      }
    }
  }
};

const handleEditForceTranscribeAll = async () => {
  for (const asset of attachmentManager.attachments.value) {
    const latestAsset = await assetManagerEngine.getAssetById(asset.id);
    const assetToCheck = latestAsset || asset;
    transcriptionManager.addTask(assetToCheck);
  }
};

const handleEditStopAllTranscriptions = () => {
  attachmentManager.attachments.value.forEach((asset) => {
    const status = transcriptionManager.getTranscriptionStatus(asset);
    if (status === "pending" || status === "processing") {
      transcriptionManager.cancelTranscription(asset.id);
    }
  });
};

const handleEditClearAllAttachments = async () => {
  try {
    await ElMessageBox.confirm("确定要清空所有附件吗？", "提示", {
      confirmButtonText: "确定",
      cancelButtonText: "取消",
      type: "warning",
      lockScroll: false,
    });
    attachmentManager.clearAttachments();
    for (const item of visibleTextAttachments.value ?? []) removedTextIds.value.add(item.id);
  } catch {
    // 用户取消
  }
};

// 点击编辑区域空白处兜底聚焦，防止点中 padding 或编辑器容器留白时丢失焦点
const handleEditAreaMouseDown = (e: MouseEvent) => {
  const target = e.target as HTMLElement | null;
  if (!target) return;

  // 如果点中的是按钮、下拉菜单、附件卡片等具有独立交互的元素，不抢占焦点
  if (
    target.closest("button") ||
    target.closest(".el-button") ||
    target.closest(".el-dropdown") ||
    target.closest(".attachment-card") ||
    target.closest(".edit-attachments-actions") ||
    target.closest(".edit-actions")
  ) {
    return;
  }

  // 如果已经点在 CM 可编辑内容区或 textarea 内，交给原生光标定位
  if (target.closest(".cm-content") || target.tagName === "TEXTAREA") {
    return;
  }

  // 阻止默认 blur 行为，并委托聚焦给编辑器
  e.preventDefault();
  editorRef.value?.focus();
};

// 编辑模式下插入占位符到编辑器
const handleInsertPlaceholderInEditor = (asset: Asset) => {
  const placeholder = generateAssetPlaceholder(asset.id);
  const cursorPos =
    editorRef.value?.getSelectionRange()?.start ?? editingContent.value.length;
  const before = editingContent.value.substring(0, cursorPos);
  const after = editingContent.value.substring(cursorPos);
  const prefix =
    before && !before.endsWith("\n") && !before.endsWith(" ") ? "\n" : "";
  const suffix = after && !after.startsWith("\n") ? "\n" : "";
  const insertText = prefix + placeholder + suffix;
  if (editorRef.value?.insertText) {
    editorRef.value.insertText(insertText, cursorPos, cursorPos);
  } else {
    editingContent.value = before + insertText + after;
  }
  // 插入后将焦点还给编辑器，防止焦点跑到主输入框
  nextTick(() => {
    editorRef.value?.focus();
  });
};

// 处理文档预览
const handlePreviewDocument = (asset: Asset) => {
  previewingAsset.value = asset;
  documentPreviewVisible.value = true;
};

// 关闭文档预览
const closeDocumentPreview = () => {
  documentPreviewVisible.value = false;
  previewingAsset.value = null;
};

async function handleEditFilePaths(paths: string[]) {
  if (!props.isEditing || props.savingEdit) return;
  await attachmentManager.addAttachments(paths);
}

function handleEditFileAssets(assets: Asset[]) {
  if (!props.isEditing || props.savingEdit) return;
  logger.info("编辑模式粘贴文件", { count: assets.length });
  let successCount = 0;
  for (const asset of assets) {
    if (attachmentManager.addAsset(asset)) {
      successCount++;
    }
  }
  if (successCount > 0) {
    const message =
      successCount === 1
        ? `已粘贴文件: ${assets[0].name}`
        : `已粘贴 ${successCount} 个文件`;
    customMessage.success(message);
  }
}
// 复制错误信息
const copyError = async () => {
  if (!props.message.metadata?.error) return;

  try {
    await getBrowserClipboard().writeText(
      [props.message.metadata.error, props.message.metadata.errorDetail]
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

const copyEmptyDiagnostic = async () => {
  if (!props.message.metadata?.emptyResponseDiagnostic) return;

  try {
    await getBrowserClipboard().writeText(
      props.message.metadata.emptyResponseDiagnostic
    );
    emptyDiagnosticCopied.value = true;
    customMessage.success("诊断信息已复制");

    setTimeout(() => {
      emptyDiagnosticCopied.value = false;
    }, 2000);
  } catch (err) {
    customMessage.error("复制失败");
  }
};

// 监听消息内容或相关上下文变化，异步处理宏
watch(
  [
    () => getMessageText(props.message),
    () => currentAgent.value, // 监听解析后的 Agent 对象变化
    () => props.sessionIndex,
    () => props.sessionDetail,
    () => userProfileStore.globalProfileId, // 监听全局档案变化
  ],
  async ([content, agent, sessionIndex, sessionDetail]) => {
    // 仅对预设消息进行宏处理（非编辑模式下）
    // 普通会话消息在发送时已经处理过宏，不需要二次处理
    const isPresetMessage = props.message.metadata?.isPresetDisplay === true;

    if (!props.isEditing && content && isPresetMessage) {
      // 获取当前生效的用户档案
      const { userProfileId } = getAgentAndUserProfileIds(
        props.message.metadata,
        "message"
      );
      const userProfile = userProfileStore.getEffectiveProfile(userProfileId);

      // 构建宏上下文
      const context = buildMacroContext({
        agent,
        userProfile: userProfile ?? undefined,
        index: sessionIndex ?? undefined,
        detail: sessionDetail ?? undefined,
      });
      const macroProcessed = await processMacros(
        macroProcessor,
        content,
        context
      );
      // 不再提前处理资产链接，交给 RichTextRenderer 内部的节点处理，避免 Markdown 二次编码问题
      displayedContent.value = macroProcessed;
    } else {
      // 直接显示内容
      displayedContent.value = content || "";
    }
  },
  { immediate: true }
);

// 监听编辑模式变化
watch(
  () => props.isEditing,
  (newVal) => {
    if (newVal) {
      initEditMode();
    } else {
      sortingFiles.value = false;
      // 退出编辑模式时清空附件管理器
      attachmentManager.clearAttachments();
    }
  },
  { immediate: props.isEditing }
);

// 翻译显示逻辑
const displayMode = computed<TranslationDisplayMode>(() => {
  if (props.isTranslating) return "both";
  return props.message.metadata?.translation?.displayMode || "both";
});

const showOriginal = computed(() => {
  if (props.isEditing) return false; // 编辑模式由专门的区域接管

  // 如果没有翻译数据，或者翻译被隐藏了，应该显示原文（兜底，防止消息完全消失）
  const translationHidden =
    props.message.metadata?.translation?.visible === false;
  if (
    (!props.message.metadata?.translation && !props.isTranslating) ||
    (translationHidden && !props.isTranslating)
  ) {
    return true;
  }

  return displayMode.value === "original" || displayMode.value === "both";
});

const showTranslation = computed(() => {
  if (props.isEditing) return false;

  // 检查 visible 属性 (默认为 true，兼容旧数据)
  // 正在翻译时强制显示
  const isVisible =
    props.isTranslating ||
    props.message.metadata?.translation?.visible !== false;

  // 只要有元数据，或者正在翻译，或者有临时的翻译内容（应对流式结束但元数据未更新的间隙），都应该显示
  const hasContent = !!(
    props.message.metadata?.translation ||
    props.isTranslating ||
    props.translationContent
  );

  return (
    isVisible &&
    hasContent &&
    (displayMode.value === "translation" || displayMode.value === "both")
  );
});

// 当前消息的同步占位符钩子；跨消息图片由 resources 按需解析。
const inlineAssets = computed(() => [
  ...(props.message.attachments ?? []),
  ...(props.message.metadata?.previewAssets ?? []),
]);
const assetBasePath = ref("");
const renderedImages = ref(new Map<Element, string>());
const shownAttachmentCards = computed(() => {
  const inlineImageIds = new Set(renderedImages.value.values());
  return props.message.attachments?.filter((asset) => !inlineImageIds.has(asset.id)) ?? [];
});
const isRelativeAssetPath = (path: string) =>
  !!path && !path.startsWith("http") && !path.includes(":");
watch(
  () => inlineAssets.value.some((asset) => isRelativeAssetPath(asset.path)),
  async (needsBasePath) => {
    if (!needsBasePath || assetBasePath.value) return;
    try {
      assetBasePath.value = await assetManagerEngine.getAssetBasePath();
    } catch (error) {
      logger.warn("读取消息附件目录失败", error);
    }
  },
  { immediate: true }
);

const renderFilePlaceholder = (assetId: string) => {
  const asset = inlineAssets.value.find((item) => item.id === assetId);
  if (!asset) return null;

  if (asset.type === "image") {
    const path = asset.originalPath || asset.path;
    const url = (path: string) =>
      isRelativeAssetPath(path)
        ? assetBasePath.value && assetManagerEngine.convertToAssetProtocol(path, assetBasePath.value)
        : /^(?:https?:|blob:|data:)/i.test(path) ? path : convertFileSrc(path);
    const source = url(asset.thumbnailPath || path);
    if (!source) return null;
    return h(
      "button",
      {
        key: assetId,
        type: "button",
        class: "message-inline-image",
        title: asset.name,
        onClick: () => imageViewer.show(url(path)),
      },
      h("img", {
        src: source,
        alt: asset.name,
        onLoad: (event: Event) => {
          if (event.currentTarget instanceof Element)
            renderedImages.value.set(event.currentTarget, assetId);
        },
        onError: (event: Event) => {
          if (event.currentTarget instanceof Element)
            renderedImages.value.delete(event.currentTarget);
        },
        onVnodeUnmounted: (node) => {
          if (node.el instanceof Element) renderedImages.value.delete(node.el);
        },
      })
    );
  }

  return h(AttachmentCard, {
    asset,
    allAssets: inlineAssets.value,
    removable: false,
    size: "large",
    willUseTranscription: getWillUseTranscription(asset),
    onPreviewDocument: handlePreviewDocument,
  });
};

// 资产转换钩子
provide(
  "messageAssetBindings",
  computed(() => props.message.metadata?.assetBindings)
);
const resolveAsset = (content: string) => {
  // 1. 处理 agent-asset:// 和 file://
  let processed = processMessageAssetsSync(
    content,
    assetViewer.value,
    props.message.metadata?.assetBindings,
    assetLibraries.value
  );

  // 2. 处理 【file::assetId】 占位符（同时消耗前面可能残留的 file:// 前缀）
  if (processed.includes("【file::")) {
    processed = processed.replace(
      /(?:file:\/\/)?【file::([^】]+)】/g,
      (match, assetId) => {
        // 在当前消息的附件中查找
        const asset = inlineAssets.value.find((a) => a.id === assetId);
        if (!asset) return match;
        if (isRelativeAssetPath(asset.path)) {
          return assetBasePath.value
            ? assetManagerEngine.convertToAssetProtocol(
                asset.path,
                assetBasePath.value
              )
            : match;
        }
        const path = asset.originalPath || asset.path;
        return path ? convertFileSrc(path) : match;
      }
    );
  }

  // 3. 修复 VCP 表情包 URL（注入 pw= 鉴权参数）
  processed = fixVcpEmoticonUrl(processed);

  return processed;
};

// 响应式布局
const containerRef = ref<HTMLElement | null>(null);
const containerWidth = ref(0);

useResizeObserver(containerRef, (entries) => {
  const entry = entries[0];
  containerWidth.value = entry.contentRect.width;
});
// ----- 消息绑定的渲染配置：优先使用来源智能体的配置，缺失时回退到 props（当前激活智能体） -----

// 消息绑定的 llmThinkRules
const messageBoundLlmThinkRules = computed(() => {
  // 来源智能体存在且有配置 → 使用来源智能体的
  if (
    currentAgent.value?.llmThinkRules &&
    currentAgent.value.llmThinkRules.length > 0
  ) {
    return currentAgent.value.llmThinkRules;
  }
  // 回退到 props 传入的（当前激活智能体的配置）
  return props.llmThinkRules;
});

// 消息绑定的样式配置
const messageBoundStyleOptions = computed(() => {
  // 用户档案的跟随或自定义已由消息列表选定。
  if (props.message.role === "user") return props.richTextStyleOptions;
  const agentStyle = currentAgent.value?.richTextStyleOptions;
  // 来源智能体存在且有自定义样式 → 合并全局 + 来源智能体
  if (agentStyle) {
    const globalStyle = settings.value.uiPreferences.markdownStyle;
    return mergeStyleOptions(globalStyle, agentStyle);
  }
  // 回退到 props 传入的（已经是 global + 当前激活智能体的合并结果）
  return props.richTextStyleOptions;
});

// ----- 视口感知冻结：防止不可见消息因渲染配置变化触发重渲染导致 OOM -----
const readingArea = inject(rendererReadingAreaKey, undefined);
const isInViewport = readingArea?.register(containerRef) ?? ref(true);
provide(rendererRowGeometryKey, !!readingArea?.reservesRowGeometry);
if (!readingArea) {
  useIntersectionObserver(
    containerRef,
    ([{ isIntersecting }]) => {
      isInViewport.value = isIntersecting;
    },
    { rootMargin: "400px" }
  );
}
provide(
  rendererReadingScopeKey,
  computed(
    () =>
      props.screenshotMode ||
      isInViewport.value ||
      imageViewer.state.value.visible
  )
);

// 冻结的渲染配置：基于消息绑定的配置，只有消息在视口中（或附近）时才同步
// 关键：必须使用 isEqual 深比较，防止切换智能体/保存配置时引用变化（但内容相同）
// 触发所有可见消息的 RichTextRenderer 同时全量重渲染导致 OOM (STATUS_BREAKPOINT)
const frozenLlmThinkRules = shallowRef(messageBoundLlmThinkRules.value);
const frozenStyleOptions = shallowRef(messageBoundStyleOptions.value);

// The whole-message source includes embed markers. Feed only the growing
// fragment into the renderer's smoother; earlier text and cards stay mounted.
const tailStream = shallowRef<{
  id: string;
  nodeId: string;
  source: ReplayableMessageStreamSource;
}>();
// Keep a completed renderer's identity when its static snapshot takes over.
const regionKeys = new Map<string, number>();
watch(
  () => {
    if (!isGenerating.value || !embeds.value.length) return;
    const regions = displayRegions.value;
    const tail = regions[regions.length - 1];
    if (
      tail?.type === "text" &&
      tail.partIds.some((id) => isStreamingPartActive(props.message.id, id))
    )
      return { id: tail.id, text: tail.text, nodeId: props.message.id };
  },
  (tail) => {
    const previous = tailStream.value;
    if (
      tail &&
      previous?.nodeId === tail.nodeId &&
      previous.id === tail.id &&
      previous.source.syncContent(tail.text)
    )
      return;
    previous?.source.complete();
    if (tail) regionKeys.set(tail.id, (regionKeys.get(tail.id) ?? 0) + 1);
    tailStream.value = tail && {
      id: tail.id,
      nodeId: tail.nodeId,
      source: new ReplayableMessageStreamSource(tail.text),
    };
  },
  { immediate: true }
);

watch(
  [messageBoundLlmThinkRules, messageBoundStyleOptions, isInViewport],
  ([rules, options, visible]) => {
    if (visible) {
      if (!isEqual(rules, frozenLlmThinkRules.value)) {
        frozenLlmThinkRules.value = rules;
      }
      if (!isEqual(options, frozenStyleOptions.value)) {
        frozenStyleOptions.value = options;
      }
    }
  },
  { immediate: true }
);

const isWideLayout = computed(() => {
  // 当宽度大于 800px 且处于双语模式，并且确实有翻译内容需要显示时，启用并排布局
  return (
    containerWidth.value > 800 &&
    displayMode.value === "both" &&
    showTranslation.value
  );
});

/**
 * 计算当前消息的 HTML 预览是否应该被冻结
 * 基于消息深度判断：深度 >= 设定值的消息将被冻结
 */
const shouldFreezeHtml = computed(() => {
  // 如果未启用冻结功能，则不冻结
  if (!settings.value.uiPreferences.enableHtmlFreezer) return false;

  // 基于消息深度判断是否冻结
  // messageDepth 从 0 开始，0 表示最新消息
  // 例如：keepAliveCount = 5 时，深度 0-4 的消息保持活跃，深度 >= 5 的消息被冻结
  return (
    props.messageDepth >= settings.value.uiPreferences.htmlFreezerKeepAliveCount
  );
});

const containerClasses = computed(() => ({
  "is-wide-layout": isWideLayout.value,
  "is-translating":
    props.isTranslating || !!props.message.metadata?.translation,
  "is-generating": isGenerating.value,
  "is-status-only":
    !props.isEditing &&
    !displayedContent.value.trim() &&
    !hasAttachments.value &&
    !showTranslation.value &&
    !showStreamingIndicator.value &&
    !getMessageReasoning(props.message) &&
    !!(
      props.message.metadata?.error ||
      props.message.metadata?.emptyResponseDiagnostic
    ),
  "smooth-enabled": settings.value.uiPreferences.smoothAutoScroll,
}));

// 元数据响应式提取，确保异步更新能被触发
const messageMetadata = computed(() => props.message.metadata);
const historyDisclosure = useToolDisclosure(
  () => props.message,
  () => true
);
const captureStrategy = inject<Readonly<Ref<CollapseStrategy>> | null>(
  "screenshotCollapseStrategy",
  null
);
const nativeRequestPreviews = computed(() => {
  const receipts = receiptCalls(props.pairedToolResult);
  return nativeHistoryRequests(props.message).flatMap((request) => {
    const receipt = receipts.find(
      (call) => call.requestId === request.requestId
    );
    if (receipt && matchesNativeReceipt(request, receipt)) return [];
    const key =
      request.previewIndex == null
        ? `request:${request.requestId}`
        : `call:${request.previewIndex}`;
    const policy = resolveToolDisplay(rendererSettingsProps.value.toolDisplay, {
      kind: "tool",
      toolId: request.toolId,
      methodName: request.methodName,
      failed: request.status === "error" || request.status === "denied",
    });
    const capture = props.screenshotMode && captureStrategy?.value;
    const open =
      capture === "override-expand" ||
      (capture !== "override-collapse" &&
        (historyDisclosure.choice(key) ??
          historyDisclosure.choice("batch") ??
          (!nativeRecordKind(request.toolId, request.methodName) &&
            !policy.collapsed)));
    return [
      {
        ...request,
        key,
        open,
        errorSummary: policy.showError && previewToolError(request.error),
        edited: receipt
          ? !matchesNativeReceipt(request, receipt)
          : request.argumentsEdited,
        raw: resolveNativeHistoryCall(
          request,
          props.message,
          props.sessionDetail?.nodes
        ).arguments,
      },
    ];
  });
});

const errorMessage = computed(() =>
  props.hideDiagnostics || recovery.value
    ? undefined
    : messageMetadata.value?.error
);
const emptyResponseDiagnostic = computed(() =>
  props.hideDiagnostics || recovery.value
    ? undefined
    : messageMetadata.value?.emptyResponseDiagnostic
);
// 空回合仍保留在消息组中，供用户选中、编辑和重新生成。
const emptyContentPlaceholder = computed(() => {
  if (
    props.message.role !== "assistant" ||
    showStreamingIndicator.value ||
    hasAttachments.value ||
    props.message.virtualAttachments?.length ||
    props.message.localMedia?.length ||
    recovery.value ||
    errorMessage.value ||
    emptyResponseDiagnostic.value ||
    displayRegions.value.some((part) =>
      part.type === "hosted"
        ? part.batch.calls.length > 0
        : part.type === "embed" || !!part.text.trim()
    )
  )
    return "";

  return props.message.metadata?.vcpResponse?.toolRequest
    ? "（已发起工具调用，VCP 未返回调用参数）"
    : nativeHistoryRequests(props.message).length
      ? "工具请求"
      : props.message.metadata?.toolCallsRequested?.length
      ? "（调用了工具）"
      : "（回复内容为空）";
});

useMessageHeightSource(
  () => props.message.id,
  () => ({
    text:
      !isGenerating.value &&
      !props.isEditing &&
      !props.isTranslating &&
      showOriginal.value &&
      !showTranslation.value &&
      !hasAttachments.value &&
      !embeds.value.length &&
      !emptyContentPlaceholder.value &&
      processedRules.value.length === 0
        ? originalRendererContent.value
        : undefined,
    appearance: JSON.stringify([
      frozenStyleOptions.value,
      frozenLlmThinkRules.value,
      processedRules.value,
    ]),
  })
);

const showMeta = computed(() => {
  if (props.hideStatistics)
    return !!(errorMessage.value || emptyResponseDiagnostic.value);
  const performance =
    props.message.role === "assistant" &&
    (props.screenshotMode ||
      settings.value.uiPreferences.showPerformanceMetrics) &&
    (messageMetadata.value?.tokensPerSecond !== undefined ||
      (messageMetadata.value?.requestStartTime !== undefined &&
        (messageMetadata.value?.firstTokenTime !== undefined ||
          messageMetadata.value?.requestEndTime !== undefined)));
  if (performance) return true;
  const metadata = messageMetadata.value;
  const showToken = settings.value.uiPreferences.showTokenCount;
  const showChar = settings.value.uiPreferences.showCharCount;

  // 字数统计不依赖 metadata，只要消息有内容就能显示
  if (showChar && getMessageText(props.message).length > 0) return true;

  if (!metadata) return false;
  return (
    (showToken && (!!metadata.usage || metadata.contentTokens !== undefined)) ||
    !!errorMessage.value ||
    !!emptyResponseDiagnostic.value
  );
});

const attachmentCharCount = useAttachmentCharacterCount(
  () => ({
    attachments: props.message.attachments,
    ...resolvedModelAndProfile.value,
    messageDepth: props.messageDepth,
  }),
  backendChatAttachmentTextClient,
  (error) => logger.warn("计算字数时读取附件失败", error)
);
const charCount = computed(
  () =>
    textCharacterCount(getMessageText(props.message)) +
    (props.message.virtualAttachments ?? []).reduce(
      (sum, item) => sum + textCharacterCount(item.text),
      0
    ) +
    attachmentCharCount.value
);
reportMessageCharacterCount(() => props.message, charCount);
</script>

<template>
  <div
    ref="containerRef"
    class="message-content chat-message-content"
    :class="containerClasses"
  >
    <!-- 附件展示区域 - 非编辑模式 (始终显示在顶部) -->
    <div
      v-if="
        (!isEditing && shownAttachmentCards.length) || visibleTextAttachments?.length
      "
      class="attachments-section chat-message-attachments"
    >
      <div class="attachments-list">
        <AttachmentCard
          v-for="attachment in isEditing ? [] : shownAttachmentCards"
          :key="attachment.id"
          :asset="attachment"
          :all-assets="message.attachments"
          :removable="false"
          size="large"
          :will-use-transcription="getWillUseTranscription(attachment)"
          @preview-document="handlePreviewDocument"
        />
        <VirtualTextAttachments
          v-if="visibleTextAttachments?.length"
          :attachments="visibleTextAttachments"
          :removable="
            isEditing && !savingEdit && !isSessionReadOnly && !screenshotMode
          "
          @remove="removedTextIds.add($event.id)"
          inline
          :editable="!isSessionReadOnly && !isEditing && !screenshotMode"
          :busy="
            !!sessionDetail &&
            llmChatStore.isSessionGenerating(sessionDetail.id)
          "
          :allow-branch="!!message.parentId"
          :has-replies="!!message.childrenIds.length"
          :commit="saveTextAttachment"
        />
      </div>
    </div>

    <!-- 编辑模式 (截图模式强制关闭) -->
    <MessageEditFileArea
      v-if="isEditing && !props.screenshotMode"
      ref="editFileAreaRef"
      class="edit-mode"
      :aria-busy="!!savingEdit"
      :handle-paths="handleEditFilePaths"
      :handle-assets="handleEditFileAssets"
      @mousedown="handleEditAreaMouseDown"
    >
      <div
        v-if="draftCalls.length || draftParts.length !== 1 || draftParts[0]?.type === 'reasoning'"
        class="message-part-edit-bar"
        :inert="!!savingEdit"
      >
        <el-select
          v-if="draftParts.length || draftCalls.length"
          v-model="editingPartId"
          size="small"
          aria-label="选择内容块"
        >
          <el-option
            v-for="(part, index) in draftParts"
            :key="part.id"
            :value="part.id"
            :label="`${index + 1} · ${part.type === 'reasoning' ? '思考' : '正文'}`"
          />
          <el-option
            v-for="(call, index) in draftCalls"
            :key="call.id"
            :value="call.id"
            :label="`${index + 1} · ${call.toolName}`"
          />
        </el-select>
        <el-button
          v-if="!editingCall && draftParts.length"
          size="small"
          text
          @click="removeEditingPart"
          >移除内容块</el-button
        >
        <el-button v-else size="small" text @click="addEditingText"
          >添加正文</el-button
        >
      </div>

      <!-- 编辑模式的附件展示 -->
      <div
        v-if="attachmentManager.hasAttachments.value"
        class="attachments-section edit-attachments"
        :class="{ 'is-sorting': sortingFiles }"
        :inert="!!savingEdit"
      >
        <EditableAttachmentList
          :sorting="sortingFiles"
          @sort="sortingFiles = true"
          class="attachments-list"
          :attachments="attachmentManager.attachments.value"
          size="medium"
          :get-will-use-transcription="getWillUseTranscription"
          :insert-placeholder-handler="handleInsertPlaceholderInEditor"
          @reorder="attachmentManager.syncAttachments"
          @remove="handleRemoveAttachment"
          @preview-document="handlePreviewDocument"
        />
        <!-- 附件快捷操作栏 -->
        <div class="edit-attachments-actions">
          <el-button
            v-if="sortingFiles"
            size="small"
            type="primary"
            text
            @click="sortingFiles = false"
            >退出排序</el-button
          >
          <el-dropdown
            :persistent="false"
            v-else
            trigger="click"
            placement="top-end"
          >
            <div class="edit-attachments-badge" title="批量附件操作">
              <span class="edit-attachment-count"
                >{{ attachmentManager.count.value }} 个附件</span
              >
            </div>
            <template #dropdown>
              <el-dropdown-menu>
                <el-dropdown-item @click="handleEditTranscribeAll">
                  <template #icon><FileAudio :size="14" /></template>
                  一键转写未转写
                </el-dropdown-item>
                <el-dropdown-item @click="handleEditSmartTranscribeAll">
                  <template #icon><Wand2 :size="14" /></template>
                  智能转写未转写
                </el-dropdown-item>
                <el-dropdown-item @click="handleEditForceTranscribeAll">
                  <template #icon><FileAudio :size="14" /></template>
                  强制重新转写所有
                </el-dropdown-item>
                <el-dropdown-item @click="handleEditStopAllTranscriptions">
                  <template #icon><Square :size="14" /></template>
                  停止所有任务
                </el-dropdown-item>
                <el-dropdown-item
                  divided
                  @click="handleEditClearAllAttachments"
                  class="danger-item"
                >
                  <template #icon><Trash2 :size="14" /></template>
                  清空所有附件
                </el-dropdown-item>
              </el-dropdown-menu>
            </template>
          </el-dropdown>
          <el-button
            v-if="!sortingFiles"
            type="danger"
            link
            class="edit-clear-btn"
            title="清空所有附件"
            @click="handleEditClearAllAttachments"
          >
            <template #icon>
              <Trash2 :size="12" />
            </template>
          </el-button>
        </div>
      </div>

      <!-- 文本编辑区域 -->
      <NativeToolArgumentEditor
        v-if="editingCall"
        :key="editingCall.id"
        :model-value="editingCall.arguments"
        :readonly="!!savingEdit"
        @update:model-value="(value) => { if (!savingEdit && editingCall) editingCall.arguments = value; }"
        @save="saveEdit"
        @cancel="cancelEdit"
      />
      <ChatCodeMirrorEditor
        v-else-if="!settings.uiPreferences.useNativeTextarea"
        ref="editorRef"
        :value="editingContent"
        :session-mentions="partMentions"
        :session-mention-scope="editingPartId"
        :session-mention-availability="llmChatStore.contextStats?.sessionMentionUnavailable"
        @update-draft="updateEditDraft"
        @preview-mention="previewEditMention"
        :disabled="!!savingEdit"
        placeholder="编辑消息内容、拖入或粘贴文件..."
        height="auto"
        max-height="600px"
        send-key="ctrl+enter"
        @update:value="editingContent = $event"
        @submit="saveEdit"
        @keydown="
          (e: KeyboardEvent) => {
            if (e.key === 'Escape') cancelEdit();
          }
        "
      />
      <ChatTextareaEditor
        v-else
        ref="editorRef"
        :value="editingContent"
        :session-mentions="partMentions"
        :session-mention-scope="editingPartId"
        :session-mention-availability="llmChatStore.contextStats?.sessionMentionUnavailable"
        @update-draft="updateEditDraft"
        @preview-mention="previewEditMention"
        :disabled="!!savingEdit"
        placeholder="编辑消息内容、拖入或粘贴文件..."
        height="auto"
        max-height="600px"
        send-key="ctrl+enter"
        @update:value="editingContent = $event"
        @submit="saveEdit"
        @keydown="
          (e: KeyboardEvent) => {
            if (e.key === 'Escape') cancelEdit();
          }
        "
      />

      <div v-if="settings.uiPreferences.useNativeTextarea && partMentions && Object.keys(partMentions).length">
        <button
          v-for="(mention, key) in partMentions"
          :key="key"
          type="button"
          class="chat-session-mention-chip"
          :disabled="!!savingEdit"
          @click="previewEditMention({key:String(key), anchor:$event.currentTarget as HTMLElement, interactive:true})"
        >@{{ mention.label }}</button>
      </div>
      <SessionMentionPreview
        v-if="editPreview && partMentions?.[editPreview.key]"
        :target="editPreview"
        :mention="partMentions[editPreview.key]"
        :disabled="!!savingEdit"
        @close="editPreview = undefined"
        @pin="changeEditMention(false, $event)"
        @remove="changeEditMention(true)"
      />

      <!-- 操作按钮 -->
      <div class="edit-actions">
        <div class="edit-info">
          <span
            v-if="attachmentManager.count.value > 0"
            class="attachment-count"
          >
            {{ attachmentManager.count.value }} 个附件
          </span>
          <span
            class="drag-tip"
            :role="editSaveBlockedReason ? 'status' : undefined"
          >
            {{ editSaveBlockedReason || "拖拽文件到此区域添加附件" }}
          </span>
        </div>
        <div class="edit-buttons">
          <el-button
            @click="saveEdit"
            type="primary"
            size="small"
            :disabled="!!savingEdit || !!editSaveBlockedReason"
            :loading="savingEdit === 'edit'"
            >保存 (Ctrl+Enter)</el-button
          >
          <el-button
            @click="saveToBranch"
            size="small"
            :icon="GitBranch"
            :disabled="!!savingEdit || !!editSaveBlockedReason"
            :loading="savingEdit === 'branch'"
            >保存到分支</el-button
          >
          <el-button @click="cancelEdit" size="small" :disabled="!!savingEdit"
            >取消 (Esc)</el-button
          >
        </div>
      </div>
    </MessageEditFileArea>

    <!-- 内容显示区域 (Grid Layout) -->
    <div v-else class="content-display-grid chat-message-text">
      <!-- 原文区域 -->
      <div v-if="showOriginal" class="original-column chat-message-original" @click.capture="openSessionMention">
        <div
          class="translation-header"
          v-if="displayMode === 'both' && showTranslation"
        >
          <MessageSquareText :size="14" class="translation-icon" />
          <span class="translation-title">原文</span>
        </div>
        <template v-for="part in displayRegions" :key="part.id">
          <div
            v-if="part.type === 'hosted'"
            class="hosted-call-list chat-message-tool"
            data-kind="hosted"
            :data-state="
              part.batch.receiptChars
                ? 'received'
                : isGenerating
                  ? 'pending'
                  : 'missing'
            "
          >
            <div class="hosted-call-label chat-message-tool-header">
              <span
                >工具调用<template v-if="message.metadata?.vcpResponse?.round">
                  · 第 {{ message.metadata.vcpResponse.round }} 轮</template
                ></span
              >
              <span v-if="!part.batch.receiptChars" class="hosted-call-status">
                {{ isGenerating ? "等待回执" : "未收到回执" }}
              </span>
            </div>
            <VcpToolNode
              v-for="call in part.batch.calls"
              :key="call.index"
              :node-id="`${message.id}:${part.id}:${call.index}`"
              v-bind="hostedToolProps(call)"
              :closed="!!part.batch.receiptChars || !isGenerating"
              :tool-display="rendererSettingsProps.toolDisplay"
              :collapsed-by-default="rendererSettingsProps.defaultToolCallCollapsed"
            />
          </div>
          <LlmThinkNode
            v-else-if="
              part.type === 'reasoning' &&
              (part.text.trim() || isStreamingPartActive(message.id, part.id))
            "
            class="chat-message-thinking"
            data-kind="reasoning"
            :data-state="
              isReasoning && isStreamingPartActive(message.id, part.id)
                ? 'thinking'
                : 'complete'
            "
            rule-id="reasoning-metadata"
            display-name="深度思考"
            :is-thinking="
              isReasoning && isStreamingPartActive(message.id, part.id)
            "
            :collapsed-by-default="true"
            :raw-content="part.text"
            :generation-meta="generationMetaForRenderer"
          >
            <template #default="{ content, expanded }">
              <RichTextRenderer
                suspend-on-deactivate
                v-bind="rendererSettingsProps"
                :disclosure-scope="part.id"
                :content="content"
                :is-streaming="
                  isReasoning &&
                  isStreamingPartActive(message.id, part.id) &&
                  expanded
                "
                :style-options="frozenStyleOptions"
                :resources="resources"
                :resolve-asset="resolveAsset"
                :render-file-placeholder="renderFilePlaceholder"
              />
            </template>
          </LlmThinkNode>

          <template v-else-if="part.type === 'embed'">
            <ChatPreviewArtifact
              v-if="artifacts.has(part.path)"
              :artifact="artifacts.get(part.path)!"
              :renderer="rendererSettingsProps"
              :style-options="frozenStyleOptions"
              :llm-think-rules="frozenLlmThinkRules"
              :resources="resources"
              :resolve-asset="resolveAsset"
              :render-file-placeholder="renderFilePlaceholder"
              :should-freeze="shouldFreezeHtml"
            />
            <div v-else class="embed-status" role="status">
              {{ showStreamingIndicator ? "正在等待作品" : "作品未能嵌入" }}：{{
                part.path
              }}
            </div>
          </template>
          <RichTextRenderer
            suspend-on-deactivate
            v-else-if="
              part.type === 'text' &&
              (embeds.length ? part.text.trim() : part.text || isGenerating)
            "
            :key="`${originalRendererKey}:${part.id}:${regionKeys.get(part.id) ?? 0}`"
            v-bind="rendererSettingsProps"
            :disclosure-scope="part.id"
            :content="renderMentions(singleText ? originalRendererContent : part.text)"
            :stream-source="
              streamingSource ??
              (tailStream?.id === part.id ? tailStream.source : undefined)
            "
            :regex-rules="singleText ? processedRules : undefined"
            :llm-think-rules="frozenLlmThinkRules"
            :style-options="frozenStyleOptions"
            :generation-meta="generationMetaForRenderer"
            :is-streaming="
              isGenerating &&
              (singleText ||
                part.partIds.some((id) =>
                  isStreamingPartActive(message.id, id)
                ))
            "
            :resources="resources"
            :resolve-asset="resolveAsset"
            :render-file-placeholder="renderFilePlaceholder"
            :should-freeze="shouldFreezeHtml"
            :enable-enter-animation="originalRendererEnterAnimation"
          />
        </template>
        <NativeToolProgress
          v-if="nativePreview"
          :preview="nativePreview"
          :message="message"
          :tool-display="rendererSettingsProps.toolDisplay"
        />
        <div
          v-if="nativeRequestPreviews.length"
          class="native-history-requests chat-message-tool-content"
        >
          <section
            v-for="request in nativeRequestPreviews"
            :key="request.requestId"
            class="chat-message-tool"
            data-kind="native-request"
            :data-state="request.open ? 'expanded' : 'collapsed'"
          >
            <small v-if="request.edited">参数已编辑</small>
            <details :open="request.open">
              <summary
                class="chat-message-tool-header chat-message-tool-toggle"
                data-action="toggle-arguments"
                @click.prevent="
                  !screenshotMode &&
                  historyDisclosure.choose(request.key, !request.open)
                "
              >
                {{ request.toolName }}
              </summary>
              <pre
                class="chat-message-tool-args"
                @vue:mounted="historyDisclosure.restore(request.key, $event.el)"
                @scroll.passive="historyDisclosure.remember(request.key, $event.target as HTMLElement)"
              >{{ request.raw }}</pre>
            </details>
            <small v-if="!request.open && request.errorSummary">{{ request.errorSummary }}</small>
          </section>
        </div>
        <div v-else-if="emptyContentPlaceholder" class="empty-content-placeholder">
          {{ emptyContentPlaceholder }}
        </div>
        <StreamingIndicator
          v-if="
            showStreamingIndicator &&
            !hideStreamingIndicator &&
            !props.screenshotMode &&
            !nativePreview
          "
        />

        <!-- 流式预览图（gpt-image-2 partial_images 特性） -->
        <div
          v-if="
            isGenerating &&
            message.metadata?.partialImagePreviews?.length &&
            !props.screenshotMode
          "
          class="partial-image-previews"
        >
          <div class="partial-image-grid">
            <div
              v-for="(url, idx) in message.metadata.partialImagePreviews"
              :key="idx"
              class="partial-image-item"
            >
              <img
                :src="url"
                :alt="`预览图 ${idx + 1}`"
                class="partial-image"
                @click="imageViewer.show(url)"
              />
              <div class="partial-image-badge">
                <Loader2 class="animate-spin" :size="10" />
                <span>渐进预览</span>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- 译文区域 -->
      <div
        v-if="showTranslation"
        class="translation-column chat-message-translation"
      >
        <div
          class="translation-header"
          v-if="displayMode === 'both' || displayMode === 'translation'"
        >
          <Languages :size="14" class="translation-icon" />
          <span class="translation-title">翻译结果</span>
          <span class="translation-meta" v-if="message.metadata?.translation">
            ({{ message.metadata.translation.targetLang }})
          </span>
        </div>
        <div class="translation-content">
          <RichTextRenderer
            suspend-on-deactivate
            v-bind="rendererSettingsProps"
            disclosure-scope="translation"
            :content="
              isTranslating || !message.metadata?.translation
                ? translationContent
                : message.metadata.translation.content
            "
            :regex-rules="processedRules"
            :llm-think-rules="frozenLlmThinkRules"
            :style-options="frozenStyleOptions"
            :is-streaming="isTranslating"
            :resources="resources"
            :resolve-asset="resolveAsset"
            :render-file-placeholder="renderFilePlaceholder"
            :should-freeze="shouldFreezeHtml"
          />
          <StreamingIndicator
            v-if="isTranslating && !props.screenshotMode"
            class="translation-loading"
          />
        </div>
      </div>
    </div>

    <div
      v-if="recovery"
      class="tool-reply-recovery"
      role="status"
      aria-live="polite"
    >
      <span>{{ recovery.message }}</span>
      <div
        v-if="recovery.state === 'failed' && !isSessionReadOnly"
        class="recovery-actions"
      >
        <el-button
          v-if="recovery.source"
          size="small"
          :disabled="recoveryBusy"
          @click="recoverToolReply('reply')"
          >重新回复</el-button
        >
        <el-button
          v-if="recovery.source"
          size="small"
          :disabled="recoveryBusy"
          @click="recoverToolReply('model')"
          >更换模型</el-button
        >
        <el-button
          v-if="getMessageText(message).trim() && message.role === 'assistant'"
          size="small"
          :disabled="recoveryBusy"
          @click="recoverToolReply('continue')"
          >继续回复</el-button
        >
      </div>
    </div>
    <!-- 元数据 -->
    <div
      v-if="showMeta"
      class="message-meta chat-message-meta"
      :class="{ 'compact-diagnostics': hideStatistics }"
    >
      <MessageStatistics
        v-if="!hideStatistics"
        :message="message"
        :char-count="charCount"
        :screenshot-mode="screenshotMode"
      />
      <div v-if="errorMessage" class="error-info">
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
          <span>{{ errorMessage }}</span>
          <details v-if="messageMetadata?.errorDetail" class="error-detail">
            <summary>错误详情</summary>
            <pre>{{ messageMetadata.errorDetail }}</pre>
          </details>
        </div>
      </div>
      <div v-if="emptyResponseDiagnostic" class="diagnostic-info">
        <el-button
          @click="copyEmptyDiagnostic"
          class="diagnostic-copy-btn"
          :class="{ copied: emptyDiagnosticCopied }"
          :title="emptyDiagnosticCopied ? '已复制' : '复制诊断信息'"
          :icon="emptyDiagnosticCopied ? Check : Copy"
          size="small"
          text
        />
        <span class="diagnostic-text"> {{ emptyResponseDiagnostic }}</span>
      </div>
    </div>
    <CollectAssetDialog
      v-if="collectingId"
      :model-value="true"
      :asset-id="collectingId"
      @update:model-value="collectingId = ''"
    />
    <MessageFileDialog
      v-if="filePreview"
      :key="filePreview.path"
      :file="filePreview"
      @close="filePreview = undefined"
    />
    <!-- 文档预览对话框 -->
    <BaseDialog
      v-if="documentPreviewVisible"
      v-model="documentPreviewVisible"
      :title="previewingAsset?.name || '文档预览'"
      width="80%"
      height="80vh"
      @close="closeDocumentPreview"
    >
      <DocumentViewer
        v-if="previewingAsset"
        :file-path="previewingAsset.originalPath || previewingAsset.path"
        :file-name="previewingAsset.name"
        :file-type-hint="previewingAsset.mimeType"
        :show-engine-switch="true"
      />
    </BaseDialog>
  </div>
</template>

<style scoped>
.native-history-requests {
  display: grid;
  gap: var(--chat-message-tool-content-gap, 6px);
  font-size: 12px;
}
.native-history-requests summary {
  cursor: pointer;
  padding: var(--chat-message-tool-toggle-padding, 0);
  background: var(--chat-message-tool-toggle-bg, transparent);
  color: var(--chat-message-tool-toggle-color, var(--text-color-light));
}
.native-history-requests pre {
  max-height: min(240px, 32vh);
  overflow: auto;
  margin: 4px 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.tool-reply-recovery {
  margin-top: 10px;
  padding: 10px 12px;
  border: 1px solid var(--border-color);
  border-radius: var(--el-border-radius-base);
  color: var(--text-color);
  background: var(--card-bg);
  font-size: 13px;
  overflow-wrap: anywhere;
}
.recovery-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  margin-top: 8px;
}
.recovery-actions .el-button + .el-button {
  margin-left: 0;
}
.message-content {
  margin: 8px 0;
  font-size: var(
    --message-font-size,
    v-bind('settings.uiPreferences.fontSize + "px"')
  );
  line-height: v-bind("settings.uiPreferences.lineHeight");
  letter-spacing: v-bind('settings.uiPreferences.letterSpacing + "px"');
}

.embed-status,
.empty-content-placeholder {
  padding: 4px 0;
  color: var(--el-text-color-secondary);
  font-size: 0.9em;
}

/* 仅状态消息紧凑展示，已有正文、附件或翻译时保留完整内容布局。 */
.message-content.is-status-only {
  margin: 0;
}

.is-status-only .message-meta {
  margin-top: 0;
  padding-top: 0;
  border-top: 0;
}

.is-status-only .error-info,
.is-status-only .diagnostic-info {
  margin-top: 0;
}

/* 使用深度选择器强制 RichTextRenderer 继承字体设置 */
.message-content :deep(.rich-text-renderer) {
  font-size: inherit;
  line-height: inherit;
  letter-spacing: inherit;
}

.message-text {
  margin: 0;
  white-space: pre-wrap;
  word-wrap: break-word;
  color: var(--text-color);
  font-family: inherit;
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
  overflow: hidden;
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

.message-meta {
  margin-top: 8px;
  padding-top: 8px;
  border-top: var(--border-width) solid var(--border-color);
  font-size: 12px;
}

.message-meta.compact-diagnostics {
  margin-top: 2px;
  padding: 0;
  border: 0;
}
.is-status-only .compact-diagnostics {
  margin-top: 0;
}
.compact-diagnostics :is(.error-info, .diagnostic-info) {
  margin-top: 2px;
}
.compact-diagnostics :is(.error-text, .diagnostic-text) {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.error-info {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  color: var(--error-color);
  margin-top: 8px;
}

.error-text {
  flex: 1;
  font-size: 14px;
  word-break: break-word;
}
.error-copy-btn.copied {
  color: var(--success-color, #67c23a);
}

.error-detail {
  margin-top: 6px;
  color: var(--text-color-light);
  font-size: 12px;
}
.error-detail summary {
  cursor: pointer;
}
.error-detail pre {
  margin: 6px 0 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  user-select: text;
}

.diagnostic-info {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  color: var(--warning-color, #e6a23c);
  margin-top: 8px;
}

.diagnostic-text {
  flex: 1;
  font-size: 14px;
  word-break: break-word;
}

.diagnostic-copy-btn.copied {
  color: var(--success-color, #67c23a);
}

/* 编辑模式样式 */
.edit-mode {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
  border-radius: 8px;
  border: var(--border-width) solid var(--border-color);
  background: var(--container-bg);
  transition:
    border-color 0.2s,
    background-color 0.2s;
}

.edit-mode.is-dragging {
  background-color: color-mix(in srgb, var(--primary-color) 10%, transparent);
  border-color: var(--primary-color);
}

.edit-mode :deep(.chat-cm-editor),
.edit-mode :deep(.textarea-wrapper) {
  min-height: 200px;
  border: 1px solid var(--border-color);
  border-radius: 4px;
  background-color: var(--container-bg);
  cursor: text;
}

/* 确保 CodeMirror 内部滚动区与可编辑内容区域彻底撑满 200px+ 容器高度，
 * 避免文字下方大片留白区域成为未绑定的空白 div 导致点击失焦 */
.edit-mode :deep(.cm-editor) {
  min-height: inherit;
  height: 100%;
  cursor: text;
}

.edit-mode :deep(.cm-scroller) {
  min-height: inherit;
  cursor: text;
}

.edit-mode :deep(.cm-content) {
  min-height: 180px;
  cursor: text;
}

/* 原生 textarea 模式同理撑满高度 */
.edit-mode :deep(.textarea-wrapper textarea) {
  min-height: 180px;
}

.edit-mode :deep(.chat-cm-editor:focus-within),
.edit-mode :deep(.textarea-wrapper:focus-within) {
  box-shadow: 0 0 0 2px
    color-mix(in srgb, var(--primary-color) 20%, transparent);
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

.hosted-call-list {
  min-width: 0;
  margin-block: var(--chat-message-tool-hosted-margin, 8px);
}
.hosted-call-label {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: var(--chat-message-tool-hosted-header-gap, 4px 12px);
  margin-block-end: 2px;
  color: var(--chat-message-tool-hosted-header-color, var(--text-color-light));
  font-size: 12px;
  line-height: 1.6;
}
.hosted-call-status {
  color: var(--text-color-secondary);
}

/* 编辑模式附件快捷操作栏 */
.edit-attachments {
  position: relative;
}

.edit-attachments.is-sorting {
  padding-right: 88px;
}

.edit-attachments-actions {
  position: absolute;
  top: 4px;
  right: 4px;
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 2px 4px 2px 8px;
  background: var(--container-bg);
  backdrop-filter: blur(var(--ui-blur));
  border-radius: 12px;
  z-index: 2;
  box-shadow: 0 2px 4px rgba(0, 0, 0, 0.1);
}

.edit-attachments-badge {
  display: flex;
  align-items: center;
  font-size: 11px;
  color: rgba(255, 255, 255, 0.9);
  height: 18px;
  cursor: pointer;
  transition: opacity 0.2s;
}

.edit-attachments-badge:hover {
  opacity: 0.8;
}

.edit-attachment-count {
  font-weight: 500;
  font-variant-numeric: tabular-nums;
}

.edit-clear-btn {
  padding: 2px;
  height: auto;
  margin-left: -2px;
  color: rgba(255, 255, 255, 0.6);
  transition: all 0.2s ease;
}

.edit-clear-btn:hover {
  color: var(--el-color-danger);
  background: rgba(var(--el-color-danger-rgb), 0.1);
}

.edit-clear-btn:active {
  transform: scale(0.9);
}

.danger-item {
  color: var(--el-color-danger);
}

/* 附件展示区域样式 */
.attachments-section {
  margin-bottom: 12px;
  border-radius: 8px;
}

.message-content :deep(.message-inline-image) {
  display: inline-flex;
  align-items: center;
  vertical-align: middle;
  padding: 0;
  border: 0;
  background: transparent;
  cursor: zoom-in;
}

.message-content :deep(.message-inline-image img) {
  display: block;
  width: auto;
  height: auto;
  max-width: min(112px, 100%);
  max-height: 88px;
  object-fit: contain;
  border-radius: 5px;
}

.attachments-list {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  padding: 4px 0;
}

/* 推理内容样式 */
/* 样式已移除，使用 LlmThinkNode 组件 */

/* 布局容器 */
.message-part-edit-bar {
  display: flex;
  gap: 8px;
  align-items: center;
  margin-bottom: 8px;
}
.message-part-edit-bar :deep(.el-select) {
  max-width: 12rem;
}

.content-display-grid {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

/* 平滑高度过渡：仅在启用平滑滚动且正在生成时生效 */
.message-content.smooth-enabled.is-generating .content-display-grid {
  transition: height 0.15s ease-out;
}

/* 为内容列也添加过渡，确保子元素高度变化也平滑 */
.message-content.smooth-enabled.is-generating .original-column,
.message-content.smooth-enabled.is-generating .translation-column {
  transition: height 0.15s ease-out;
}

/* 宽屏并排布局 */
.is-wide-layout .content-display-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 24px;
  align-items: start;
}

/* 并排布局时的分隔线 */
.is-wide-layout .original-column {
  padding-right: 24px;
  border-right: 1px dashed var(--border-color);
  min-width: 0;
}

/* 翻译列样式 */
.translation-column {
  position: relative;
  min-width: 0;
}

/* 仅在上下布局时添加背景区分 */
.message-content:not(.is-wide-layout) .translation-column {
  margin-top: 8px;
  padding: 12px;
  background-color: var(--bg-color);
  border-radius: 8px;
  border: 1px dashed var(--border-color);
}

.translation-header {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 8px;
  font-size: 12px;
  color: var(--text-color-light);
  user-select: none;
}

.translation-icon {
  opacity: 0.7;
}

.translation-title {
  font-weight: 500;
}

.translation-meta {
  opacity: 0.7;
}

.translation-content {
  font-size: 0.95em;
  color: var(--text-color);
}

.translation-loading {
  padding: 4px 0;
  transform: scale(0.8);
  transform-origin: left center;
}
</style>
<style>
.chat-resource-viewer
  .viewer-toolbar
  > ul
  > li:is(.viewer-copy-image, .viewer-save-image, .viewer-collect-image) {
  width: auto;
  padding: 0 10px;
  border-radius: 14px;
  font-size: 13px;
  line-height: 24px;
  color: var(--text-color);
  background: color-mix(in srgb, rgb(var(--card-bg-rgb)) 75%, var(--card-bg));
  backdrop-filter: blur(var(--ui-blur));
}
.chat-resource-viewer
  .viewer-toolbar
  > ul
  > li:is(
    .viewer-copy-image,
    .viewer-save-image,
    .viewer-collect-image
  )::before {
  display: none;
}
</style>
