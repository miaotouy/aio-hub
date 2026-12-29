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
import { resolveToolDisplay } from "@/shared/chat/tool-display";
import { useToolDisclosure } from "../../composables/ui/useMessageReadingState";
import MessageBackdrop from "./MessageBackdrop.vue";
import { projectMessageMedia } from "@/shared/chat/media-presentation";
import { countToolNames, formatToolSummary } from "@/shared/chat/tool-summary";
import { getMessageText } from "../../../../shared/chat/content";
import { useLlmChatUiState } from "@/tools/llm-chat/composables/ui/useLlmChatUiState";
import {
  computed,
  ref,
  provide,
  watch,
  nextTick,
  onMounted,
  onUnmounted,
  inject,
  type ComputedRef,
} from "vue";
import { useResizeObserver, useClipboard } from "@vueuse/core";
import type {
  ChatMessageNode,
  TranslationDisplayMode,
} from "../../../../shared/chat/types/message";
import type {
  ChatSessionIndex,
  ChatSessionDetail,
} from "../../../../shared/chat/session";
import type { ButtonVisibility } from "../../types/ui";
import {
  Terminal,
  Image as ImageIcon,
  Hash,
  ChevronRight,
  Clock,
  AlertCircle,
  Play,
  Languages,
  MessageSquareText,
  Loader2,
  XCircle,
  Eye,
  Paperclip,
} from "lucide-vue-next";
import { useChatSettings } from "../../composables/settings/useChatSettings";
import { provideAgentAssetContext } from "@/tools/agent-manager/composables/useAgentAssetContext";
import { useAgentStore } from "@/tools/agent-manager/stores/agentStore";
import { useUserProfileStore } from "../../stores/userProfileStore";
import { processMessageAssetsSync } from "../../utils/agentAssetUtils";
import { customMessage } from "@/utils/customMessage";
import { useTranslation } from "../../composables/chat/useTranslation";
import {
  resolveRawRules,
  filterRulesByRole,
  filterRulesByDepth,
  processRulesWithMacros,
} from "../../utils/chatRegexUtils";
import { createMacroContext } from "../../../../shared/chat/macros/context";
import type { ChatRegexRule } from "../../../../shared/chat/chat-regex";
import type {
  LlmThinkRule,
  RichTextRendererStyleOptions,
} from "@/shared/rich-text/types";
import { buildRichTextRendererSettings } from "../../utils/richTextRendererSettings";
import { useToolResultDisplay } from "../../composables/ui/useToolResultDisplay";
import { formatToolResult, nativeResultRows, nativeResultsById, previewToolError, previewToolResult } from "../../utils/toolResultContent";
import { parseVcpToolMessageDisplay } from "@/tools/rich-text-renderer/utils/vcpToolBatchDisplay";
import CodeMirrorSourceViewer from "@/tools/rich-text-renderer/components/nodes/code-block/CodeMirrorSourceViewer.vue";
import RichTextRenderer from "@/tools/rich-text-renderer/RichTextRenderer.vue";
import { isRecordCall } from "../../utils/nativeRecords";
import { matchesNativeReceipt, nativeHistoryRequests, parseNativeArguments, receiptCalls, type NativeHistoryRequest } from "@/shared/chat/native-tool-history";
import BaseDialog from "@/components/common/BaseDialog.vue";
import MessageMenubar from "./MessageMenubar.vue";
import { useMessageToolbarPresence } from "../../composables/ui/useMessageReadingArea";
import AssetRecoveryReceipt from "./AssetRecoveryReceipt.vue";
import { AGENT_ASSET_TOOL } from "@/shared/runtime/agent-assets";
import type { batchReceipt } from "@/shared/agents/library";
import ToolResultMedia from "./ToolResultMedia.vue";
import ToolDuration from "./ToolDuration.vue";
import ChatCodeMirrorEditor from "../message-input/ChatCodeMirrorEditor.vue";
import ChatTextareaEditor from "../message-input/ChatTextareaEditor.vue";
import { useAsyncTaskStore } from "@/tools/tool-calling/stores/asyncTaskStore";
import { useToolCallingStore } from "../../stores/toolCallingStore";
import { describeArbitration, type ArbiterAuditInfo } from "@/services/decision-arbiter";
import {
  dispatchCalls,
  hasDispatch,
  taskLink,
} from "@/tools/sub-agent/components/taskDispatch";
import BackgroundTaskDispatchLink from "@/tools/sub-agent/components/BackgroundTaskDispatchLink.vue";
import ExternalAgentDispatchLink from "@/tools/external-agent-workbench/ExternalAgentDispatchLink.vue";
import { extractTaskId } from "@/shared/tool-calling/task-id-extractor";
import type { AsyncTaskMetadata } from "@/shared/runtime/async-task";
import type { CollapseStrategy } from "../screenshot/screenshotTypes";
import { createMessageEditAttempt } from "../../utils/messageEditAttempt";

interface Props {
  activityHeading?: string;
  continuous?: boolean;
  hideStatistics?: boolean;
  compactActions?: boolean;
  toolbarTarget?: HTMLElement | null;
  siblings?: ChatMessageNode[];
  currentSiblingIndex?: number;
  sessionIndex: ChatSessionIndex | null;
  sessionDetail: ChatSessionDetail | null;
  message: ChatMessageNode;
  messageDepth?: number;
  isEditing?: boolean;
  isTranslating?: boolean;
  translationContent?: string;
  llmThinkRules?: LlmThinkRule[];
  richTextStyleOptions?: RichTextRendererStyleOptions;
  buttonVisibility?: ButtonVisibility;
  /** 截图模式: 隐藏操作栏 / 预览按钮 / 异步任务操作，按截图策略展示 */
  screenshotMode?: boolean;
  /** 阻断任务控制与消息写操作，用于会话只读透视 */
  readonly?: boolean;
  onEdit?: (content: string, operation: object) => Promise<void> | undefined;
  onSaveToBranch?: (
    content: string,
    operation: object
  ) => Promise<void> | undefined;
}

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
  (e: "cancel-edit"): void;
  (
    e: "update-translation",
    translation:
      | NonNullable<NonNullable<ChatMessageNode["metadata"]>["translation"]>
      | undefined
  ): void;
  (e: "resize", el: HTMLElement | null): void;
  (e: "screenshot", picks?: ScreenshotSelection): void;
  (e: "compress-to-here"): void;
}

const props = withDefaults(defineProps<Props>(), {
  messageDepth: 0,
  isEditing: false,
  isTranslating: false,
  translationContent: "",
  screenshotMode: false,
  readonly: false,
});
const emit = defineEmits<Emits>();
const { toolbarAnchor, toolbar, showToolbar, openContextMenu } =
  useMessageToolbarPresence();
const parentSessionReadOnly = inject(
  "isSessionReadOnly",
  computed(() => false)
);
const isSessionReadOnly = computed(
  () => props.readonly || parentSessionReadOnly.value
);

const { settings } = useChatSettings();
const rendererSettingsProps = computed(() =>
  buildRichTextRendererSettings(settings.value.uiPreferences, currentAgent.value)
);
const agentStore = useAgentStore();
const userProfileStore = useUserProfileStore();
const { copy } = useClipboard();
const { translateText } = useTranslation();
const asyncTaskStore = useAsyncTaskStore();
const toolCallingStore = useToolCallingStore();

// 编辑状态（内部管理）
const isEditing = ref(false);
const savingEdit = ref<"edit" | "branch">();
let editAttempt = createMessageEditAttempt();

// ----- 异步任务状态管理 -----
const taskId = ref<string | null>(null);
const asyncTask = computed<AsyncTaskMetadata | null>(() =>
  taskId.value ? (asyncTaskStore.getTask(taskId.value) ?? null) : null
);
let stopTaskObservation: (() => void) | undefined;
watch(
  () => extractTaskId(getMessageText(props.message)),
  (id) => {
    stopTaskObservation?.();
    taskId.value = id;
    stopTaskObservation = id ? asyncTaskStore.observeTask(id) : undefined;
  },
  { immediate: true }
);
onMounted(() => emit("resize", messageRef.value));
onUnmounted(() => stopTaskObservation?.());

// 取消任务
const handleCancelTask = async () => {
  if (isSessionReadOnly.value || !taskId.value) return;

  try {
    await asyncTaskStore.cancelTask(taskId.value);
    customMessage.success("任务已取消");
  } catch (error) {
    customMessage.error("取消任务失败");
  }
};

// 计算异步任务的显示状态
const asyncTaskStatus = computed(() => {
  if (!asyncTask.value) return null;

  return {
    isRunning:
      asyncTask.value.status === "running" ||
      asyncTask.value.status === "pending",
    isFailed:
      asyncTask.value.status === "failed" ||
      asyncTask.value.status === "interrupted",
    isCompleted: asyncTask.value.status === "completed",
    isCancelled: asyncTask.value.status === "cancelled",
    progress: asyncTask.value.progress ?? 0,
    progressMessage: asyncTask.value.progressMessage,
    error: asyncTask.value.error,
  };
});

const screenshotStrategy = inject<ComputedRef<CollapseStrategy> | null>(
  "screenshotCollapseStrategy",
  null
);
const forcedCollapse = computed(() => {
  if (!props.screenshotMode) return undefined;
  if (screenshotStrategy?.value === "override-expand") return false;
  if (screenshotStrategy?.value === "override-collapse") return true;
});
const {
  collapsed: manuallyCollapsed,
  choice,
  choose,
  callCollapsed,
  restore,
  remember,
} = useToolDisclosure(
  () => props.message,
  () => defaults.value.every((item) => item.collapsed)
);
const isCollapsed = computed(
  () => forcedCollapse.value ?? manuallyCollapsed.value
);

const imageDetailsOpen = ref(false);
const editingContent = ref("");
const editorRef = ref<any>(null);

// ----- 预览弹窗状态 -----
const previewDialogVisible = ref(false);
const previewDialogContent = ref("");
const previewDialogLabel = ref("执行结果");
const previewAsSource = ref(false);

const collapseLocked = computed(
  () =>
    isEditing.value ||
    forcedCollapse.value !== undefined ||
    (props.screenshotMode && !isSessionReadOnly.value)
);
const toggleCollapse = () => {
  if (collapseLocked.value) return;
  manuallyCollapsed.value = !manuallyCollapsed.value;
  if (isCollapsed.value) imageDetailsOpen.value = false;
};

const toggleArgsCollapse = (requestId: string) => {
  if (props.screenshotMode && !isSessionReadOnly.value) return;
  choose(`args:${requestId}`, isArgsCollapsed(requestId));
};

const isArgsCollapsed = (requestId: string) => {
  return (
    forcedCollapse.value ??
    !(
      choice(`args:${requestId}`) ??
      choice(`raw:${callKey(requestId)}`) ??
      !recordIds.value.has(requestId)
    )
  );
};

// 提供消息 ID 给后代组件
provide("messageId", props.message.id);
provide("chatSettings", settings);

// ----- 布局与背景逻辑 -----
const messageRef = ref<HTMLElement | null>(null);
const containerWidth = ref(0);

useResizeObserver(messageRef, (entries) => {
  const entry = entries[0];
  const { height, width } = entry.contentRect;
  containerWidth.value = width;

  // 通知父组件（虚拟列表）重新测量高度
  if (height > 0) {
    emit("resize", messageRef.value);
  }
});

// ----- 工具状态与元数据 -----
const vcpDisplay = computed(() =>
  props.message.metadata?.vcpResponse?.kind === "tool"
    ? parseVcpToolMessageDisplay(
        getMessageText(props.message),
        props.message.status !== "waiting" &&
          props.message.status !== "generating"
      )
    : undefined
);

const dispatchOnly = computed(() => {
  const calls = dispatchCalls(props.message);
  return calls.length > 0 && calls.every((call) => taskLink(call)?.snapshot);
});
const toolCalls = computed(() => {
  if (
    props.message.metadata?.toolCalls &&
    props.message.metadata.toolCalls.length > 0
  ) {
    return props.message.metadata.toolCalls;
  }
  if (props.message.metadata?.toolCall) {
    return [props.message.metadata.toolCall];
  }

  // 保底逻辑：从内容中尝试解析工具名称 (针对重新解析模式元数据丢失的情况或执行中的状态)
  if (
    getMessageText(props.message) &&
    getMessageText(props.message).includes("### 结果")
  ) {
    const lines = getMessageText(props.message).split("\n");
    const results: any[] = [];
    for (const line of lines) {
      const match = line.match(/### 结果 \d+: \[(.*?)\]/);
      if (match) {
        results.push({
          requestId: `reparsed-${results.length}`,
          toolName: match[1],
          status: "success",
        });
      }
    }
    if (results.length > 0) return results;
  }

  return [];
});
const recordIds = computed(() => new Set(
  props.message.metadata?.toolCallFormat === "native"
    ? receiptCalls(props.message).filter(isRecordCall).map(call => call.requestId)
    : []
));
const originalRequests = computed(() => {
  const parent = props.sessionDetail?.nodes[props.message.parentId ?? ""];
  return new Map<string, NativeHistoryRequest>(
    parent ? nativeHistoryRequests(parent).map((call) => [call.requestId, call]) : []
  );
});
function isOldReceipt(call: (typeof toolCalls.value)[number]) {
  const request = originalRequests.value.get(call.requestId);
  return request && !matchesNativeReceipt(request, call);
}

// A full upstream summary includes hidden calls and owns the batch outcome.
const displayCalls = computed(() =>
  vcpDisplay.value?.calls.length ? vcpDisplay.value.calls : toolCalls.value
);
const callStats = computed(() => ({
  total: displayCalls.value.length,
  success: displayCalls.value.filter(
    (call) => call.status === "success" || call.status === "completed"
  ).length,
  errors: displayCalls.value.filter(
    (call) => call.status === "error" || call.status === "denied"
  ).length,
}));
const displayToolNames = computed(() =>
  displayCalls.value.map((call) => call.toolName)
);

const toolStatusLabels: Record<string, string> = {
  pending: "排队中",
  queued: "排队中",
  executing: "执行中",
  arbitrating: "等待 AI 审核",
  awaiting_approval: "等待确认",
  completed: "已完成",
  success: "已完成",
  error: "失败",
  denied: "已拒绝",
  cancelled: "已取消",
};
const toolStatusLabel = (status: string) => toolStatusLabels[status] || status;

const mainStatus = computed(() => {
  const stats = callStats.value;
  const mixed = stats.success > 0 && stats.success < stats.total;
  if (props.message.metadata?.isCancelled) return "cancelled";
  if (vcpDisplay.value) {
    if (vcpDisplay.value.closed && mixed) return "partial";
    if (props.message.status === "error") return "error";
    if (!vcpDisplay.value.closed)
      return props.message.status === "complete" ? "completed" : "executing";
    if (stats.errors) return "error";
    if (stats.total && stats.success === stats.total) return "success";
    if (!stats.total && props.message.metadata?.vcpResponse?.toolStatus)
      return props.message.metadata.vcpResponse.toolStatus;
    return props.message.status === "complete" ? "completed" : "executing";
  }
  // JEV 仲裁等待态优先（§2.4 两段式：仅 arbitrating 阶段展示「等待 AI 审核」）
  const isArbitrating = toolCalls.value.some(
    (t) => toolCallingStore.arbitrationStates.get(t.requestId) === "arbitrating"
  );
  if (isArbitrating) return "arbitrating";
  // 优先识别等待审批状态
  if (toolCalls.value.some((t) => t.status === "awaiting_approval"))
    return "pending";
  if (toolCalls.value.some((t) => t.status === "executing")) return "executing";
  if (toolCalls.value.some((t) => t.status === "pending")) return "queued";
  if (mixed) return "partial";
  if (toolCalls.value.some((t) => t.status === "cancelled")) return "cancelled";
  if (
    toolCalls.value.some((t) => t.status === "error" || t.status === "denied")
  )
    return "error";
  if (toolCalls.value.length === 0) return "pending";
  return "success";
});

const statusClass = computed(() => `status-${mainStatus.value}`);
const vcpStatusLabel = computed(() => {
  if (mainStatus.value === "completed" && !vcpDisplay.value?.closed)
    return "未完成";
  switch (mainStatus.value) {
    case "partial":
      return `部分成功 ${callStats.value.success}/${callStats.value.total}`;
    case "success":
      return callStats.value.total
        ? `成功 ${callStats.value.success}/${callStats.value.total}`
        : "成功";
    case "error":
      return callStats.value.total
        ? `失败 · 成功 ${callStats.value.success}/${callStats.value.total}`
        : "失败";
    case "executing":
      return "进行中";
    case "cancelled":
      return "已取消";
    default:
      return "已返回";
  }
});

// 工具审批来源
// action 语义统一由 describeArbitration 判定，禁止在此把 escalate 当作
// approve 渲染（否则人工审批弹窗出现前会误显示「Jev 自动放行」）。
interface AuditBadge {
  key:
    | "jev-approve"
    | "jev-deny"
    | "jev-escalate"
    | "llm-approve"
    | "llm-deny"
    | "llm-escalate"
    | "manual"
    | "rule";
  label: string;
  tone: "success" | "danger" | "warning" | "primary";
}

const auditBadge = computed<AuditBadge | null>(() => {
  if (toolCalls.value.length !== 1) return null;
  const tc = toolCalls.value[0];
  if (!tc) return null;
  // VCP 请求 ID 可在下一轮复用。后台任务以当前消息保存的审批结果为准。
  const metadata = tc.resultMetadata;
  const audit = metadata?.taskId
    ? (metadata.approvalAudit as ArbiterAuditInfo | undefined)
    : toolCallingStore.getAuditRecord?.(tc.requestId);
  const presentation = describeArbitration(audit);
  if (presentation?.kind === "jev" || presentation?.kind === "llm") {
    const engine = presentation.kind;
    const label = engine === "llm" ? "LLM" : "Jev";
    const riskText =
      engine === "llm"
        ? presentation.riskLabel
        : presentation.riskPercent != null
          ? "风险 " + presentation.riskPercent + "%"
          : null;
    const suffix = riskText ? " (" + riskText + ")" : "";
    if (presentation.action === "deny") {
      return {
        key: ("" + engine + "-deny") as AuditBadge["key"],
        label: label + " 风险拦截" + suffix,
        tone: "danger",
      };
    }
    if (presentation.action === "escalate") {
      return {
        key: (engine + "-escalate") as AuditBadge["key"],
        label: presentation.degraded
          ? engine === "llm"
            ? "LLM 审核暂不可用 · 需人工确认"
            : "Jev 离线 · 安全兜底"
          : label + " 建议人工确认",
        tone: "warning",
      };
    }
    return {
      key: (engine + "-approve") as AuditBadge["key"],
      label: label + " 自动放行" + suffix,
      tone: "success",
    };
  }
  if (presentation?.kind === "manual" && tc.status !== "denied") {
    return { key: "manual", label: "人工确认放行", tone: "primary" };
  }
  if (tc.resultMetadata?.approvalOrigin === "rule") {
    return { key: "rule", label: "规则自动放行", tone: "primary" };
  }
  return null;
});

const formattedTime = computed(() => {
  if (!props.message.timestamp) return "";
  return new Date(props.message.timestamp).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
});

const { currentAgentId } = useLlmChatUiState();

const currentAgent = computed(() => {
  const agentId =
    props.message.metadata?.agentId ??
    props.sessionDetail?.nodes[props.message.parentId ?? ""]?.metadata
      ?.agentId ??
    currentAgentId.value ??
    undefined;
  return agentId ? agentStore.getAgentById(agentId) : undefined;
});

// ----- 内容解析与正则规则 -----
provide("currentAgent", currentAgent);
const { libraries: assetLibraries } = provideAgentAssetContext(
  () => currentAgent.value,
  () => agentStore.agents
);
provide(
  "messageAssetBindings",
  computed(() => props.message.metadata?.assetBindings)
);
const resolveAsset = (content: string) => {
  return processMessageAssetsSync(
    content,
    currentAgent.value,
    props.message.metadata?.assetBindings,
    assetLibraries.value
  );
};

const resultIsStreaming = computed(
  () =>
    props.message.status === "waiting" || props.message.status === "generating"
);
const resultMedia = computed(() =>
  projectMessageMedia(props.message, props.continuous)
);
const resultImages = computed(() => resultMedia.value.images);
const resultAttachments = computed(() => resultMedia.value.attachments);

const summaryTitle = computed(() => {
  const images = resultImages.value;
  if (
    images.length &&
    images.every((image) => image.agentImageResult === "inspect")
  )
    return `已查看 ${images.length} 张图片`;
  const names = displayToolNames.value.map(
    (name) => name.split(/\s+\/\s+/).pop() || name
  );
  if (names.length > 1) return formatToolSummary(countToolNames(names));
  return names[0] || (vcpDisplay.value ? "上游工具" : "工具调用");
});
const summaryMedia = computed(() => {
  if (resultAttachments.value.length)
    return `${resultAttachments.value.length} 个附件`;
  if (resultImages.value.some((image) => image.agentImageResult !== "inspect"))
    return `${resultImages.value.length} 张图片`;
  return "";
});
const summaryStatus = computed(() => {
  const task = asyncTaskStatus.value;
  if (toolCalls.value.length && toolCalls.value.every(call => call.status === "denied"))
    return {label: "已拒绝", tone: "error"};
  if (mainStatus.value === "partial")
    return { label: vcpStatusLabel.value, tone: "partial" };
  if (
    task?.isFailed ||
    props.message.metadata?.error ||
    props.message.status === "error" ||
    mainStatus.value === "error"
  )
    return { label: "失败", tone: "error" };
  if (task?.isCancelled || mainStatus.value === "cancelled")
    return { label: "已取消", tone: "muted" };
  if (mainStatus.value === "arbitrating")
    return { label: "等待 AI 审核", tone: "pending" };
  if (
    mainStatus.value === "pending" &&
    toolCalls.value.some((call) => call.status === "awaiting_approval")
  )
    return { label: "等待确认", tone: "pending" };
  if (mainStatus.value === "queued") return { label: "排队中", tone: "queued" };
  if (
    task?.isRunning ||
    mainStatus.value === "executing" ||
    resultIsStreaming.value
  )
    return { label: "执行中", tone: "running" };
  if (
    mainStatus.value === "completed" &&
    vcpDisplay.value &&
    !vcpDisplay.value.closed
  )
    return { label: vcpStatusLabel.value, tone: "muted" };
  return null;
});
// For native batches the live index belongs to the request, never the receipt order.
function callKey(requestId: string) {
  const index = originalRequests.value.get(requestId)?.previewIndex;
  return index == null ? `request:${requestId}` : `call:${index}`;
}
const defaults = computed(() => {
  const context = rendererSettingsProps.value.toolDisplay;
  if (!toolCalls.value.length || vcpDisplay.value) {
    return [
      resolveToolDisplay(context, {
        kind: "tool",
        failed:
          ["error", "partial"].includes(mainStatus.value) ||
          props.message.status === "error",
      }),
    ];
  }
  return toolCalls.value.map((call) => {
    const request = originalRequests.value.get(call.requestId);
    const failed =
      call.status === "error" ||
      call.status === "denied" ||
      (toolCalls.value.length === 1 && summaryStatus.value?.tone === "error");
    // Independent records own the method preference; their diagnostic row stays quiet.
    if (recordIds.value.has(call.requestId) && !failed)
      return { collapsed: true, showError: false };
    return resolveToolDisplay(context, {
      kind: "tool",
      failed,
      toolId: call.toolId ?? request?.toolId,
      methodName: call.methodName ?? request?.methodName,
    });
  });
});
function rowCollapsed(index: number) {
  return (
    forcedCollapse.value ??
    callCollapsed(
      callKey(toolCalls.value[index].requestId),
      defaults.value[index]?.collapsed ?? true
    )
  );
}
function toggleRow(index: number) {
  if (!collapseLocked.value)
    choose(callKey(toolCalls.value[index].requestId), rowCollapsed(index));
}
const recoveryReceipts = computed(() => {
  const outputs = nativeResultsById(props.message.metadata?.nativeToolExchange);
  const receipts: ReturnType<typeof batchReceipt>[] = [];
  for (const call of toolCalls.value) {
    if ((call.toolId ?? originalRequests.value.get(call.requestId)?.toolId) !== AGENT_ASSET_TOOL) continue;
    const raw = outputs.get(call.requestId);
    if (!raw?.includes('"batch_id"')) continue;
    try {
      const { trash } = JSON.parse(raw);
      if (trash?.batch_id && trash.library_id && trash.count) receipts.push(trash);
    } catch { /* 截断的结果仍可从图库查看。 */ }
  }
  return receipts;
});
const failureReasons = computed(() => {
  if (
    forcedCollapse.value !== undefined ||
    !defaults.value.some((option) => option.showError)
  )
    return [];
  const outputs = nativeResultsById(props.message.metadata?.nativeToolExchange);
  return defaults.value.map((option, index) => {
    if (!option.showError) return;
    const call = toolCalls.value[index];
    const reason =
      (call &&
        (originalRequests.value.get(call.requestId)?.error ||
          outputs.get(call.requestId))) ||
      props.message.metadata?.error ||
      asyncTaskStatus.value?.error ||
      vcpDisplay.value?.blocks
        .flatMap((block) => block.results)
        .find((result) => result.statusKind === "error")?.resultContent;
    return (
      previewToolError(reason) ??
      (defaults.value.length === 1 ? resultPreview.value : call?.toolName)
    );
  });
});
const errorSummary = computed(() =>
  [...new Set(failureReasons.value.filter(Boolean))].join("；")
);

const resultPreview = computed(() => {
  if (resultAttachments.value.length)
    return `${resultAttachments.value.length} 个附件`;
  if (resultImages.value.length)
    return `生成了 ${resultImages.value.length} 张图片`;
  const display = vcpDisplay.value;
  if (!display) return rawResultPreview.value;
  const values = display.blocks.flatMap((block) => {
    const entries = [
      ...block.results.map((result) => result.resultContent ?? ""),
      ...block.summaryItems.map((item) => item.label),
    ];
    return entries.length ? entries : [block.content];
  });
  return previewToolResult(values.join("；"));
});

const activeRules = computed(() => {
  const userProfileId =
    props.message.metadata?.userProfileId ??
    userProfileStore.globalProfileId ??
    undefined;

  const agent = currentAgent.value;
  const userProfile = userProfileStore.getEffectiveProfile(userProfileId);
  const globalConfig = settings.value.regexConfig;

  const rawRules = resolveRawRules(
    "render",
    globalConfig,
    agent?.regexConfig,
    userProfile?.regexConfig
  );
  const roleFiltered = filterRulesByRole(rawRules, props.message.role);
  return filterRulesByDepth(roleFiltered, props.messageDepth);
});

const processedRules = ref<ChatRegexRule[]>([]);

watch(
  [
    activeRules,
    () => props.sessionIndex,
    () => props.sessionDetail,
    () => props.message.metadata,
  ],
  async ([rules, sessionIndex, sessionDetail]) => {
    if (!rules || rules.length === 0) {
      processedRules.value = [];
      return;
    }
    const macroContext = createMacroContext({
      agent: currentAgent.value,
      userProfile:
        userProfileStore.getEffectiveProfile(
          props.message.metadata?.userProfileId
        ) ?? undefined,
      index: sessionIndex ?? undefined,
      detail: sessionDetail ?? undefined,
    });
    processedRules.value = await processRulesWithMacros(rules, macroContext);
  },
  { immediate: true }
);

// ----- 翻译显示逻辑 -----
const displayMode = computed<TranslationDisplayMode>(() => {
  if (props.isTranslating) return "both";
  return props.message.metadata?.translation?.displayMode || "both";
});

const showOriginal = computed(() => {
  if (isEditing.value) return false;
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
  if (isEditing.value) return false;
  const isVisible =
    props.isTranslating ||
    props.message.metadata?.translation?.visible !== false;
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

const isWideLayout = computed(() => {
  return (
    containerWidth.value > 800 &&
    displayMode.value === "both" &&
    showTranslation.value
  );
});

const foldImageDetails = computed(
  () =>
    props.continuous &&
    forcedCollapse.value !== false &&
    resultImages.value.length > 0 &&
    !isEditing.value &&
    !summaryStatus.value &&
    !taskId.value &&
    !showTranslation.value
);
const detailsExpanded = computed(
  () =>
    !isCollapsed.value && (!foldImageDetails.value || imageDetailsOpen.value)
);
const nativeRows = computed(() => {
  if (!detailsExpanded.value || isEditing.value || showTranslation.value ||
      asyncTask.value || vcpDisplay.value || toolCalls.value.length < 2) return;
  return nativeResultRows(
    toolCalls.value,
    props.message.metadata?.nativeToolExchange,
    getMessageText(props.message)
  )?.map(formatToolResult);
});
const {
  content: displayContent,
  preview: rawResultPreview,
  current: getDisplayContent,
} = useToolResultDisplay({
  source: () => {
    if (asyncTask.value?.status === "completed") return asyncTask.value.result ?? "";
    const body = getMessageText(props.message);
    const name = toolCalls.value.length === 1 && toolCalls.value[0].toolName;
    if (name && props.message.metadata?.nativeToolExchange?.display.result === body && body.startsWith(name + "\n"))
      return body.slice(name.length + 1);
    return body;
  },
  expanded: () => detailsExpanded.value && !isEditing.value && !nativeRows.value,
  streaming: () => resultIsStreaming.value,
});

// ----- 翻译与重试逻辑 -----
const handleTranslate = async (targetLang?: string) => {
  if (isSessionReadOnly.value || props.isTranslating) return;

  const content = getMessageText(props.message);
  if (!content.trim()) {
    customMessage.warning("消息内容为空，无法翻译");
    return;
  }

  const lang =
    targetLang || settings.value.translation.messageTargetLang || "Chinese";

  try {
    const result = await translateText(
      content,
      () => {
        // 这里的流式内容处理通常在父组件或 store 中维护
      },
      undefined,
      lang
    );

    const translation = {
      content: result,
      targetLang: lang,
      modelIdentifier: settings.value.translation.modelIdentifier,
      timestamp: Date.now(),
      displayMode: "both" as const,
      visible: true,
    };

    emit("update-translation", translation);
  } catch (error) {
    // 错误由 useTranslation 处理
  }
};
// ----- 编辑逻辑 -----
// 开始编辑
const startEdit = () => {
  if (isSessionReadOnly.value || isEditing.value) return;
  editingContent.value = getMessageText(props.message);
  editAttempt = createMessageEditAttempt();
  manuallyCollapsed.value = false; // 进入编辑模式强制展开
  isEditing.value = true; // 切换到编辑模式
  nextTick(() => {
    if (editorRef.value) {
      editorRef.value.focus();
      const len = editingContent.value.length;
      editorRef.value.setSelectionRange(len, len);
    }
  });
};

const submitEdit = async (mode: "edit" | "branch") => {
  if (savingEdit.value || isSessionReadOnly.value || !isEditing.value) return;
  const save = mode === "edit" ? props.onEdit : props.onSaveToBranch;
  if (!save) return;
  const latestText = editorRef.value?.getValue?.();
  const content =
    typeof latestText === "string" ? latestText : editingContent.value;
  if (mode === "edit" && !content.trim()) return;
  editingContent.value = content;
  savingEdit.value = mode;
  try {
    const job = save(
      content,
      editAttempt(mode, props.sessionDetail?.id, props.message.id, content)
    );
    if (!job) return;
    await job;
    isEditing.value = false;
  } catch {
    // The tree command reports the failure and the draft stays open.
  } finally {
    savingEdit.value = undefined;
  }
};

const cancelEdit = () => {
  if (savingEdit.value) return;
  isEditing.value = false; // 取消编辑
  emit("cancel-edit");
};

const handleCopyArgs = (args?: Record<string, any>, nativeArguments?: string) => {
  if (nativeArguments !== undefined) {
    copy(nativeArguments);
    return;
  }
  if (args) {
    copy(JSON.stringify(args, null, 2));
    customMessage.success("已复制输入参数");
  }
};

const formatArgValue = (val: any) => {
  if (val === null) return "null";
  if (typeof val === "object") return JSON.stringify(val);
  return String(val);
};

// ----- 菜单栏相关计算 -----
const siblings = computed(() => {
  if (props.siblings) return props.siblings;
  const nodes = props.sessionDetail?.nodes;
  if (!props.sessionDetail || !nodes || !props.message.parentId)
    return [props.message];
  const parent = nodes[props.message.parentId];
  if (!parent) return [props.message];
  return parent.childrenIds.map((id) => nodes[id]).filter(Boolean);
});

const currentSiblingIndex = computed(() => {
  return (
    props.currentSiblingIndex ??
    siblings.value.findIndex((s) => s.id === props.message.id)
  );
});

// 事件处理函数（对齐 ChatMessage.vue，避免模板中的隐式 any）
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
const onChangeTranslationMode = (mode: TranslationDisplayMode) => {
  if (isSessionReadOnly.value || !props.message.metadata?.translation) return;
  emit("update-translation", {
    ...props.message.metadata.translation,
    displayMode: mode,
  });
};
const onToggleTranslationVisible = () => {
  if (isSessionReadOnly.value || !props.message.metadata?.translation) return;
  emit("update-translation", {
    ...props.message.metadata.translation,
    visible: !props.message.metadata.translation.visible,
  });
};

const getElement = () => messageRef.value;

const handlePreviewResult = (content: string, label?: string) => {
  previewAsSource.value = false;
  previewDialogContent.value = content;
  previewDialogLabel.value = label ?? "执行结果";
  previewDialogVisible.value = true;
};

async function showProcessOutput(id: unknown) {
  if (typeof id !== "string") return;
  const task = await asyncTaskStore.readTask(id);
  if (task?.toolId !== "process" || !task.result) {
    customMessage.warning("执行记录已清理或暂时无法读取");
    return;
  }
  previewAsSource.value = true;
  previewDialogLabel.value = "进程输出";
  // The task store serializes the captured streams. Show their actual line breaks as plain text.
  try {
    const { exitCode, stdout, stderr, truncated } = JSON.parse(task.result);
    previewDialogContent.value = [
      task.error,
      `退出码：${exitCode ?? "无"}${truncated ? "（已达采集上限）" : ""}`,
      stderr && `stderr\n${stderr}`,
      stdout && `stdout\n${stdout}`,
    ].filter(Boolean).join("\n\n");
  } catch {
    previewDialogContent.value = task.result;
  }
  previewDialogVisible.value = true;
}

defineExpose({
  openContextMenu,
  startEdit,
  getElement,
});
</script>

<template>
  <div
    ref="messageRef"
    class="tool-call-message chat-message chat-message-tool"
    data-kind="result"
    :data-state="isCollapsed ? 'collapsed' : 'expanded'"
    :class="{
      'chat-message-surface': !continuous,
      'compact-tool': continuous,
      'is-disabled': message.isEnabled === false,
      'is-editing': isEditing,
      'screenshot-mode': props.screenshotMode,
    }"
    :data-message-id="message.id"
    :data-message-role="message.role"
    :data-message-status="message.status"
    data-testid="chat-tool-call"
    :data-tool-status="mainStatus"
    :data-tool-name="
      displayToolNames.length === 1 ? displayToolNames[0] : undefined
    "
  >
    <!-- 背景层 -->
    <MessageBackdrop v-if="!continuous" class="chat-message-background" />

    <!-- 侧边展开 / 收起按钮 -->
    <button
      v-if="!continuous"
      type="button"
      class="tool-bar chat-message-tool-toggle"
      data-action="toggle-result"
      :class="[statusClass, { 'is-collapsed': isCollapsed }]"
      :aria-expanded="!isCollapsed"
      :aria-label="isCollapsed ? '展开工具结果' : '收起工具结果'"
      :title="isCollapsed ? '展开工具结果' : '收起工具结果'"
      :disabled="collapseLocked"
      @click="toggleCollapse"
    >
      <span class="bar-line" aria-hidden="true"></span>
      <span class="bar-icon" aria-hidden="true">
        <svg
          v-for="position in ['top', 'bottom']"
          :key="position"
          class="bar-triangle"
          :class="`bar-triangle-${position}`"
          width="14"
          height="10"
          viewBox="0 0 14 10"
          fill="none"
        >
          <path
            d="M 7 2 L 12 8 L 2 8 Z"
            stroke="currentColor"
            stroke-width="1.6"
            stroke-linejoin="round"
          />
        </svg>
      </span>
      <span class="bar-line" aria-hidden="true"></span>
    </button>

    <div
      class="tool-content-wrapper chat-message-tool-content"
      :class="{ 'is-wide-layout': isWideLayout }"
    >
      <button
        v-if="continuous"
        type="button"
        class="tool-summary chat-message-tool-header chat-message-tool-toggle"
        data-action="toggle-result"
        :aria-expanded="!isCollapsed"
        :disabled="collapseLocked"
        @click="toggleCollapse"
      >
        <Loader2
          v-if="summaryStatus?.tone === 'running'"
          :size="13"
          class="spinning-icon"
          aria-hidden="true"
        />
        <ImageIcon
          v-else-if="resultImages.length"
          :size="13"
          aria-hidden="true"
        />
        <Terminal v-else :size="13" aria-hidden="true" />
        <span v-if="activityHeading" class="summary-title" :title="activityHeading">{{ activityHeading }} ·</span>
        <span class="summary-title" :title="summaryTitle">{{
          summaryTitle
        }}</span>
        <span v-if="summaryMedia" class="summary-media">{{
          summaryMedia
        }}</span>
        <span
          v-if="summaryStatus"
          class="summary-status"
          :class="summaryStatus.tone"
          >{{ summaryStatus.label }}</span
        >
        <ToolDuration
          :calls="toolCalls"
          class="summary-duration"
          title="工具执行总耗时（各工具耗时合计）"
        />
        <ChevronRight :size="13" class="summary-chevron" aria-hidden="true" />
      </button>
      <div v-if="continuous && isCollapsed && errorSummary" class="tool-error-summary">{{ errorSummary }}</div>
      <div
        v-if="continuous && !isCollapsed && !isEditing && resultImages.length"
        class="compact-image-result"
      >
        <ToolResultMedia :media="resultImages" compact />
        <button
          v-if="foldImageDetails"
          type="button"
          class="image-details-toggle chat-message-tool-toggle"
          data-action="toggle-image-details"
          :aria-expanded="imageDetailsOpen"
          @click="imageDetailsOpen = !imageDetailsOpen"
        >
          调用详情
          <ChevronRight :size="12" class="summary-chevron" aria-hidden="true" />
        </button>
      </div>
      <div
        v-if="!continuous || (detailsExpanded && (auditBadge || vcpDisplay))"
        class="tool-header chat-message-tool-header"
        data-action="toggle-result"
        @click="toggleCollapse"
      >
        <div class="header-left">
          <span class="role-badge tool" :class="statusClass">
            <Terminal :size="12" />
            工具
            <template v-if="message.metadata?.vcpResponse?.round">
              · 第 {{ message.metadata.vcpResponse.round }} 轮</template
            >
          </span>
          <span v-if="activityHeading && !continuous" class="tool-name" :title="activityHeading">{{ activityHeading }}</span>
          <span
            v-if="vcpDisplay && vcpDisplay.blocks.length > 1"
            class="tool-name"
            >{{ vcpDisplay.blocks.length }} 轮 ·
            {{ displayToolNames.length }} 次调用</span
          >
          <span v-else-if="displayToolNames.length === 1" class="tool-name">{{
            displayToolNames[0]
          }}</span>
          <span v-else-if="displayToolNames.length > 1" class="tool-name"
            >调用了 {{ displayToolNames.length }} 个工具</span
          >
          <span v-if="vcpDisplay" class="status-indicator" :class="statusClass">
            <Loader2
              v-if="mainStatus === 'executing'"
              :size="12"
              class="spinning-icon"
              aria-hidden="true"
            />
            {{ vcpStatusLabel }}
          </span>
          <span
            v-else-if="summaryStatus"
            class="header-status summary-status"
            :class="summaryStatus.tone"
          >
            <Loader2
              v-if="
                summaryStatus.tone === 'running' || mainStatus === 'arbitrating'
              "
              :size="12"
              class="spinning-icon"
              aria-hidden="true"
            />
            {{ summaryStatus.label }}
          </span>
          <span
            v-if="
              toolCalls.length === 1 &&
              (!dispatchOnly || detailsExpanded) &&
              !message.metadata?.vcpResponse &&
              !resultImages.length &&
              !resultAttachments.length
            "
            class="request-id"
          >
            <Hash :size="10" />
            {{ toolCalls[0].requestId.slice(0, 8) }}
          </span>
          <ToolDuration
            v-if="!continuous"
            :calls="toolCalls"
            class="duration"
            title="工具执行总耗时（各工具耗时合计）"
          >
            <Clock :size="10" />
          </ToolDuration>
          <!-- 放行源徽标（§3.2 审计回溯） -->
          <span
            v-if="
              auditBadge &&
              mainStatus !== 'arbitrating' &&
              (!dispatchOnly || detailsExpanded)
            "
            class="audit-badge"
            :class="`tone-${auditBadge.tone}`"
            data-testid="tool-audit-badge"
            :data-audit-key="auditBadge.key"
          >
            {{ auditBadge.label }}
          </span>
          <span class="time">{{ formattedTime }}</span>
        </div>
      </div>

      <BackgroundTaskDispatchLink
        v-if="hasDispatch(message)"
        :message="message"
        :screenshot-mode="props.screenshotMode"
      />
      <ExternalAgentDispatchLink
        v-if="!props.screenshotMode"
        :result-nodes="sessionDetail?.nodes"
        :receipts="
          toolCalls.map((call) => call.resultMetadata?.externalAgentTask)
        "
      />

      <!-- 编辑模式 -->
      <div v-if="isEditing" class="edit-mode">
        <ChatCodeMirrorEditor
          v-if="!settings.uiPreferences.useNativeTextarea"
          ref="editorRef"
          :value="editingContent"
          placeholder="编辑工具执行结果..."
          height="auto"
          max-height="600px"
          send-key="ctrl+enter"
          :disabled="!!savingEdit || isSessionReadOnly"
          @update:value="(value) => { if (!savingEdit) editingContent = value; }"
          @submit="submitEdit('edit')"
        />
        <ChatTextareaEditor
          v-else
          ref="editorRef"
          :value="editingContent"
          placeholder="编辑工具执行结果..."
          height="auto"
          max-height="600px"
          send-key="ctrl+enter"
          :disabled="!!savingEdit || isSessionReadOnly"
          @update:value="(value) => { if (!savingEdit) editingContent = value; }"
          @submit="submitEdit('edit')"
        />
        <div class="edit-actions">
          <div class="edit-buttons">
            <el-button
              :disabled="!!savingEdit || isSessionReadOnly"
              type="primary"
              size="small"
              @click="submitEdit('edit')"
            >
              保存 (Ctrl+Enter)
            </el-button>
            <el-button
              :disabled="!!savingEdit || isSessionReadOnly"
              size="small"
              @click="submitEdit('branch')"
            >
              保存到分支
            </el-button>
            <el-button :disabled="!!savingEdit" @click="cancelEdit" size="small">取消</el-button>
          </div>
        </div>
      </div>

      <!-- 内容显示区域 -->
      <transition v-else name="tool-collapse" :css="!props.screenshotMode">
        <div
          v-if="detailsExpanded"
          class="tool-body-container chat-message-tool-details"
          :class="{ 'is-wide-layout': isWideLayout }"
        >
          <!-- 多工具列表 -->
          <div
            v-if="!vcpDisplay && toolCalls.length > 1"
            class="tool-calls-list chat-message-tool-list"
          >
            <div
              v-for="(tc, index) in toolCalls"
              :key="tc.requestId"
              class="tool-call-item chat-message-tool-call"
              :data-tool-status="tc.status"
            >
              <button class="item-header call-toggle chat-message-tool-toggle" data-action="toggle-call" type="button" :aria-expanded="!rowCollapsed(index)"
                :disabled="collapseLocked" @click="toggleRow(index)">
                <span class="item-title">
                  <ChevronRight :size="12" class="summary-chevron" />
                  <Terminal :size="12" />
                  <span class="item-name">{{ tc.toolName }}</span>
                  <span class="item-id">#{{ tc.requestId.slice(0, 6) }}</span>
                </span>
                <span class="item-meta">
                  <ToolDuration :calls="[tc]" class="item-duration" />
                  <span class="item-status" :class="`status-${tc.status}`">
                    <Loader2
                      v-if="tc.status === 'executing'"
                      :size="11"
                      class="spinning-icon"
                      aria-hidden="true"
                    />
                    {{ toolStatusLabel(tc.status) }}
                  </span>
                </span>
              </button>
              <div v-if="rowCollapsed(index) && failureReasons[index]" class="tool-error-summary">{{ failureReasons[index] }}</div>
              <template v-if="!rowCollapsed(index)">
              <small v-if="isOldReceipt(tc)">历史回执 · 编辑前的参数</small>
              <div
                v-if="tc.rawArgs || tc.nativeArguments !== undefined"
                class="tool-args-preview mini chat-message-tool-args"
                :data-state="isArgsCollapsed(tc.requestId) ? 'collapsed' : 'expanded'"
                :class="{ 'is-collapsed': isArgsCollapsed(tc.requestId) }"
              >
                <div
                  class="args-header chat-message-tool-args-header"
                  data-action="toggle-arguments"
                  @click="toggleArgsCollapse(tc.requestId)"
                >
                  <div class="args-title">
                    <span class="collapse-arrow">
                      <ChevronRight
                        :size="12"
                        :class="{
                          'is-expanded': !isArgsCollapsed(tc.requestId),
                        }"
                      />
                    </span>
                    {{ recordIds.has(tc.requestId) ? "原始参数" : "参数" }}
                  </div>
                  <button
                    v-if="!props.screenshotMode"
                    class="copy-small-btn chat-message-tool-button"
                    data-action="copy-arguments"
                    @click.stop="handleCopyArgs(tc.rawArgs, tc.nativeArguments)"
                  >
                    复制
                  </button>
                </div>
                <div
                  v-if="!isArgsCollapsed(tc.requestId)"
                  class="args-content-wrapper"
                  @vue:mounted="restore(callKey(tc.requestId), $event.el)"
                  @scroll.passive="remember(callKey(tc.requestId), $event.target as HTMLElement)"
                >
                  <pre v-if="tc.nativeArguments !== undefined && (recordIds.has(tc.requestId) || !parseNativeArguments(tc.nativeArguments))" class="tool-result-text">{{ tc.nativeArguments }}</pre>
                  <div v-else class="args-list">
                    <div
                      v-for="(value, key) in tc.rawArgs"
                      :key="key"
                      class="arg-item"
                    >
                      <span class="arg-key">{{ key }}:</span>
                      <span class="arg-value">{{ formatArgValue(value) }}</span>
                    </div>
                  </div>
                </div>
              </div>
              <div v-if="nativeRows" class="tool-result chat-message-tool-result">
                <div class="result-header">
                  <div class="result-label">执行结果</div>
                  <button
                    v-if="!props.screenshotMode"
                    class="preview-btn chat-message-tool-button"
                    data-action="preview-result"
                    @click="handlePreviewResult(nativeRows[index], tc.toolName)"
                  >
                    <Eye :size="14" />
                    <span>预览渲染</span>
                  </button>
                </div>
                <CodeMirrorSourceViewer
                  v-if="nativeRows[index].length > 100000"
                  class="tool-result-source"
                  :content="nativeRows[index]"
                  :is-expanded="false"
                  :code-font-size="12"
                  :word-wrap-enabled="true"
                  :closed="true"
                />
                <pre v-else class="tool-result-text"
                  @vue:mounted="restore(`result:${tc.requestId}`, $event.el)"
                  @scroll.passive="remember(`result:${tc.requestId}`, $event.target as HTMLElement)">{{ nativeRows[index] }}</pre>
              </div>
              </template>
            </div>
          </div>

          <!-- 单工具参数预览 (始终在顶部) -->
          <template v-else-if="!vcpDisplay && toolCalls.length === 1">
            <small v-if="isOldReceipt(toolCalls[0])">历史回执 · 编辑前的参数</small>
          <div
            v-if="toolCalls[0].rawArgs || toolCalls[0].nativeArguments !== undefined"
            class="tool-args-preview chat-message-tool-args"
            :data-state="isArgsCollapsed(toolCalls[0].requestId) ? 'collapsed' : 'expanded'"
            :class="{ 'is-collapsed': isArgsCollapsed(toolCalls[0].requestId) }"
          >
            <div
              class="args-header chat-message-tool-args-header"
              data-action="toggle-arguments"
              @click="toggleArgsCollapse(toolCalls[0].requestId)"
            >
              <div class="args-title">
                <span class="collapse-arrow">
                  <ChevronRight
                    :size="12"
                    :class="{
                      'is-expanded': !isArgsCollapsed(toolCalls[0].requestId),
                    }"
                  />
                </span>
                {{ recordIds.has(toolCalls[0].requestId) ? "原始参数" : "输入参数" }}
              </div>
              <button
                v-if="!props.screenshotMode"
                class="copy-small-btn chat-message-tool-button"
                data-action="copy-arguments"
                @click.stop="handleCopyArgs(toolCalls[0].rawArgs, toolCalls[0].nativeArguments)"
              >
                复制
              </button>
            </div>
            <div
              v-if="!isArgsCollapsed(toolCalls[0].requestId)"
              class="args-content-wrapper"
              @vue:mounted="restore(callKey(toolCalls[0].requestId), $event.el)"
              @scroll.passive="remember(callKey(toolCalls[0].requestId), $event.target as HTMLElement)"
            >
              <pre v-if="toolCalls[0].nativeArguments !== undefined && (recordIds.has(toolCalls[0].requestId) || !parseNativeArguments(toolCalls[0].nativeArguments))" class="tool-result-text">{{ toolCalls[0].nativeArguments }}</pre>
              <div v-else class="args-list">
                <div
                  v-for="(value, key) in toolCalls[0].rawArgs"
                  :key="key"
                  class="arg-item"
                >
                  <span class="arg-key">{{ key }}:</span>
                  <span class="arg-value">{{ formatArgValue(value) }}</span>
                </div>
              </div>
            </div>
          </div>
          </template>

          <div
            v-if="taskId && asyncTaskStore.errors.has(taskId)"
            class="task-error-message aio-callout aio-callout--danger aio-callout--nested aio-callout--compact"
            role="status"
          >
            {{ asyncTaskStore.errors.get(taskId) }}
            <el-button size="small" @click="asyncTaskStore.readTask(taskId)"
              >重新加载任务</el-button
            >
          </div>
          <template v-if="!props.screenshotMode && !isSessionReadOnly">
            <template v-for="(tc, index) in toolCalls" :key="tc.requestId">
              <button
                v-if="tc.resultMetadata?.shortenedProcessOutput"
                class="preview-btn chat-message-tool-button"
                data-action="preview-result"
                @click="showProcessOutput(tc.resultMetadata.taskId)"
              >
                <Eye :size="14" />
                {{ toolCalls.length > 1 ? `#${index + 1} ` : "" }}查看完整输出
              </button>
            </template>
          </template>
          <!-- 异步任务状态块 -->
          <div v-if="asyncTaskStatus" class="async-task-status-block">
            <!-- 运行中 -->
            <div v-if="asyncTaskStatus.isRunning" class="task-running">
              <div class="task-status-header">
                <Loader2 :size="16" class="spinning-icon" />
                <span class="task-status-text">任务执行中...</span>
              </div>
              <div
                v-if="asyncTaskStatus.progress > 0"
                class="task-progress-bar"
              >
                <div
                  class="progress-fill"
                  :style="{ width: `${asyncTaskStatus.progress}%` }"
                ></div>
                <span class="progress-text"
                  >{{ asyncTaskStatus.progress }}%</span
                >
              </div>
              <div
                v-if="asyncTaskStatus.progressMessage"
                class="task-progress-message aio-callout aio-callout--primary aio-callout--nested aio-callout--compact"
              >
                {{ asyncTaskStatus.progressMessage }}
              </div>
              <div class="task-actions">
                <el-button size="small" @click="handleCancelTask">
                  <XCircle :size="14" />
                  取消任务
                </el-button>
              </div>
            </div>

            <!-- 失败/中断 -->
            <div v-else-if="asyncTaskStatus.isFailed" class="task-failed">
              <div class="task-status-header">
                <AlertCircle :size="16" class="error-icon" />
                <span class="task-status-text">任务执行失败</span>
              </div>
              <div
                v-if="asyncTaskStatus.error"
                class="task-error-message aio-callout aio-callout--danger aio-callout--nested aio-callout--compact"
              >
                {{ asyncTaskStatus.error }}
              </div>
              <p
                class="task-error-message aio-callout aio-callout--danger aio-callout--nested aio-callout--compact"
              >
                可在工具调用工作台选择当前可用的方法重新发起。
              </p>
            </div>

            <!-- 已取消 -->
            <div v-else-if="asyncTaskStatus.isCancelled" class="task-cancelled">
              <div class="task-status-header">
                <XCircle :size="16" class="cancelled-icon" />
                <span class="task-status-text">任务已取消</span>
              </div>
            </div>

            <!-- 已完成 -->
            <div v-else-if="asyncTaskStatus.isCompleted" class="task-completed">
              <div class="task-status-header">
                <Play :size="16" class="success-icon" />
                <span class="task-status-text">任务已完成</span>
              </div>
            </div>
          </div>

          <div v-if="!nativeRows" class="content-display-grid">
            <!-- 原文区域 -->
            <div v-if="showOriginal" class="original-column">
              <div
                class="translation-header"
                v-if="displayMode === 'both' && showTranslation"
              >
                <MessageSquareText :size="14" class="translation-icon" />
                <span class="translation-title">原文</span>
                <button
                  v-if="!props.screenshotMode"
                  class="preview-btn chat-message-tool-button"
                  data-action="preview-result"
                  @click="
                    handlePreviewResult(getDisplayContent(), '原文（执行结果）')
                  "
                  title="预览渲染效果"
                >
                  <Eye :size="14" />
                  <span>预览渲染</span>
                </button>
              </div>
              <div class="tool-result chat-message-tool-result">
                <div class="result-header" v-if="!showTranslation">
                  <div class="result-label">执行结果</div>
                  <div class="result-header-actions">
                    <div
                      v-if="toolCalls.length === 1 && !vcpDisplay"
                      class="status-indicator"
                      :class="`status-${toolCalls[0].status}`"
                    >
                      <Loader2
                        v-if="toolCalls[0].status === 'executing'"
                        :size="11"
                        class="spinning-icon"
                        aria-hidden="true"
                      />
                      {{ toolStatusLabel(toolCalls[0].status) }}
                    </div>
                    <button
                      v-if="!props.screenshotMode"
                      class="preview-btn chat-message-tool-button"
                      data-action="preview-result"
                      @click="
                        handlePreviewResult(getDisplayContent(), '执行结果')
                      "
                      title="预览渲染效果"
                    >
                      <Eye :size="14" />
                      <span>预览渲染</span>
                    </button>
                  </div>
                </div>
                <div v-if="vcpDisplay" class="vcp-result-list">
                  <template
                    v-for="(block, blockIndex) in vcpDisplay.blocks"
                    :key="blockIndex"
                  >
                    <div
                      v-if="vcpDisplay.blocks.length > 1"
                      class="item-header"
                    >
                      <span class="item-name">第 {{ blockIndex + 1 }} 轮</span>
                      <span class="status-indicator"
                        >{{ block.calls.length }} 次调用</span
                      >
                    </div>
                    <div
                      v-for="(result, index) in block.results"
                      :key="index"
                      class="vcp-result-entry"
                    >
                      <div
                        v-if="displayToolNames.length > 1"
                        class="item-header"
                      >
                        <span class="item-name">{{ result.tool_name }}</span>
                        <span
                          class="status-indicator"
                          :class="`status-${result.statusKind}`"
                          >{{ result.statusLabel }}</span
                        >
                      </div>
                      <CodeMirrorSourceViewer
                        v-if="(result.resultContent?.length ?? 0) > 100000"
                        class="tool-result-source"
                        :content="result.resultContent ?? ''"
                        :is-expanded="false"
                        :code-font-size="12"
                        :word-wrap-enabled="true"
                        :closed="block.closed"
                      />
                      <pre v-else class="tool-result-text">{{
                        result.resultContent
                      }}</pre>
                    </div>
                    <div
                      v-for="(item, index) in block.summaryItems"
                      :key="`summary:${index}`"
                      class="item-header"
                    >
                      <span class="item-name">{{ item.toolName }}</span>
                      <span
                        class="status-indicator"
                        :class="`status-${item.status}`"
                        >{{ item.statusLabel }}</span
                      >
                    </div>
                    <template
                      v-if="!block.results.length && !block.summaryItems.length"
                    >
                      <CodeMirrorSourceViewer
                        v-if="block.content.length > 100000"
                        class="tool-result-source"
                        :content="block.content"
                        :is-expanded="false"
                        :code-font-size="12"
                        :word-wrap-enabled="true"
                        :closed="block.closed"
                      />
                      <pre v-else class="tool-result-text">{{
                        block.content
                      }}</pre>
                    </template>
                  </template>
                </div>
                <CodeMirrorSourceViewer
                  v-else-if="displayContent.length > 100000"
                  class="tool-result-source"
                  :content="displayContent"
                  :is-expanded="false"
                  :code-font-size="12"
                  :word-wrap-enabled="true"
                  :closed="!resultIsStreaming"
                />
                <pre v-else class="tool-result-text"
                  @vue:mounted="restore('result', $event.el)"
                  @scroll.passive="remember('result', $event.target as HTMLElement)">{{ displayContent }}</pre>
              </div>
            </div>

            <!-- 译文区域 -->
            <div v-if="showTranslation" class="translation-column">
              <div class="translation-header">
                <div class="translation-header-left">
                  <Languages :size="14" class="translation-icon" />
                  <span class="translation-title">翻译结果</span>
                  <span
                    class="translation-meta"
                    v-if="message.metadata?.translation"
                  >
                    ({{ message.metadata.translation.targetLang }})
                  </span>
                </div>
                <button
                  v-if="!props.screenshotMode"
                  class="preview-btn chat-message-tool-button"
                  data-action="preview-result"
                  @click="
                    handlePreviewResult(
                      isTranslating
                        ? translationContent
                        : message.metadata?.translation?.content || '',
                      '翻译结果'
                    )
                  "
                  title="预览渲染效果"
                >
                  <Eye :size="14" />
                  <span>预览渲染</span>
                </button>
              </div>
              <div class="translation-content">
                <pre class="tool-result-text">{{
                  isTranslating
                    ? translationContent
                    : message.metadata?.translation?.content || ""
                }}</pre>
              </div>
            </div>
          </div>
        </div>
      </transition>

      <template v-if="!isEditing && !isSessionReadOnly">
        <AssetRecoveryReceipt
          v-for="receipt in recoveryReceipts"
          :key="receipt.batch_id"
          :receipt="receipt"
        />
      </template>
      <ToolResultMedia
        v-if="!continuous && resultImages.length && !isEditing"
        :media="resultImages"
      />
      <section
        v-if="!isCollapsed && !isEditing && resultAttachments.length"
        class="tool-attachments"
        aria-label="工具附件"
      >
        <div class="tool-attachments-label">
          <Paperclip :size="14" aria-hidden="true" />
          {{ resultAttachments.length }} 个附件
        </div>
        <ToolResultMedia :media="resultAttachments" compact />
      </section>

      <!-- 折叠时的简短预览 -->
      <div
        v-if="!continuous && isCollapsed && !isEditing && !dispatchOnly"
        class="tool-preview-line chat-message-tool-preview"
        data-action="toggle-result"
        @click="toggleCollapse"
      >
        <div class="preview-content">
          <span class="preview-tool-name" v-if="displayToolNames.length === 1"
            >[{{ displayToolNames[0] }}]</span
          >
          <span
            class="preview-tool-name"
            v-else-if="displayToolNames.length > 1"
            >[{{ displayToolNames.length }} 个工具]</span
          >
          <span class="preview-tool-name" v-else>{{
            message.metadata?.vcpResponse ? "[上游工具]" : "[未知工具]"
          }}</span>
          <span class="preview-text">
            {{ errorSummary || (summaryStatus?.tone === "error" || summaryStatus?.tone === "partial" ? "" : resultPreview) }}
          </span>
        </div>
        <div
          v-if="toolCalls.length > 0 && !vcpDisplay"
          class="preview-status-tag"
          :class="statusClass"
        >
          {{
            summaryStatus?.label ||
            (mainStatus === "partial"
              ? vcpStatusLabel
              : toolStatusLabel(mainStatus))
          }}
        </div>
      </div>

      <!-- 元数据展示 -->
      <div
        v-if="
          (!continuous || !isCollapsed) &&
          ((!hideStatistics && message.metadata?.usage) ||
            message.metadata?.error)
        "
        class="message-meta"
      >
        <div
          v-if="!hideStatistics && message.metadata.usage"
          class="usage-info"
        >
          <span>Token: {{ message.metadata.usage.totalTokens }}</span>
          <span class="usage-detail"
            >(输入: {{ message.metadata.usage.promptTokens }}, 输出:
            {{ message.metadata.usage.completionTokens }})</span
          >
        </div>
        <div v-if="message.metadata.error" class="error-info">
          <AlertCircle :size="14" />
          <span class="error-text">{{ message.metadata.error }}</span>
        </div>
      </div>
      <!-- 悬浮操作栏 (对齐 ChatMessage.vue 逻辑; 截图模式完全不渲染) -->
      <Teleport :to="toolbarTarget ?? 'body'" :disabled="!toolbarTarget">
        <div
          ref="toolbarAnchor"
          class="menubar-wrapper"
          v-if="!isEditing && !props.screenshotMode && !isSessionReadOnly"
          :class="{ 'is-collapsed': isCollapsed && !continuous }"
        >
          <MessageMenubar
            v-if="showToolbar"
            ref="toolbar"
            :compact="compactActions"
            :message="message"
            :siblings="siblings"
            :current-sibling-index="currentSiblingIndex"
            :button-visibility="buttonVisibility"
            :session-detail="props.sessionDetail"
            :session-index="props.sessionIndex"
            @delete="emit('delete')"
            @edit="startEdit"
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
            @translate="handleTranslate"
            @toggle-translation-visible="onToggleTranslationVisible"
            @change-translation-mode="onChangeTranslationMode"
          />
        </div>
      </Teleport>
    </div>
  </div>

  <!-- 预览弹窗 -->
  <BaseDialog
    v-if="previewDialogVisible"
    v-model="previewDialogVisible"
    :title="previewAsSource ? previewDialogLabel : `预览渲染：${previewDialogLabel}`"
    width="90%"
    height="80vh"
    :show-close-button="true"
    :close-on-backdrop-click="true"
  >
    <CodeMirrorSourceViewer
      v-if="previewAsSource"
      :content="previewDialogContent"
      :is-expanded="true"
      :code-font-size="13"
      :word-wrap-enabled="true"
      :closed="true"
    />
    <RichTextRenderer
      v-else
      v-bind="rendererSettingsProps"
      :content="previewDialogContent"
      :regex-rules="processedRules"
      :llm-think-rules="llmThinkRules"
      :style-options="richTextStyleOptions"
      :resolve-asset="resolveAsset"
    />
  </BaseDialog>
</template>

<style scoped>
.tool-call-message {
  position: relative;
  display: flex;
  gap: 12px;
  padding: var(--chat-message-padding, 16px);
  margin: 8px 0;
  border-radius: var(--chat-message-radius, var(--_chat-default-radius, 8px));
  font-size: var(
    --message-font-size,
    v-bind('settings.uiPreferences.fontSize + "px"')
  );
  /* 移除原有的背景和边框样式，移交给 .message-background */
}

/* 独立的边框层：对齐 ChatMessage.vue */
.tool-call-message::after {
  content: "";
  position: absolute;
  inset: 0;
  z-index: 2;
  pointer-events: none;
  border-radius: inherit;
  border: var(--border-width) solid
    var(
      --chat-message-tool-border-color,
      var(--chat-message-border-color, var(--border-color))
    );
  transition: border-color 0.2s;
}

.tool-call-message:hover::after {
  border-color: var(--primary-color);
}

.tool-call-message.is-editing::after {
  border-color: var(--primary-color);
  border-width: 2px;
}

/* 侧边展开 / 收起按钮 */
.tool-bar {
  position: relative;
  z-index: 3;
  display: flex;
  flex-direction: column;
  align-items: center;
  width: 20px;
  flex-shrink: 0;
  padding: 0;
  border: 0;
  border-radius: var(--chat-message-tool-toggle-radius, 4px);
  background: var(--chat-message-tool-toggle-bg, transparent);
  font: inherit;
  color: var(--chat-message-tool-toggle-color, var(--text-color-secondary));
  opacity: 0.6;
  /* 确保侧边栏高度撑满父容器 */
  align-self: stretch;
  cursor: pointer;
  transition: opacity 0.2s;
}

.tool-bar:not(:disabled):hover,
.tool-bar:focus-visible {
  opacity: 1;
}

.tool-bar:focus-visible {
  outline: 2px solid var(--primary-color);
  outline-offset: 3px;
}

.tool-bar:disabled {
  cursor: default;
}

.tool-bar.status-success,
.tool-bar.status-completed {
  color: var(--el-color-success);
}
.tool-bar.status-error,
.tool-bar.status-denied {
  color: var(--el-color-danger);
}
.tool-bar.status-cancelled {
  color: var(--el-color-info);
}
.tool-bar.status-partial,
.tool-bar.status-pending {
  color: var(--el-color-warning);
}
.tool-bar.status-arbitrating {
  color: var(--el-color-warning);
}
.tool-bar.status-executing,
.preview-status-tag.status-executing,
.summary-status.running {
  color: var(--el-color-primary);
}
.tool-bar.status-queued,
.preview-status-tag.status-queued,
.summary-status.queued {
  color: var(--text-color-light);
}

.bar-line {
  flex: 1;
  width: 2px;
  background-color: var(--chat-message-tool-rail-color, currentColor);
  opacity: 0.2;
  border-radius: 1px;
}

.bar-icon {
  position: sticky;
  top: 16px; /* 随着消息内容滚动时，图标保持在顶部可见区域 */
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 6px 0;
  transition: transform 0.2s;
  background-color: transparent;
  z-index: 4;
}

.bar-triangle {
  display: block;
  flex-shrink: 0;
  transition: transform 0.2s;
}

.bar-triangle-top,
.tool-bar.is-collapsed .bar-triangle-bottom {
  transform: rotate(180deg);
}

.tool-bar.is-collapsed .bar-triangle-top {
  transform: rotate(0deg);
}

@media (prefers-reduced-motion: reduce) {
  .bar-icon,
  .bar-triangle {
    transition: none;
  }
}

@keyframes spin {
  from {
    transform: rotate(0deg);
  }
  to {
    transform: rotate(360deg);
  }
}

.tool-bar:not(:disabled):hover .bar-icon {
  transform: scale(1.2);
}

/* 内容区域 */
.tool-content-wrapper {
  position: relative;
  z-index: 3;
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: var(--chat-message-tool-content-gap, 10px);
  min-width: 0;
}

.tool-call-message.compact-tool {
  margin-block: 0;
}
.compact-tool::after {
  display: none;
}
.compact-tool .tool-content-wrapper {
  gap: var(--chat-message-tool-content-gap, 0);
}
.tool-summary {
  display: inline-flex;
  align-items: center;
  align-self: flex-start;
  gap: 6px;
  max-width: 100%;
  min-height: 24px;
  padding: var(--chat-message-tool-toggle-padding, 2px 0);
  border: var(--chat-message-tool-toggle-border, 0);
  border-radius: var(--chat-message-tool-toggle-radius, 3px);
  background: var(--chat-message-tool-toggle-bg, transparent);
  color: var(--chat-message-tool-toggle-color, var(--text-color-light));
  font: inherit;
  font-size: 12.5px;
  line-height: 1.4;
  text-align: start;
  cursor: pointer;
}
.tool-summary:hover,
.tool-summary:focus-visible {
  color: var(--chat-message-tool-toggle-hover-color, var(--text-color));
}
.tool-summary:focus-visible {
  outline: 2px solid var(--primary-color);
  outline-offset: 2px;
}
.tool-summary > svg,
.summary-status {
  flex: none;
}
.summary-chevron {
  opacity: 0.72;
  transition: transform 0.16s ease;
}
.summary-title,
.summary-media {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.summary-media,
.summary-duration,
.summary-status {
  font-size: 0.92em;
}
.summary-duration {
  color: var(--text-color-tertiary);
}
.summary-status.error {
  color: var(--el-color-danger);
}
.summary-status.partial,
.status-indicator.status-partial,
.summary-status.pending {
  color: var(--el-color-warning);
}
.call-toggle[aria-expanded="true"] .summary-chevron,
[aria-expanded="true"] > .summary-chevron {
  transform: rotate(90deg);
}
.compact-tool
  :is(
    .tool-header,
    .tool-body-container,
    .tool-attachments,
    .compact-image-result
  ) {
  margin: 0 0 0 6px;
  padding: 4px 0 6px 12px;
  border-inline-start: 1px solid
    color-mix(in srgb, var(--text-color) 16%, transparent);
}
.compact-tool .header-left {
  flex-wrap: wrap;
}
.compact-tool .role-badge.tool {
  display: none;
}
.image-details-toggle {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 3px 0;
  margin-top: 3px;
  background: transparent;
  border: 0;
  color: var(--text-color-light);
  font: inherit;
  font-size: 0.8em;
  cursor: pointer;
}
.image-details-toggle:hover,
.image-details-toggle:focus-visible {
  color: var(--text-color);
}
.compact-tool .tool-body-container {
  gap: 8px;
}
.compact-tool .tool-result-text {
  padding: var(--chat-message-tool-result-padding, 4px 0);
  background: var(--chat-message-tool-result-bg, transparent);
  border: var(--chat-message-tool-result-border, 0);
}
.compact-tool .tool-images {
  margin-block: 0;
}

.tool-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  cursor: pointer;
  user-select: none;
  min-height: 24px;
}

.header-left {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.role-badge.tool {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  font-weight: 700;
  padding: 2px 8px;
  border-radius: 6px;
  background-color: var(--card-bg);
  border: var(--border-width) solid var(--border-color);
  color: var(--text-color-secondary);
}

.role-badge.tool.status-success {
  background-color: color-mix(
    in srgb,
    var(--el-color-success) 10%,
    var(--card-bg)
  );
  color: var(--el-color-success);
  border-color: color-mix(
    in srgb,
    var(--el-color-success) 30%,
    var(--border-color)
  );
}

.role-badge.tool.status-error,
.role-badge.tool.status-denied {
  background-color: color-mix(
    in srgb,
    var(--el-color-danger) 10%,
    var(--card-bg)
  );
  color: var(--el-color-danger);
  border-color: color-mix(
    in srgb,
    var(--el-color-danger) 30%,
    var(--border-color)
  );
}

.role-badge.tool.status-cancelled {
  background-color: color-mix(
    in srgb,
    var(--el-color-info) 10%,
    var(--card-bg)
  );
  color: var(--el-color-info);
  border-color: color-mix(
    in srgb,
    var(--el-color-info) 30%,
    var(--border-color)
  );
}

.role-badge.tool.status-partial,
.role-badge.tool.status-pending {
  background-color: color-mix(
    in srgb,
    var(--el-color-warning) 10%,
    var(--card-bg)
  );
  color: var(--el-color-warning);
  border-color: color-mix(
    in srgb,
    var(--el-color-warning) 30%,
    var(--border-color)
  );
}

/* 放行源徽标（§3.2）：小型 Badge，不使用粗边线 */
.audit-badge {
  font-size: 10px;
  font-weight: 600;
  padding: 1px 7px;
  border-radius: 4px;
  white-space: nowrap;
  border: var(--border-width) solid transparent;
}

.audit-badge.tone-success {
  background-color: color-mix(
    in srgb,
    var(--el-color-success) 12%,
    var(--card-bg)
  );
  color: var(--el-color-success);
  border-color: color-mix(
    in srgb,
    var(--el-color-success) 25%,
    var(--border-color)
  );
}

.audit-badge.tone-danger {
  background-color: color-mix(
    in srgb,
    var(--el-color-danger) 12%,
    var(--card-bg)
  );
  color: var(--el-color-danger);
  border-color: color-mix(
    in srgb,
    var(--el-color-danger) 25%,
    var(--border-color)
  );
}

.audit-badge.tone-warning {
  background-color: color-mix(
    in srgb,
    var(--el-color-warning) 12%,
    var(--card-bg)
  );
  color: var(--el-color-warning);
  border-color: color-mix(
    in srgb,
    var(--el-color-warning) 25%,
    var(--border-color)
  );
}

.audit-badge.tone-primary {
  background-color: color-mix(
    in srgb,
    var(--el-color-primary) 10%,
    var(--card-bg)
  );
  color: var(--el-color-primary);
  border-color: color-mix(
    in srgb,
    var(--el-color-primary) 25%,
    var(--border-color)
  );
}

.header-status {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  white-space: nowrap;
}

.header-status.pending .spinning-icon {
  color: inherit;
  animation: spin 1.2s linear infinite;
}

.tool-name {
  font-weight: 600;
  color: var(--text-color-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.request-id {
  font-family: var(--font-family-mono);
  font-size: 11px;
  color: var(--text-color-light);
  display: flex;
  align-items: center;
  gap: 2px;
  opacity: 0.8;
}

.duration {
  font-size: 11px;
  color: var(--text-color-tertiary);
  display: flex;
  align-items: center;
  gap: 2px;
}

.time {
  font-size: 11px;
  color: var(--text-color-light);
  white-space: nowrap;
}

/* 编辑模式 */
.edit-mode {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 12px;
  background: var(--card-bg);
  border-radius: 8px;
  border: var(--border-width) solid var(--border-color);
}

.edit-actions {
  display: flex;
  justify-content: flex-end;
}

.edit-buttons {
  display: flex;
  gap: 8px;
}

/* 内容显示网格 */
.tool-body-container {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.content-display-grid {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.is-wide-layout .content-display-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 24px;
}

/* 多工具列表 */
.tool-calls-list {
  display: flex;
  flex-direction: column;
  gap: var(--chat-message-tool-list-gap, 12px);
  padding: var(--chat-message-tool-list-padding, 12px);
  background-color: var(--chat-message-tool-list-bg, var(--input-bg));
  border-radius: var(--chat-message-tool-list-radius, 8px);
  border: var(
    --chat-message-tool-list-border,
    var(--border-width) solid var(--border-color)
  );
}

.tool-call-item {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-bottom: 12px;
  border-bottom: var(--border-width) solid var(--border-color);
}

.tool-call-item:last-child {
  padding-bottom: 0;
  border-bottom: none;
}

.call-toggle {
  width: 100%;
  padding: 2px 0;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;
}
.call-toggle:hover .item-title { color: var(--primary-color); }
.tool-error-summary {
  color: var(--warning-color);
  font-size: 12px;
  overflow-wrap: anywhere;
}
.item-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.item-title {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--text-color-primary);
}

.item-name {
  font-weight: 700;
  font-size: 13px;
}

.item-id {
  font-family: var(--font-family-mono);
  font-size: 11px;
  color: var(--text-color-light);
  opacity: 0.7;
}

.item-meta {
  display: flex;
  align-items: center;
  gap: 8px;
}

.item-duration {
  font-size: 11px;
  color: var(--text-color-tertiary);
}

.item-status {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  white-space: nowrap;
  font-size: 10px;
  font-weight: 800;
  padding: 1px 6px;
  border-radius: 4px;
  text-transform: uppercase;
}

.item-status.status-success,
.item-status.status-completed {
  background: color-mix(in srgb, var(--el-color-success) 15%, transparent);
  color: var(--el-color-success);
}

.item-status.status-error,
.item-status.status-denied {
  background: color-mix(in srgb, var(--el-color-danger) 15%, transparent);
  color: var(--el-color-danger);
}

.item-status.status-awaiting_approval {
  background: color-mix(in srgb, var(--el-color-warning) 15%, transparent);
  color: var(--el-color-warning);
}

.item-status.status-executing,
.status-indicator.status-executing {
  background: color-mix(in srgb, var(--el-color-primary) 15%, transparent);
  color: var(--el-color-primary);
}

.item-status.status-pending,
.item-status.status-cancelled {
  color: var(--text-color-light);
}

/* 参数展示 */
.tool-args-preview {
  padding: var(--chat-message-tool-args-padding, 10px);
  background-color: var(--chat-message-tool-args-bg, var(--input-bg));
  border: var(
    --chat-message-tool-args-border,
    var(--border-width) solid var(--border-color)
  );
  border-radius: var(--chat-message-tool-args-radius, 8px);
}

.tool-args-preview.mini {
  padding: var(--chat-message-tool-args-padding, 8px);
  background-color: var(--chat-message-tool-args-bg, var(--card-bg));
}

.args-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 8px;
  cursor: pointer;
  user-select: none;
}

.args-title {
  font-size: 11px;
  color: var(--text-color-tertiary);
  text-transform: uppercase;
  letter-spacing: 0.1em;
  font-weight: 700;
  display: flex;
  align-items: center;
  gap: 4px;
}

.collapse-arrow {
  display: flex;
  align-items: center;
  color: var(--text-color-tertiary);
  transition: transform 0.2s ease;
}

.collapse-arrow .is-expanded {
  transform: rotate(90deg);
}

.copy-small-btn {
  font-size: 10px;
  padding: var(--chat-message-tool-button-padding, 2px 8px);
  border-radius: var(--chat-message-tool-button-radius, 4px);
  border: var(
    --chat-message-tool-button-border,
    var(--border-width) solid var(--border-color)
  );
  background: var(--chat-message-tool-button-bg, var(--card-bg));
  color: var(--chat-message-tool-button-color, var(--text-color-secondary));
  cursor: pointer;
}

.args-content-wrapper > .tool-result-text { max-height: none; }
.args-content-wrapper {
  max-height: 250px;
  overflow-y: auto;
}

.mini .args-content-wrapper > .tool-result-text { max-height: none; }
.args-content-wrapper {
  max-height: 150px;
}

.args-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.arg-item {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  font-size: 12px;
  line-height: 1.6;
}

.arg-key {
  font-family: var(--font-family-mono);
  color: var(--text-color-tertiary);
  font-weight: 600;
  min-width: 80px;
  text-align: right;
  flex-shrink: 0;
  opacity: 0.8;
}

.arg-value {
  color: var(--text-color-secondary);
  word-break: break-all;
  white-space: pre-wrap;
  flex-grow: 1;
}

.tool-args-preview.is-collapsed {
  max-height: 32px;
  overflow: hidden;
}

.tool-args-preview.is-collapsed .args-header {
  margin-bottom: 0;
}

/* 结果展示 */
.tool-result {
  display: flex;
  flex-direction: column;
  gap: var(--chat-message-tool-result-gap, 8px);
}

.result-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.result-label {
  font-size: 11px;
  color: var(--text-color-tertiary);
  text-transform: uppercase;
  font-weight: 700;
}

.result-header-actions {
  display: flex;
  align-items: center;
  gap: 10px;
}

.status-indicator {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 10px;
  font-weight: 800;
  padding: 2px 6px;
  border-radius: 4px;
}

.status-indicator.status-success {
  background: color-mix(in srgb, var(--el-color-success) 15%, transparent);
  color: var(--el-color-success);
}
.status-indicator.status-error {
  background: color-mix(in srgb, var(--el-color-danger) 15%, transparent);
  color: var(--el-color-danger);
}

.vcp-result-list,
.vcp-result-entry {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

/* 纯文本结果展示 */
.tool-result-text {
  margin: 0;
  padding: var(--chat-message-tool-result-padding, 12px);
  background-color: var(--chat-message-tool-result-bg, var(--input-bg));
  border: var(
    --chat-message-tool-result-border,
    var(--border-width) solid var(--border-color)
  );
  border-radius: var(--chat-message-tool-result-radius, 6px);
  font-family: var(--font-family-mono);
  font-size: 12px;
  line-height: 1.6;
  color: var(--chat-message-tool-result-color, var(--text-color-secondary));
  white-space: pre-wrap;
  word-break: break-all;
  overflow-x: auto;
  max-height: 400px;
  overflow-y: auto;
}

.tool-result-source {
  max-height: 400px;
  border: var(
    --chat-message-tool-result-border,
    var(--border-width) solid var(--border-color)
  );
  background: var(--chat-message-tool-result-bg, var(--input-bg));
}

/* 预览按钮 */
.preview-btn {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: var(--chat-message-tool-button-padding, 4px 10px);
  font-size: 12px;
  border: var(
    --chat-message-tool-button-border,
    var(--border-width) solid var(--border-color)
  );
  border-radius: var(--chat-message-tool-button-radius, 5px);
  background: var(--chat-message-tool-button-bg, var(--card-bg));
  color: var(--chat-message-tool-button-color, var(--text-color-secondary));
  cursor: pointer;
  transition: all 0.2s ease;
  white-space: nowrap;
}

.preview-btn:hover {
  border-color: var(--primary-color);
  color: var(--primary-color);
  background: color-mix(in srgb, var(--primary-color) 8%, var(--card-bg));
}

/* 翻译样式 */
.translation-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 6px;
  margin-bottom: 10px;
  font-size: 12px;
  color: var(--text-color-light);
}

.translation-header-left {
  display: flex;
  align-items: center;
  gap: 6px;
}

.translation-title {
  font-weight: 600;
}

.translation-column {
  padding: 12px;
  background-color: color-mix(in srgb, var(--bg-color-soft) 40%, transparent);
  border-radius: 8px;
  border: 1px dashed var(--border-color);
}

.is-wide-layout .original-column {
  padding-right: 16px;
  border-right: 1px dashed var(--border-color);
}

/* 悬停或键盘聚焦时显示操作栏；弹层打开期间保持可见。 */
.tool-call-message:hover .menubar-wrapper,
.tool-call-message:has(:focus-visible) .menubar-wrapper,
.tool-call-message:has(.message-menubar.has-open-popover) .menubar-wrapper {
  opacity: 1;
}

.menubar-wrapper {
  position: sticky;
  /* 抵消列表底部留白，让吸附位置以可视区底边为准。 */
  bottom: calc(12px - var(--message-list-bottom-space, 0px));
  display: flex;
  justify-content: flex-end;
  align-items: flex-end;
  height: 0;
  z-index: 10;
  padding-right: 12px;

  opacity: 0;
  transition:
    opacity 0.2s ease,
    transform 0.2s ease;
  pointer-events: none; /* 避免透明层阻挡点击 */
}

.menubar-wrapper.is-collapsed {
  position: absolute;
  height: auto;
  top: 0;
  right: 0;
  bottom: auto;
  margin-top: -8px;
}

.menubar-wrapper > * {
  pointer-events: none;
}

.tool-call-message:hover .menubar-wrapper > *,
.tool-call-message:has(:focus-visible) .menubar-wrapper > *,
.tool-call-message:has(.message-menubar.has-open-popover) .menubar-wrapper > *,
.tool-call-message:hover .menubar-wrapper::before,
.tool-call-message:has(:focus-visible) .menubar-wrapper::before {
  pointer-events: auto;
}

/* 预览线 */
.tool-attachments {
  margin-block: 10px;
}

.tool-attachments-label {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--el-text-color-secondary);
  font-size: var(--el-font-size-small);
}

.tool-preview-line {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  font-size: 12px;
  color: var(--text-color-secondary);
  cursor: pointer;
  padding: var(--chat-message-tool-preview-padding, 8px 14px);
  background-color: var(--chat-message-tool-preview-bg, var(--input-bg));
  border-radius: var(--chat-message-tool-preview-radius, 8px);
  border: var(
    --chat-message-tool-preview-border,
    1px solid var(--border-color)
  );
  opacity: 0.8;
  transition: all 0.2s ease;
}

.tool-preview-line:hover {
  opacity: 1;
  background: var(--hover-bg);
  border-color: var(--primary-color);
}

.preview-content {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1;
}

.preview-tool-name {
  font-weight: 700;
  color: var(--text-color-primary);
  white-space: nowrap;
}

.preview-text {
  font-family: var(--font-family-mono);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  opacity: 0.7;
}

.preview-status-tag {
  font-size: 10px;
  font-weight: 800;
  padding: 1px 6px;
  border-radius: 4px;
  text-transform: uppercase;
  letter-spacing: 0.05em;
}

.preview-status-tag.status-success {
  background: color-mix(in srgb, var(--el-color-success) 15%, transparent);
  color: var(--el-color-success);
}
.preview-status-tag.status-error {
  background: color-mix(in srgb, var(--el-color-danger) 15%, transparent);
  color: var(--el-color-danger);
}
.preview-status-tag.status-cancelled {
  background: color-mix(in srgb, var(--el-color-info) 15%, transparent);
  color: var(--el-color-info);
}

.preview-status-tag.status-partial,
.preview-status-tag.status-pending {
  background: color-mix(in srgb, var(--el-color-warning) 15%, transparent);
  color: var(--el-color-warning);
}

/* 元数据 */
.message-meta {
  margin-top: 10px;
  padding-top: 8px;
  border-top: var(--border-width) solid var(--border-color);
  font-size: 11px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.usage-info {
  color: var(--text-color-light);
}
.usage-detail {
  margin-left: 8px;
  opacity: 0.6;
}

.error-info {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--el-color-danger);
}

/* 动画 */
.tool-collapse-enter-active,
.tool-collapse-leave-active {
  transition: all 0.3s cubic-bezier(0.4, 0, 0.2, 1);
  max-height: 2000px;
  overflow: hidden;
}
.tool-collapse-enter-from,
.tool-collapse-leave-to {
  max-height: 0;
  opacity: 0;
  transform: translateY(-10px);
}

.is-disabled {
  opacity: 0.5;
  filter: grayscale(0.5);
}

/* 异步任务状态块 */
.async-task-status-block {
  margin-bottom: 16px;
  padding: 12px;
  border-radius: 8px;
  border: var(--border-width) solid var(--border-color);
  background-color: var(--input-bg);
}

.task-status-header {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
  font-weight: 600;
  font-size: 13px;
}

.task-status-text {
  color: var(--text-color-primary);
}

/* 运行中状态 */
.task-running {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.spinning-icon {
  color: var(--el-color-primary);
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

.task-progress-bar {
  position: relative;
  height: 24px;
  background-color: var(--card-bg);
  border-radius: 4px;
  overflow: hidden;
  border: var(--border-width) solid var(--border-color);
}

.progress-fill {
  position: absolute;
  left: 0;
  top: 0;
  height: 100%;
  background: linear-gradient(
    90deg,
    var(--el-color-primary),
    var(--el-color-primary-light-3)
  );
  transition: width 0.3s ease;
}

.progress-text {
  position: absolute;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
  font-size: 11px;
  font-weight: 700;
  color: var(--text-color-primary);
  z-index: 1;
  text-shadow: 0 0 2px var(--card-bg);
}

.task-progress-message {
  font-size: 12px;
}

/* 失败状态 */
.task-failed {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.error-icon {
  color: var(--el-color-danger);
}

.task-error-message {
  font-size: 12px;

  font-family: var(--font-family-mono);
}

/* 取消状态 */
.task-cancelled {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.cancelled-icon {
  color: var(--el-color-warning);
}

/* 完成状态 */
.task-completed {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.success-icon {
  color: var(--el-color-success);
}

/* 任务操作按钮 */
.task-actions {
  display: flex;
  gap: 8px;
  justify-content: flex-end;
}

.task-actions .el-button {
  display: flex;
  align-items: center;
  gap: 4px;
}
</style>
