<!-- Copyright 2026 miaotouy(Github@miaotouy) -->
<!-- SPDX-License-Identifier: Apache-2.0 -->
<script lang="ts">
const drafts = new Map<string, string>();
const sendOperations = new Map<
  string,
  { message: string; id: string; afterStopping?: string }
>();
</script>

<script setup lang="ts">
import {
  computed,
  nextTick,
  onDeactivated,
  onMounted,
  onUnmounted,
  reactive,
  ref,
  shallowRef,
  watch,
} from "vue";
import { useRoute, useRouter } from "vue-router";
import {
  useElementSize,
  useResizeObserver,
  useTextareaAutosize,
} from "@vueuse/core";
import {
  ArrowLeft,
  CornerDownRight,
  Folder,
  ExternalLink,
  FolderOpen,
  PanelLeft,
  PanelRight,
  Plus,
  RefreshCw,
  Send,
  ShieldCheck,
  Square,
  X,
} from "lucide-vue-next";
import { ElMessageBox } from "element-plus";
import BaseDialog from "@/components/common/BaseDialog.vue";
import { useResizable } from "@/composables/useResizable";
import { open as openDialog } from "@/platform/native/dialog";
import { writeClipboardText } from "@/platform/modules/clipboard";
import { openExternalUrl } from "@/platform/modules/opener";
import { backendAgentsClient } from "@/services/backend-agents-client";
import { approvalSettingsClient } from "@/services/backend-approval-settings-client";
import { backendSessionsClient } from "@/services/backend-sessions-client";
import { callExternalAgent } from "@/services/backend-external-agents-client";
import type {
  ExternalAgentAnswers,
  ExternalAgentEvent,
  ExternalAgentLink,
  ExternalAgentQuestion,
  ExternalAgentReceipt,
  ExternalAgentRuntimeKind,
  ExternalAgentSession,
  ExternalApproval,
  ExternalApprovalDetails,
  ExternalApprovalSettings,
  ExternalNativeState,
} from "@/shared/runtime/external-agents";
import ExternalAgentQuestionForm from "./ExternalAgentQuestionForm.vue";
import ExternalAgentTimelineEvent from "./ExternalAgentTimelineEvent.vue";
import {
  canChangeExternalQueue,
  DEFAULT_EXTERNAL_APPROVAL_SETTINGS,
  externalAgentCapabilities,
  externalAgentRuntimeName,
} from "@/shared/runtime/external-agents";

const route = useRoute();
const router = useRouter();
const links = ref<ExternalAgentLink[]>([]);
const selection = ref("");
const projectFilter = ref("");
const workbench = ref<HTMLElement>();
const { width } = useElementSize(workbench);
const navigationPreference = ref<boolean>();
const compactNavigation = computed(() => width.value > 0 && width.value < 760);
const navigation = computed(
  () => navigationPreference.value ?? !compactNavigation.value
);
const detailsOpen = ref(false);
const overlayDetails = computed(
  () => width.value < (navigation.value ? 980 : 720)
);
const navigationToggle = ref<HTMLButtonElement>();
const detailsToggle = ref<HTMLButtonElement>();
const focusRequested = ref(false);
const overlayOpen = computed(() =>
  compactNavigation.value && navigation.value
    ? "navigation"
    : overlayDetails.value && detailsOpen.value
      ? "details"
      : undefined
);
const detailsClose = ref<HTMLButtonElement>();
const navigator = ref<HTMLElement>();
const navWidth = ref(240);
const detailWidth = ref(278);
const navMin = 176;
const detailMin = 216;
const navLimit = 300;
const detailLimit = 360;
const detailMax = computed(() =>
  Math.max(
    detailMin,
    Math.min(
      detailLimit,
      width.value -
        (navigation.value ? Math.min(navWidth.value, navLimit) : 0) -
        440
    )
  )
);
const shownDetailWidth = computed(() =>
  Math.min(detailWidth.value, detailMax.value)
);
const { startResize: startNavigationResize, isResizing: resizingNavigation } =
  useResizable({
    size: navWidth,
    minSize: navMin,
    maxSize: navLimit,
    direction: "left",
  });
const { startResize: startDetailsResize, isResizing: resizingDetails } =
  useResizable({
    size: detailWidth,
    minSize: detailMin,
    maxSize: detailLimit,
    direction: "right",
  });
watch(resizingDetails, (resizing) => {
  if (!resizing) detailWidth.value = shownDetailWidth.value;
});
const error = ref("");
const observationErrors = ref<Record<string, string>>({});
const observationError = computed(
  () => observationErrors.value[selection.value] ?? ""
);
const loadedLinks = ref<Record<string, boolean>>({});
const dialogError = ref("");
const timelines = ref<Record<string, ExternalAgentEvent[]>>({});
const receipts = ref<Record<string, ExternalAgentReceipt[]>>({});
const nativeStates = ref<Record<string, ExternalNativeState>>({});
const terminalResumeCommands = ref<Record<string, string | undefined>>({});
const codexControl = ref<Record<string, boolean>>({});
const codexActiveTurns = ref<Record<string, string | null | undefined>>({});
const approvals = ref<Record<string, ExternalApproval[]>>({});
const approvalDetails = shallowRef<{
  linkId: string;
  approval: ExternalApproval;
  details?: ExternalApprovalDetails;
  error?: string;
}>();
const approvalDetailsPending = computed(() => {
  const request = approvalDetails.value;
  return (
    !!request &&
    request.linkId === selection.value &&
    approvals.value[request.linkId]?.some(
      (item) => item.id === request.approval.id
    ) === true
  );
});
watch(approvalDetailsPending, (pending) => {
  if (!pending) approvalDetails.value = undefined;
});
onDeactivated(() => {
  approvalDetails.value = undefined;
});
const questions = ref<Record<string, ExternalAgentQuestion[]>>({});
const previews = ref<
  Record<string, { taskId?: string; text: string } | undefined>
>({});
const cursors = new Map<string, number>();
const unread = ref<Record<string, number>>({});
const timeline = ref<HTMLElement>();
const timelineContent = ref<HTMLElement>();
let followingTimeline = true;
useResizeObserver(timelineContent, () => {
  if (followingTimeline && !focusRequested.value) scrollEnd();
});
const approvalsPanel = ref<HTMLElement>();
const questionsPanel = ref<HTMLElement>();
const receiptsPanel = ref<HTMLElement>();
const answeringLinks = reactive(new Set<string>());
const draft = ref("");
const { textarea } = useTextareaAutosize({ input: draft });
const sending = ref("");
const mode = ref<"link" | "approval" | "">("");
const dialogOpen = computed({
  get: () => !!mode.value,
  set: (open) => {
    if (!open) mode.value = "";
  },
});
const project = ref("");
const projectPath = ref("");
const projectReady = computed(
  () => !!project.value && projectPath.value === project.value
);
const candidates = ref<ExternalAgentSession[]>([]);
const canCreateCodex = ref(false);
const sessionMode = ref<"link" | "create">("link");
const candidate = ref("");
const lookupId = ref("");
const executor = ref("Codex Desktop");
const runtime = ref<ExternalAgentRuntimeKind>("codex");
const conversations = ref<Array<{ id: string; name: string }>>([]);
const agents = ref<Array<{ id: string; name: string }>>([]);
const permissionChat = ref("");
const permissionAgent = ref("");
const approvalPolicy = ref<ExternalApprovalSettings>({
  ...DEFAULT_EXTERNAL_APPROVAL_SETTINGS,
});
const approvalEngine = ref<"jev" | "llm">();
const thresholds = [
  { key: "autoRiskThreshold", label: "允许风险上限" },
  { key: "denyRiskThreshold", label: "拒绝风险下限" },
  { key: "intentThreshold", label: "意图匹配下限" },
  { key: "confidenceThreshold", label: "置信度下限" },
] as const;
const savingPolicy = ref(false);
const decidingLinks = reactive(new Set<string>());
const loadingDialog = ref(false);
const opening = ref(false);
const stopping = ref("");
const editing = ref("");
const notice = ref("");
const watching = new Set<string>();
let timer: ReturnType<typeof setInterval>;
let disposed = false;

const selected = computed(() =>
  links.value.find((item) => item.id === selection.value)
);
const capabilities = computed(() =>
  externalAgentCapabilities(selected.value?.runtime)
);
const terminalResumeCommand = computed(
  () => terminalResumeCommands.value[selection.value]
);
const attachCommand = computed(() => {
  if (capabilities.value.native !== "attach") return;
  const nativeId = selected.value?.session.nativeId;
  return nativeId && /^[a-f0-9]{8}$/i.test(nativeId)
    ? `claude attach ${nativeId}`
    : undefined;
});
const codexSessionId = computed(() => {
  if (capabilities.value.native !== "codex") return;
  const id = selected.value?.session.id;
  return id && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)
    ? id
    : undefined;
});
const nativeActionLabel = computed(() => {
  switch (capabilities.value.native) {
    case "codex":
      return codexSessionId.value ? "打开 Codex" : undefined;
    case "attach":
      return attachCommand.value ? "复制接管命令" : undefined;
    case "resume":
      return terminalResumeCommand.value && "复制 AGY 续聊命令";
  }
  return undefined;
});
const sessionCapability = computed(
  () => externalAgentCapabilities(runtime.value).session
);
const canChooseSessionMode = computed(
  () => sessionCapability.value === "create-or-discover" || canCreateCodex.value
);
const newSession = computed(
  () =>
    sessionCapability.value === "create" ||
    (canChooseSessionMode.value && sessionMode.value === "create")
);
const localQueue = computed(
  () => capabilities.value.nextMessage === "local-queue"
);
const canSend = computed(
  () => !!selected.value && capabilities.value.nextMessage !== "terminal"
);
const queueLabel = computed(() => {
  if (capabilities.value.nextMessage === "local-queue") return "AIO 队列";
  if (capabilities.value.nextMessage === "codex-queue") return "Codex 队列";
  return "原生终端";
});
const selectedLinkLoaded = computed(
  () => loadedLinks.value[selection.value] ?? false
);
const nativeCanStop = computed(
  () =>
    capabilities.value.stop === "session" &&
    ["working", "waiting"].includes(nativeStates.value[selection.value])
);
const runtimeLabels: Record<ExternalAgentRuntimeKind, string> = {
  codex: "Codex Desktop",
  "claude-managed": "Claude Code · 文本",
  "claude-background": "Claude Code · 原生后台",
  "claude-acp": "Claude Code · ACP",
  "agy-acp": "Antigravity · ACP",
  "dsh-acp": "DSH · ACP",
};
function sessionRuntimeLabel(link: ExternalAgentLink) {
  const runtime = runtimeLabels[link.runtime ?? "codex"];
  const executor = link.executor;
  return executor === runtime ||
    executor === externalAgentRuntimeName(link.runtime)
    ? runtime
    : `${runtime} / ${executor}`;
}
const projects = computed(() => [
  ...new Set(links.value.map((item) => item.project)),
]);
const visibleLinks = computed(() =>
  links.value.filter(
    (item) => !projectFilter.value || item.project === projectFilter.value
  )
);
const projectGroups = computed(() => {
  const groups = new Map<string, ExternalAgentLink[]>();
  for (const link of visibleLinks.value) {
    const group = groups.get(link.project);
    if (group) group.push(link);
    else groups.set(link.project, [link]);
  }
  return groups;
});
const events = computed(() => timelines.value[selection.value] ?? []);
const visiblePreview = computed(() => {
  const preview = previews.value[selection.value];
  if (
    preview?.taskId &&
    events.value.some(
      (event) => event.taskId === preview.taskId && event.kind === "assistant"
    )
  )
    return;
  return preview;
});
const activeCodexTurn = computed(() => {
  const linkId = selection.value;
  if (!linkId || observationError.value || !codexControl.value[linkId]) return;
  const active = codexActiveTurns.value[linkId];
  return typeof active === "string" && active ? active : undefined;
});
const timelineEvents = computed(() => {
  const replies = new Map<string, string>();
  return events.value.map((event) => {
    if (event.kind === "assistant" && event.turnId)
      replies.set(event.turnId, event.text);
    if (
      event.kind === "start" ||
      (event.kind === "end" &&
        (event.text === "本轮已结束" ||
          (event.turnId && replies.get(event.turnId) === event.text)))
    )
      return { ...event, text: "" };
    return event;
  });
});
const messages = computed(() => receipts.value[selection.value] ?? []);
const activeManagedTurn = computed(() =>
  localQueue.value && capabilities.value.stop === "turn"
    ? messages.value.find((item) =>
        ["running", "awaiting_approval", "awaiting_input"].includes(item.status)
      )
    : undefined
);
const interruptibleTurn = computed(
  () => activeCodexTurn.value ?? activeManagedTurn.value?.taskId
);
const timelineTurns = computed(() => {
  const turns: ExternalAgentEvent[][] = [];
  for (const event of timelineEvents.value) {
    const previous = turns[turns.length - 1];
    if (
      previous &&
      ((event.turnId && previous[0].turnId === event.turnId) ||
        (previous[0].origin === "native" && event.kind !== "user"))
    )
      previous.push(event);
    else turns.push([event]);
  }
  return turns.map((turn) => {
    const hasUser = turn.some((event) => event.kind === "user");
    const hasReply = turn.some((event) => event.kind === "assistant");
    return turn.filter(
      (event) =>
        !(event.kind === "start" && hasUser) &&
        !(event.kind === "end" && hasReply && !event.text)
    );
  });
});
const taskFocus = computed(() =>
  typeof route.query.taskId === "string" ? route.query.taskId : ""
);
const taskReceipts = computed(
  () => new Map(messages.value.map((receipt) => [receipt.taskId, receipt]))
);
const focusedReceipt = computed(() => taskReceipts.value.get(taskFocus.value));
const focusTarget = ref<HTMLElement>();
const sourceChat = computed(() => focusedReceipt.value?.sourceSessionId);
const visibleReceipts = computed(() =>
  messages.value.filter(
    (item) =>
      !["completed", "cancelled"].includes(item.status) ||
      item.taskId === taskFocus.value
  )
);
const sessionState = computed(() => selected.value && state(selected.value.id));
const emptyConversation = computed(
  () =>
    !events.value.length &&
    !visiblePreview.value &&
    !visibleReceipts.value.length &&
    !questions.value[selection.value]?.length &&
    !approvals.value[selection.value]?.length
);
const taskSummary = computed(() => {
  const counts = new Map<ExternalAgentReceipt["status"], number>();
  for (const item of visibleReceipts.value)
    counts.set(item.status, (counts.get(item.status) ?? 0) + 1);
  return counts;
});
const stateLabels: Record<ExternalAgentReceipt["status"], string> = {
  sending: "正在发送",
  queued: "已入队",
  running: "执行中",
  awaiting_approval: "等待审批",
  awaiting_input: "等待回答",
  stopping: "正在停止",
  completed: "本轮已完成",
  cancelled: "本轮已停止",
  uncertain: "待核对",
  failed: "发送或执行失败",
};
const receiptLabel = (item: ExternalAgentReceipt) => {
  if (localQueue.value && item.status === "queued")
    return item.queuePosition ? `队列第 ${item.queuePosition} 位` : "等待发送";
  if (
    capabilities.value.nextMessage === "codex-queue" &&
    item.status === "queued"
  )
    return "已入队 · Codex 队列";
  return stateLabels[item.status];
};
const receiptTone = (status: ExternalAgentReceipt["status"]) => {
  switch (status) {
    case "awaiting_approval":
    case "awaiting_input":
    case "queued":
      return "attention";
    case "sending":
    case "running":
    case "stopping":
      return "running";
    case "uncertain":
      return "uncertain";
    case "failed":
      return "error";
    case "completed":
      return "success";
    default:
      return "idle";
  }
};
const stateTone = (id: string) => {
  switch (state(id)) {
    case "等待审批":
    case "等待回答":
    case "等待处理":
    case "已入队":
      return "attention";
    case "执行中":
    case "正在停止":
    case "正在发送":
      return "running";
    case "待核对":
    case "状态待核对":
      return "uncertain";
    case "执行失败":
      return "error";
    case "已完成":
      return "success";
    default:
      return "idle";
  }
};
const eventLabel = (event: ExternalAgentEvent) =>
  ({
    start: "轮次开始",
    end: "轮次结束",
    cancel: "停止",
    error: "执行失败",
    assistant: selected.value?.executor ?? "智能体",
    user:
      event.origin === "chat"
        ? "来源 Chat"
        : event.origin === "workbench"
          ? "你 · 工作台"
          : event.origin === "native"
            ? "原生端"
            : "来源未知",
    plan: "计划",
    files: "文件变化",
    tool: "工具活动",
    approval: "审批",
    question: "提问",
  })[event.kind];
const state = (id: string) => {
  if (observationErrors.value[id]) return "状态待核对";
  if (approvals.value[id]?.length) return "等待审批";
  if (questions.value[id]?.length) return "等待回答";
  const native = nativeStates.value[id];
  if (native)
    return {
      working: "执行中",
      waiting: "等待处理",
      idle: "空闲",
      stopped: "已停止",
      unknown: "状态待核对",
    }[native];
  const historyReceipts = receipts.value[id] ?? [];
  if (historyReceipts.some((receipt) => receipt.status === "stopping"))
    return "正在停止";
  const history = timelines.value[id] ?? [];
  let latest: ExternalAgentEvent | undefined;
  for (let index = history.length - 1; index >= 0; index--) {
    if (["start", "end", "cancel", "error"].includes(history[index].kind)) {
      latest = history[index];
      break;
    }
  }
  const active =
    typeof codexActiveTurns.value[id] === "string" ||
    (codexActiveTurns.value[id] === undefined && latest?.kind === "start") ||
    historyReceipts.some((receipt) => receipt.status === "running");
  if (active) return "执行中";
  if (historyReceipts.some((receipt) => receipt.status === "sending"))
    return "正在发送";
  if (historyReceipts.some((receipt) => receipt.status === "queued"))
    return "已入队";
  if (historyReceipts.some((receipt) => receipt.status === "uncertain"))
    return "待核对";
  if (latest?.kind === "error") return "执行失败";
  if (latest?.kind === "cancel") return "已停止";
  if (latest?.kind === "end") return "已完成";
  return "等待活动";
};
const basename = (value: string) =>
  value.split(/[\\/]/).filter(Boolean).pop() ?? value;
const formatTime = (value: string) =>
  Number.isFinite(Date.parse(value))
    ? new Date(value).toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
      })
    : "";
const messageOf = (value: unknown) =>
  value instanceof Error ? value.message : "操作未完成，请重试。";
const errorCodeOf = (value: unknown) =>
  value &&
  typeof value === "object" &&
  "code" in value &&
  typeof value.code === "string"
    ? value.code
    : "";

function setNavigation(open: boolean) {
  navigationPreference.value =
    open === !compactNavigation.value ? undefined : open;
  if (open && compactNavigation.value) {
    detailsOpen.value = false;
    void nextTick(() => navigator.value?.focus({ preventScroll: true }));
  } else if (!open && navigator.value?.contains(document.activeElement)) {
    navigationToggle.value?.focus();
  }
}

function setDetails(open: boolean, restoreFocus = true) {
  detailsOpen.value = open;
  if (open && overlayDetails.value) {
    if (compactNavigation.value) setNavigation(false);
    void nextTick(() => detailsClose.value?.focus({ preventScroll: true }));
  } else if (!open && restoreFocus) {
    detailsToggle.value?.focus();
  }
}

async function focusSelectedTask() {
  if (overlayDetails.value) setDetails(false, false);
  await nextTick();
  focusTask(true);
}

async function openReceipts() {
  if (overlayDetails.value) setDetails(false, false);
  await nextTick();
  showPending(receiptsPanel.value);
}

function beginDetailsResize(event: MouseEvent) {
  detailWidth.value = shownDetailWidth.value;
  startDetailsResize(event);
}

function resizePane(event: KeyboardEvent, pane: "navigation" | "details") {
  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
  event.preventDefault();
  const isNav = pane === "navigation";
  const size = isNav ? navWidth : detailWidth;
  const min = isNav ? navMin : detailMin;
  const max = isNav ? navLimit : detailMax.value;
  if (event.key === "Home") size.value = min;
  else if (event.key === "End") size.value = max;
  else {
    const direction = event.key === "ArrowRight" ? 1 : -1;
    const current = isNav ? navWidth.value : shownDetailWidth.value;
    size.value = Math.min(
      max,
      Math.max(min, current + direction * (isNav ? 16 : -16))
    );
  }
}

function handleComposerKeydown(event: KeyboardEvent) {
  if (
    event.key !== "Enter" ||
    (!event.ctrlKey && !event.metaKey) ||
    event.isComposing ||
    event.keyCode === 229
  )
    return;
  event.preventDefault();
  if (!event.repeat) void send();
}

async function refreshLinks() {
  try {
    links.value = await callExternalAgent("externalAgents.list", null);
    const requested =
      typeof route.query.linkId === "string" ? route.query.linkId : "";
    if (requested && links.value.some((link) => link.id === requested))
      selection.value = requested;
    else if (!selected.value) selection.value = links.value[0]?.id ?? "";
    if (
      selected.value &&
      projectFilter.value &&
      selected.value.project !== projectFilter.value
    )
      projectFilter.value = "";
  } catch (cause) {
    error.value = messageOf(cause);
  }
}

function scrollEnd() {
  followingTimeline = true;
  if (timeline.value) timeline.value.scrollTop = timeline.value.scrollHeight;
  unread.value[selection.value] = 0;
}

function showLatestActivity() {
  scrollEnd();
  timeline.value?.focus({ preventScroll: true });
}

function nearTimelineEnd() {
  const element = timeline.value;
  return (
    !element ||
    element.scrollHeight - element.scrollTop - element.clientHeight <= 48
  );
}

function updateReadingPosition() {
  followingTimeline = nearTimelineEnd();
  if (followingTimeline) unread.value[selection.value] = 0;
}

function showPending(panel?: HTMLElement) {
  if (!panel) return;
  followingTimeline = false;
  panel.scrollIntoView({ block: "nearest" });
  panel.focus({ preventScroll: true });
}

function focusTask(allowReceipt = false) {
  if (!taskFocus.value || !timeline.value) return false;
  const taskSelector = `[data-task="${CSS.escape(taskFocus.value)}"]`;
  const turnId = focusedReceipt.value?.turnId;
  const selector = turnId
    ? `${taskSelector}, [data-turn="${CSS.escape(turnId)}"]:not([data-task])`
    : taskSelector;
  const targets = Array.from(
    timeline.value.querySelectorAll<HTMLElement>(selector)
  );
  targets.reverse();
  const pending = targets.find((item) => item.matches("[data-task-pending]"));
  const result = targets.find((item) =>
    item.matches(
      ".event-assistant:not(.streaming), .event-error, .event-cancel"
    )
  );
  const receipt = targets.find((item) => item.matches(".receipt"));
  const activity = targets.find((item) => item.matches(".timeline-event"));
  const waiting = ["awaiting_approval", "awaiting_input"].includes(
    focusedReceipt.value?.status ?? ""
  );
  const completed = focusedReceipt.value?.status === "completed";
  const target = waiting
    ? (pending ?? (allowReceipt ? receipt : undefined))
    : (pending ??
      result ??
      (allowReceipt || !completed ? activity : undefined) ??
      (allowReceipt ? receipt : undefined));
  if (!target) return false;
  focusTarget.value?.classList.remove("task-highlight");
  focusTarget.value = target;
  target.classList.add("task-highlight");
  showPending(target);
  return true;
}

function clearTaskHighlight() {
  focusTarget.value?.classList.remove("task-highlight");
  focusTarget.value = undefined;
}

function returnToSource() {
  const receipt = focusedReceipt.value;
  if (!receipt?.sourceSessionId) return;
  void router.push({
    path: "/llm-chat",
    query: {
      sessionId: receipt.sourceSessionId,
      nodeId: receipt.sourceNodeId,
      externalTaskId: receipt.sourceNodeId ? receipt.taskId : undefined,
    },
  });
}

async function read(linkId: string) {
  if (!linkId || watching.has(linkId) || disposed) return;
  const requestedForSelection = linkId === selection.value;
  const requestedTask = requestedForSelection ? taskFocus.value : "";
  watching.add(linkId);
  try {
    const page = await callExternalAgent("externalAgents.read", {
      linkId,
      after: cursors.get(linkId),
      watchApprovals: requestedForSelection,
      taskId: requestedTask || undefined,
    });
    if (disposed) return;
    const current = linkId === selection.value;
    const atBottom = current && nearTimelineEnd();
    const focusedPanel =
      current &&
      [approvalsPanel.value, questionsPanel.value].find((panel) =>
        panel?.contains(document.activeElement)
      );
    const firstRead = !cursors.has(linkId);
    cursors.set(linkId, page.next);
    receipts.value[linkId] = page.receipts;
    terminalResumeCommands.value[linkId] = page.terminalResumeCommand;
    const linkRuntime = links.value.find((link) => link.id === linkId)?.runtime;
    if (
      externalAgentCapabilities(linkRuntime).stop === "codex" &&
      page.codexControlAvailable === false
    )
      approvals.value[linkId] = [];
    else if (page.approvals !== undefined || !page.observationError)
      approvals.value[linkId] = page.approvals ?? [];
    if (page.questions !== undefined || !page.observationError)
      questions.value[linkId] = page.questions ?? [];
    codexControl.value[linkId] = page.codexControlAvailable ?? false;
    codexActiveTurns.value[linkId] = page.codexActiveTurnId;
    if (page.nativeState) nativeStates.value[linkId] = page.nativeState;
    previews.value[linkId] = page.preview;
    if (page.observationError)
      observationErrors.value[linkId] = page.observationError;
    else delete observationErrors.value[linkId];
    if (page.events.length) {
      timelines.value[linkId] = [
        ...(timelines.value[linkId] ?? []),
        ...page.events,
      ];
      if (!current || (!atBottom && !firstRead))
        unread.value[linkId] = (unread.value[linkId] ?? 0) + page.events.length;
    }
    if (current && requestedForSelection) {
      await nextTick();
      if (linkId !== selection.value) return;
      if (taskFocus.value && taskFocus.value !== requestedTask) return;
      if (focusRequested.value) {
        if (focusTask(page.events.length < 60)) {
          focusRequested.value = false;
        } else if (!page.observationError && !focusedReceipt.value) {
          focusRequested.value = false;
        }
      } else if (atBottom || firstRead) {
        scrollEnd();
      }
      if (
        focusedPanel &&
        linkId === selection.value &&
        document.activeElement === document.body &&
        !focusTask(true)
      )
        (focusedPanel.isConnected ? focusedPanel : timeline.value)?.focus({
          preventScroll: true,
        });
    }
  } catch (cause) {
    observationErrors.value[linkId] = messageOf(cause);
    codexControl.value[linkId] = false;
    codexActiveTurns.value[linkId] = undefined;
    terminalResumeCommands.value[linkId] = undefined;
    previews.value[linkId] = undefined;
  } finally {
    loadedLinks.value[linkId] = true;
    watching.delete(linkId);
    if (
      !disposed &&
      linkId === selection.value &&
      (!requestedForSelection ||
        (!!taskFocus.value && taskFocus.value !== requestedTask))
    )
      void read(linkId);
  }
}

let watchIndex = 0;
function refreshActivities() {
  void read(selection.value);
  const others = links.value.filter((item) => item.id !== selection.value);
  if (others.length) void read(others[watchIndex++ % others.length].id);
}

async function select(linkId: string) {
  selection.value = linkId;
  if (compactNavigation.value) setNavigation(false);
  await router.replace({ path: route.path, query: { linkId } });
}

watch(
  () => route.query.linkId,
  (id) => {
    if (typeof id !== "string") return;
    if (links.value.some((link) => link.id === id)) selection.value = id;
    else void refreshLinks();
  }
);
watch(projectFilter, (value) => {
  if (value && selected.value?.project !== value && visibleLinks.value[0])
    void select(visibleLinks.value[0].id);
});
watch(
  [taskFocus, selection],
  async ([taskId, linkId]) => {
    clearTaskHighlight();
    focusRequested.value = !!taskId;
    if (!taskId || linkId !== route.query.linkId) return;
    setDetails(false, false);
    if (compactNavigation.value) setNavigation(false);
    await nextTick();
    if (focusRequested.value && focusedReceipt.value && focusTask()) {
      focusRequested.value = false;
    }
    void read(linkId);
  },
  { immediate: true }
);
watch(selection, async (id) => {
  if (projectFilter.value && selected.value?.project !== projectFilter.value)
    projectFilter.value = "";
  error.value = "";
  notice.value = "";
  draft.value = drafts.get(id) ?? "";
  await nextTick();
  if (!taskFocus.value) scrollEnd();
  void read(id);
});

async function discover(folder: string) {
  candidates.value = [];
  candidate.value = "";
  lookupId.value = "";
  canCreateCodex.value = false;
  sessionMode.value = "link";
  const result = await callExternalAgent("externalAgents.discover", {
    project: folder,
    runtime: runtime.value,
  });
  candidates.value = result.sessions;
  canCreateCodex.value = !!result.canCreateCodex;
  if (canChooseSessionMode.value && !candidates.value.length)
    sessionMode.value = "create";
}

async function loadProject(browse = false) {
  if (loadingDialog.value) return;
  dialogError.value = "";
  loadingDialog.value = true;
  try {
    const folder = browse
      ? await openDialog({ directory: true, multiple: false })
      : projectPath.value.trim().replace(/^"(.*)"$/, "$1");
    if (typeof folder !== "string" || !folder) return;
    projectPath.value = folder;
    project.value = "";
    await discover(folder);
    project.value = folder;
  } catch (cause) {
    dialogError.value = messageOf(cause);
  } finally {
    loadingDialog.value = false;
  }
}

async function changeRuntime() {
  dialogError.value = "";
  executor.value = externalAgentRuntimeName(runtime.value);
  if (!projectReady.value) {
    project.value = "";
    return;
  }
  loadingDialog.value = true;
  try {
    await discover(project.value);
  } catch (cause) {
    dialogError.value = messageOf(cause);
  } finally {
    loadingDialog.value = false;
  }
}

async function findSessionById() {
  if (!projectReady.value || !lookupId.value.trim() || loadingDialog.value)
    return;
  dialogError.value = "";
  loadingDialog.value = true;
  try {
    const {
      sessions: [session],
    } = await callExternalAgent("externalAgents.discover", {
      project: project.value,
      sessionId: lookupId.value.trim(),
      runtime: runtime.value,
    });
    if (!session) {
      dialogError.value = "这个项目下找不到该会话。";
      return;
    }
    if (!candidates.value.some((item) => item.id === session.id))
      candidates.value.unshift(session);
    candidate.value = session.id;
  } catch (cause) {
    dialogError.value = messageOf(cause);
  } finally {
    loadingDialog.value = false;
  }
}

function beginLink() {
  project.value = "";
  projectPath.value = "";
  candidate.value = "";
  lookupId.value = "";
  candidates.value = [];
  canCreateCodex.value = false;
  sessionMode.value = "link";
  executor.value = "Codex Desktop";
  runtime.value = "codex";
  dialogError.value = "";
  mode.value = "link";
}

async function attach() {
  if (!projectReady.value || loadingDialog.value) return;
  dialogError.value = "";
  loadingDialog.value = true;
  try {
    const link = await callExternalAgent("externalAgents.link", {
      project: project.value,
      sessionId: newSession.value ? undefined : candidate.value,
      runtime: runtime.value,
      executor: executor.value,
      create: runtime.value === "codex" && newSession.value ? true : undefined,
    });
    projectFilter.value = link.project;
    links.value = [...links.value.filter((item) => item.id !== link.id), link];
    mode.value = "";
    await select(link.id);
  } catch (cause) {
    dialogError.value = messageOf(cause);
  } finally {
    loadingDialog.value = false;
  }
}

async function openApproval() {
  const hasCallbacks = capabilities.value.approval === "workbench";
  const canAuthorize = capabilities.value.nextMessage !== "terminal";
  permissionChat.value = selected.value?.sourceSessionId ?? "";
  permissionAgent.value = selected.value?.dispatchAgentId ?? "";
  mode.value = "approval";
  dialogError.value = "";
  loadingDialog.value = true;
  try {
    const [chat, savedAgents, policy, channel] = await Promise.all([
      canAuthorize ? backendSessionsClient.list() : undefined,
      canAuthorize ? backendAgentsClient.list() : undefined,
      hasCallbacks
        ? callExternalAgent("externalAgents.approvalPolicy", {})
        : undefined,
      hasCallbacks
        ? approvalSettingsClient.read().catch(() => undefined)
        : undefined,
    ]);
    conversations.value = chat?.sessions ?? [];
    agents.value =
      savedAgents?.agents.map((agent) => ({
        id: agent.id,
        name: agent.displayName || agent.name,
      })) ?? [];
    if (policy) approvalPolicy.value = policy;
    approvalEngine.value =
      channel?.config.profileId && channel.config.model
        ? channel.config.engine
        : undefined;
  } catch (cause) {
    dialogError.value = messageOf(cause);
  } finally {
    loadingDialog.value = false;
  }
}

async function saveApprovalPolicy() {
  savingPolicy.value = true;
  dialogError.value = "";
  try {
    approvalPolicy.value = await callExternalAgent(
      "externalAgents.approvalPolicy",
      {
        settings: approvalPolicy.value,
      }
    );
    notice.value = "下游审批策略已保存。";
    mode.value = "";
  } catch (cause) {
    dialogError.value = messageOf(cause);
  } finally {
    savingPolicy.value = false;
  }
}

async function viewApprovalDetails(approval: ExternalApproval) {
  const linkId = selection.value;
  const request = { linkId, approval };
  error.value = "";
  approvalDetails.value = request;
  const isCurrent = () =>
    approvalDetails.value === request && approvalDetailsPending.value;
  try {
    const details = await callExternalAgent("externalAgents.approvalDetails", {
      linkId,
      approvalId: approval.id,
    });
    if (isCurrent()) approvalDetails.value = { ...request, details };
  } catch (cause) {
    if (isCurrent())
      approvalDetails.value = { ...request, error: messageOf(cause) };
  }
}

async function decide(
  approval: ExternalApproval,
  decision: "approve" | "deny"
) {
  const linkId = selection.value;
  if (!linkId || decidingLinks.has(linkId) || observationError.value) return;
  const request = approvalDetails.value;
  if (
    decision === "approve" &&
    approval.truncatedFields?.length &&
    (!request?.details ||
      request.approval.id !== approval.id ||
      !approvalDetailsPending.value)
  )
    return;
  error.value = "";
  if (approvalsPanel.value?.contains(document.activeElement))
    approvalsPanel.value.focus({ preventScroll: true });
  decidingLinks.add(linkId);
  try {
    await callExternalAgent("externalAgents.decide", {
      linkId,
      approvalId: approval.id,
      decision,
    });
    if (
      request?.approval.id === approval.id &&
      approvalDetails.value === request
    )
      approvalDetails.value = undefined;
    void read(linkId);
  } catch (cause) {
    if (linkId === selection.value) error.value = messageOf(cause);
  } finally {
    decidingLinks.delete(linkId);
  }
}

async function answerQuestion(
  question: ExternalAgentQuestion,
  answers?: ExternalAgentAnswers
) {
  const linkId = selection.value;
  if (!linkId || answeringLinks.has(linkId) || observationError.value) return;
  error.value = "";
  if (questionsPanel.value?.contains(document.activeElement))
    questionsPanel.value.focus({ preventScroll: true });
  answeringLinks.add(linkId);
  try {
    await callExternalAgent("externalAgents.answer", {
      linkId,
      questionId: question.id,
      answers,
    });
    void read(linkId);
  } catch (cause) {
    if (linkId === selection.value) error.value = messageOf(cause);
  } finally {
    answeringLinks.delete(linkId);
  }
}

async function savePermission(clear = false) {
  const link = selected.value;
  if (!link) return;
  dialogError.value = "";
  loadingDialog.value = true;
  try {
    const permission = clear
      ? undefined
      : {
          sourceSessionId: permissionChat.value,
          agentId: permissionAgent.value,
        };
    const updated = await callExternalAgent("externalAgents.permission", {
      linkId: link.id,
      permission,
    });
    links.value = links.value.map((item) =>
      item.id === updated.id ? updated : item
    );
    mode.value = "";
  } catch (cause) {
    dialogError.value = messageOf(cause);
  } finally {
    loadingDialog.value = false;
  }
}

function editDraft(value: string) {
  draft.value = value;
  drafts.set(selection.value, value);
}

function recordReceipt(linkId: string, receipt: ExternalAgentReceipt) {
  const previous = receipts.value[linkId] ?? [];
  receipts.value[linkId] = previous.some(
    (item) => item.taskId === receipt.taskId
  )
    ? previous.map((item) => (item.taskId === receipt.taskId ? receipt : item))
    : [receipt, ...previous];
}

async function send(afterStopping?: string) {
  const link = selected.value;
  const message = draft.value.trim();
  if (!link || !canSend.value || !message || sending.value) return;
  sending.value = link.id;
  if (afterStopping) {
    const confirmed = await ElMessageBox.confirm(
      `停止「${link.session.title}」当前轮次？收到停止确认后，草稿会加入待发送队列。`,
      "中断后发送",
      {
        confirmButtonText: "停止并发送",
        cancelButtonText: "返回",
        lockScroll: false,
      }
    ).then(
      () => true,
      () => false
    );
    if (!confirmed || disposed || selection.value !== link.id) {
      sending.value = "";
      return;
    }
  }
  error.value = "";
  let operation = sendOperations.get(link.id);
  if (
    !operation ||
    operation.message !== message ||
    operation.afterStopping !== afterStopping
  ) {
    operation = { message, id: crypto.randomUUID(), afterStopping };
    sendOperations.set(link.id, operation);
  }
  try {
    const receipt = await callExternalAgent("externalAgents.send", {
      linkId: link.id,
      message,
      operationId: operation.id,
      afterStopping,
    });
    const follow = link.id === selection.value && nearTimelineEnd();
    recordReceipt(link.id, receipt);
    if (
      receipt.status !== "failed" &&
      drafts.get(link.id)?.trim() === message
    ) {
      drafts.delete(link.id);
      if (link.id === selection.value) draft.value = "";
    }
    sendOperations.delete(link.id);
    if (follow) {
      await nextTick();
      if (link.id === selection.value) scrollEnd();
    }
  } catch (cause) {
    const code = errorCodeOf(cause);
    if (
      afterStopping &&
      code === "EXTERNAL_TURN_CHANGED" &&
      externalAgentCapabilities(link.runtime).nextMessage === "codex-queue"
    )
      codexActiveTurns.value[link.id] = null;
    if (link.id === selection.value) error.value = messageOf(cause);
  } finally {
    sending.value = "";
    void read(link.id);
  }
}

async function editQueued(item: ExternalAgentReceipt) {
  const link = selected.value;
  if (!link || editing.value) return;
  editing.value = item.taskId;
  try {
    const input = await ElMessageBox.prompt(
      "下一轮开始前可以修改这条消息。",
      "编辑待发送消息",
      {
        inputType: "textarea",
        inputValue: item.message,
        inputValidator: (value) =>
          (!!value?.trim() && value.length <= 12_000) ||
          "请输入 1 至 12000 字。",
        confirmButtonText: "保存",
        cancelButtonText: "返回",
        lockScroll: false,
      }
    ).catch(() => undefined);
    if (!input || disposed) return;
    error.value = "";
    recordReceipt(
      link.id,
      await callExternalAgent("externalAgents.editQueued", {
        linkId: link.id,
        taskId: item.taskId,
        message: input.value,
      })
    );
  } catch (cause) {
    if (link.id === selection.value) error.value = messageOf(cause);
  } finally {
    editing.value = "";
    void read(link.id);
  }
}

async function openNative() {
  const link = selected.value;
  if (!link) return;
  const { native } = externalAgentCapabilities(link.runtime);
  if (native === "attach" || native === "resume") {
    const command =
      native === "resume" ? terminalResumeCommand.value : attachCommand.value;
    if (!command) return;
    error.value = "";
    try {
      await writeClipboardText(command);
      notice.value = `已复制。请在项目终端运行 ${command}`;
    } catch {
      error.value = `请在项目终端运行 ${command}`;
    }
    return;
  }
  if (native !== "codex") return;
  const id = codexSessionId.value;
  if (!id) return;
  error.value = "";
  opening.value = true;
  try {
    await openExternalUrl(`codex://threads/${id}`);
  } catch {
    error.value = "无法打开 Codex Desktop，请在原生应用中查找会话。";
  } finally {
    opening.value = false;
  }
}

async function stop(taskId?: string, queuedOnly = false) {
  const link = selected.value;
  if (!link || stopping.value) return;
  if (!taskId) {
    const confirmed = await ElMessageBox.confirm(
      `停止 Claude Code 后台会话「${link.session.title}」？`,
      "停止会话",
      { confirmButtonText: "停止", cancelButtonText: "返回", lockScroll: false }
    ).then(
      () => true,
      () => false
    );
    if (!confirmed) return;
  }
  stopping.value = taskId ?? link.id;
  error.value = "";
  try {
    const result = await callExternalAgent("externalAgents.stop", {
      linkId: link.id,
      taskId,
      queuedOnly,
    });
    if (
      queuedOnly &&
      result.status === "cancelled" &&
      link.id === selection.value
    )
      notice.value = "已撤回消息。";
    if (
      link.id === selection.value &&
      !taskId &&
      result.status !== "stopped" &&
      result.status !== "idle"
    )
      error.value = "Claude Code 尚未确认停止，请在原生会话核对。";
    void read(link.id);
  } catch (cause) {
    if (link.id === selection.value) error.value = messageOf(cause);
  } finally {
    stopping.value = "";
  }
}

async function controlCodex(action: "stop" | "steer") {
  const link = selected.value;
  const turnId = activeCodexTurn.value;
  const message = draft.value.trim();
  if (!link || !turnId || sending.value || stopping.value) return;
  if (action === "steer" && !message) return;
  if (action === "steer") sending.value = link.id;
  else stopping.value = turnId;
  error.value = "";
  try {
    await callExternalAgent("externalAgents.controlCodexTurn", {
      linkId: link.id,
      turnId,
      ...(action === "steer" ? { action, message } : { action }),
    });
    if (action === "steer" && drafts.get(link.id)?.trim() === message) {
      drafts.delete(link.id);
      if (link.id === selection.value) draft.value = "";
    }
    if (link.id === selection.value)
      notice.value = action === "steer" ? "已发送到当前轮" : "已请求停止本轮";
  } catch (cause) {
    if (errorCodeOf(cause) === "EXTERNAL_TURN_CHANGED")
      codexActiveTurns.value[link.id] = null;
    if (link.id === selection.value) error.value = messageOf(cause);
  } finally {
    if (action === "steer") sending.value = "";
    else stopping.value = "";
    void read(link.id);
  }
}

onMounted(async () => {
  await refreshLinks();
  if (!disposed) {
    refreshActivities();
    timer = setInterval(refreshActivities, 1400);
  }
});
onUnmounted(() => {
  disposed = true;
  clearInterval(timer);
});
</script>

<template>
  <div
    ref="workbench"
    class="agent-workbench"
    :class="{
      'navigation-overlay': compactNavigation,
      'details-overlay': overlayDetails,
      'resizing-pane': resizingDetails || resizingNavigation,
    }"
    :style="{
      '--nav-track': navigation && !compactNavigation ? `${navWidth}px` : '0px',
      '--details-track':
        selected && detailsOpen && !overlayDetails
          ? `${shownDetailWidth}px`
          : '0px',
    }"
  >
    <header class="workbench-toolbar">
      <button
        ref="navigationToggle"
        type="button"
        class="workbench-icon"
        aria-label="切换会话导航"
        title="会话导航"
        aria-controls="external-agent-navigation"
        :aria-expanded="navigation"
        @click="setNavigation(!navigation)"
      >
        <PanelLeft :size="17" />
      </button>
      <div class="workbench-title">
        <strong>{{ selected?.session.title ?? "智能体工作台" }}</strong>
        <small v-if="selected" :title="selected.project">
          {{ basename(selected.project) }} / {{ sessionRuntimeLabel(selected) }}
        </small>
      </div>
      <span
        v-if="sessionState"
        class="session-state"
        :data-tone="stateTone(selection)"
      >
        <i class="status-dot" aria-hidden="true" />{{ sessionState }}
      </span>
      <div class="toolbar-actions">
        <el-button
          v-if="sourceChat"
          text
          :icon="ArrowLeft"
          @click="returnToSource"
          >来源 Chat</el-button
        >
        <el-button
          v-if="nativeActionLabel && capabilities.nextMessage !== 'terminal'"
          text
          :icon="ExternalLink"
          :disabled="!selected || opening"
          @click="openNative"
          >{{ nativeActionLabel }}</el-button
        >
        <el-button
          v-if="!navigation || compactNavigation"
          :icon="Plus"
          @click="beginLink"
          >{{ compactNavigation ? "添加" : "添加会话" }}</el-button
        >
        <button
          v-if="selected"
          ref="detailsToggle"
          type="button"
          class="workbench-icon"
          aria-label="切换会话详情"
          title="会话详情"
          aria-controls="external-agent-details"
          :aria-expanded="detailsOpen"
          @click="setDetails(!detailsOpen)"
        >
          <PanelRight :size="17" />
        </button>
      </div>
    </header>

    <div class="workbench-body">
      <aside
        v-show="navigation"
        id="external-agent-navigation"
        ref="navigator"
        class="workbench-nav"
        aria-label="会话导航"
        :inert="overlayOpen === 'details'"
        tabindex="-1"
        @keydown.esc="setNavigation(false)"
      >
        <div
          v-if="!compactNavigation"
          class="pane-resize nav-resize"
          role="separator"
          aria-label="调整会话导航宽度"
          aria-orientation="vertical"
          :aria-valuemin="navMin"
          :aria-valuemax="navLimit"
          :aria-valuenow="navWidth"
          tabindex="0"
          @mousedown.left="startNavigationResize"
          @keydown="resizePane($event, 'navigation')"
        />
        <div class="panel-heading">
          <h2>会话</h2>
          <button
            v-if="compactNavigation"
            type="button"
            class="workbench-icon"
            aria-label="关闭会话导航"
            title="关闭会话导航"
            @click="setNavigation(false)"
          >
            <X :size="16" />
          </button>
        </div>
        <el-button
          v-if="!compactNavigation"
          class="add-session"
          :icon="Plus"
          @click="beginLink"
          >添加会话</el-button
        >
        <div class="project-filter">
          <el-select
            v-model="projectFilter"
            aria-label="项目"
            placeholder="所有项目"
          >
            <el-option label="所有项目" value="" />
            <el-option
              v-for="item in projects"
              :key="item"
              :label="basename(item)"
              :value="item"
              :title="item"
            />
          </el-select>
          <el-button
            text
            :icon="RefreshCw"
            aria-label="刷新会话列表"
            @click="refreshLinks"
          />
        </div>
        <div class="session-list">
          <section
            v-for="[folder, group] in projectGroups"
            :key="folder"
            class="session-group"
          >
            <h3 :title="folder">
              <Folder :size="14" aria-hidden="true" />
              <span>{{ basename(folder) }}</span>
            </h3>
            <button
              v-for="link in group"
              :key="link.id"
              class="session-row"
              :class="{ selected: link.id === selection }"
              :aria-current="link.id === selection ? 'true' : undefined"
              @click="select(link.id)"
            >
              <i
                class="status-dot"
                :data-tone="stateTone(link.id)"
                aria-hidden="true"
              />
              <span class="session-name" :title="link.session.title">{{
                link.session.title
              }}</span>
              <span
                class="session-runtime"
                :title="sessionRuntimeLabel(link)"
                >{{ sessionRuntimeLabel(link) }}</span
              >
              <span class="session-meta">
                <span
                  v-if="unread[link.id]"
                  class="unread-count"
                  :aria-label="`${unread[link.id]} 条新活动`"
                  >{{ unread[link.id] }}</span
                >
                <small :data-tone="stateTone(link.id)">{{
                  state(link.id)
                }}</small>
              </span>
            </button>
          </section>
          <p v-if="!visibleLinks.length" class="empty-hint">暂无会话</p>
        </div>
      </aside>

      <button
        v-if="overlayOpen"
        class="pane-scrim"
        type="button"
        tabindex="-1"
        aria-hidden="true"
        @click="
          overlayOpen === 'navigation'
            ? setNavigation(false)
            : setDetails(false)
        "
      />
      <main
        class="workbench-main"
        :class="{ 'conversation-empty': emptyConversation }"
        :inert="!!overlayOpen"
      >
        <div
          v-if="error || observationError"
          class="workbench-error"
          role="status"
        >
          {{ error || observationError }}
        </div>
        <p v-else-if="notice" class="empty-hint" role="status">{{ notice }}</p>
        <div
          ref="timeline"
          class="timeline"
          aria-label="会话时间线"
          tabindex="0"
          @scroll.passive="updateReadingPosition"
        >
          <div ref="timelineContent" class="timeline-content">
            <section
              v-for="turn in timelineTurns"
              :key="turn[0].position"
              :class="{
                'timeline-turn': turn[0].turnId || turn[0].origin === 'native',
              }"
              :aria-label="
                turn[0].turnId || turn[0].origin === 'native'
                  ? '会话轮次'
                  : undefined
              "
            >
              <div
                v-if="
                  turn[0].taskId &&
                  taskReceipts.get(turn[0].taskId)?.origin === 'chat'
                "
                class="dispatch-divider"
              >
                <CornerDownRight :size="14" aria-hidden="true" />
                <strong>Chat 派工</strong>
                <time :datetime="turn[0].at">{{ formatTime(turn[0].at) }}</time>
              </div>
              <ExternalAgentTimelineEvent
                v-for="event in turn"
                :key="event.position"
                :data-task="event.taskId"
                :data-turn="event.turnId"
                :tabindex="event.taskId || event.turnId ? -1 : undefined"
                :kind="event.kind"
                :label="eventLabel(event)"
                :text="event.text"
                :time="formatTime(event.at)"
                :datetime="event.at"
              />
            </section>
            <ExternalAgentTimelineEvent
              v-if="visiblePreview"
              kind="assistant"
              :label="`${selected?.executor ?? '智能体'} · 正在回复`"
              :text="visiblePreview.text"
              :data-task="visiblePreview.taskId"
              :tabindex="visiblePreview.taskId ? -1 : undefined"
              class="streaming"
              streaming
            />
            <section
              v-if="
                questions[selection]?.length || approvals[selection]?.length
              "
              class="pending-group"
              aria-label="待处理"
            >
              <section
                v-if="questions[selection]?.length"
                ref="questionsPanel"
                class="receipts question-list"
                aria-label="待回答"
                tabindex="-1"
              >
                <ExternalAgentQuestionForm
                  v-for="question in questions[selection]"
                  :key="`${selection}:${question.taskId}:${question.id}`"
                  :question="question"
                  :busy="answeringLinks.has(selection) || !!observationError"
                  @answer="answerQuestion(question, $event)"
                />
              </section>
              <section
                v-if="approvals[selection]?.length"
                ref="approvalsPanel"
                class="receipts"
                aria-label="待审批"
                tabindex="-1"
              >
                <article
                  v-for="approval in approvals[selection]"
                  :key="approval.id"
                  class="approval-card"
                  :data-task="approval.taskId"
                  data-task-pending
                  tabindex="-1"
                >
                  <div class="approval-status">
                    <ShieldCheck :size="14" aria-hidden="true" /> 等待审批
                  </div>
                  <div class="approval-body">
                    <strong>{{ approval.title }}</strong>
                    <div v-if="approval.reviewReason" class="event-text">
                      {{ approval.reviewReason }}
                    </div>
                    <ul
                      v-if="approval.paths.length"
                      class="approval-paths"
                      aria-label="涉及路径"
                    >
                      <li v-for="path in approval.paths" :key="path">
                        {{ path }}
                      </li>
                    </ul>
                    <p
                      v-if="approval.truncatedFields?.length"
                      class="approval-truncation"
                    >
                      {{
                        approval.truncatedFields
                          .map((field) =>
                            field === "command" ? "命令" : "修改内容"
                          )
                          .join("和")
                      }}预览已截断。请先查看完整请求。
                    </p>
                    <pre v-if="approval.command" class="approval-command">{{
                      approval.command
                    }}</pre>
                    <details v-if="approval.change">
                      <summary>请求修改的内容</summary>
                      <div class="event-text">{{ approval.change }}</div>
                    </details>
                    <div class="approval-actions">
                      <el-button
                        size="small"
                        :disabled="
                          decidingLinks.has(selection) || !!observationError
                        "
                        @click="decide(approval, 'deny')"
                        >{{ approval.denyLabel ?? "拒绝" }}</el-button
                      >
                      <el-button
                        v-if="approval.truncatedFields?.length"
                        size="small"
                        @click="viewApprovalDetails(approval)"
                        >查看完整请求</el-button
                      >
                      <el-button
                        v-else-if="approval.canApprove"
                        type="primary"
                        size="small"
                        :disabled="
                          decidingLinks.has(selection) || !!observationError
                        "
                        @click="decide(approval, 'approve')"
                        >允许一次</el-button
                      >
                    </div>
                  </div>
                </article>
              </section>
            </section>
            <section
              v-if="visibleReceipts.length"
              ref="receiptsPanel"
              class="receipts"
              aria-label="发送回执"
              tabindex="-1"
            >
              <div
                v-for="item in visibleReceipts"
                :key="item.taskId"
                class="receipt"
                :data-task="item.taskId"
                tabindex="-1"
              >
                <strong>{{ receiptLabel(item) }}</strong>
                <small
                  >{{ item.origin === "chat" ? "来源 Chat" : "你 · 工作台" }} ·
                  {{ formatTime(item.createdAt) }}</small
                >
                <span class="receipt-message" :title="item.message">{{
                  item.message
                }}</span>
                <small v-if="item.observationError">{{
                  item.observationError
                }}</small>
                <el-button
                  v-else-if="
                    item.needsNativeOpen &&
                    item.status === 'queued' &&
                    nativeActionLabel
                  "
                  text
                  size="small"
                  @click="openNative"
                  >到 Codex 继续</el-button
                >
                <small v-if="item.resultDelivery === 'unavailable'"
                  >来源 Chat 已变化，请在这里查看结果。</small
                >
                <el-button
                  v-if="
                    canChangeExternalQueue(selected?.runtime, item) &&
                    item.origin === 'workbench'
                  "
                  text
                  size="small"
                  :disabled="!!editing || stopping === item.taskId"
                  @click="editQueued(item)"
                  >编辑</el-button
                >
                <el-button
                  v-if="
                    canChangeExternalQueue(selected?.runtime, item) ||
                    (capabilities.stop === 'turn' &&
                      item.taskId !== activeManagedTurn?.taskId &&
                      [
                        'sending',
                        'running',
                        'awaiting_approval',
                        'awaiting_input',
                      ].includes(item.status))
                  "
                  text
                  size="small"
                  :loading="stopping === item.taskId"
                  :disabled="!!sending || editing === item.taskId"
                  @click="stop(item.taskId, item.status === 'queued')"
                  >{{
                    item.status === "queued" ? "撤回" : "停止本轮"
                  }}</el-button
                >
              </div>
            </section>
          </div>
        </div>
        <div
          v-if="
            questions[selection]?.length ||
            approvals[selection]?.length ||
            unread[selection]
          "
          class="new-activity"
          role="status"
        >
          <span
            v-if="questions[selection]?.length || approvals[selection]?.length"
            class="pending-actions"
            role="group"
            aria-label="待处理"
          >
            <el-button
              v-if="questions[selection]?.length"
              size="small"
              @click="showPending(questionsPanel)"
            >
              {{ questions[selection].length }} 项待回答
            </el-button>
            <el-button
              v-if="approvals[selection]?.length"
              size="small"
              @click="showPending(approvalsPanel)"
            >
              {{ approvals[selection].length }} 项待审批
            </el-button>
          </span>
          <el-button
            v-if="unread[selection]"
            size="small"
            @click="showLatestActivity"
          >
            {{ unread[selection] }} 条新活动
          </el-button>
        </div>
        <form
          v-if="capabilities.nextMessage !== 'terminal'"
          class="composer"
          @submit.prevent="send()"
        >
          <div v-if="emptyConversation" class="composer-heading">
            <strong>{{ selected ? "开始对话" : "选择或添加会话" }}</strong>
            <span v-if="selected" :title="selected.project">
              <FolderOpen :size="14" aria-hidden="true" />
              {{ basename(selected.project) }} /
              {{ sessionRuntimeLabel(selected) }}
            </span>
          </div>
          <div class="composer-input">
            <textarea
              ref="textarea"
              :aria-label="selected ? `发给 ${selected.executor}` : '发送消息'"
              :value="draft"
              :disabled="!selected"
              maxlength="12000"
              rows="2"
              :placeholder="
                emptyConversation ? '描述要完成的任务…' : '输入下一轮要求…'
              "
              @input="editDraft(($event.target as HTMLTextAreaElement).value)"
              @keydown="handleComposerKeydown"
            />
            <div class="composer-actions">
              <div class="composer-context">
                <el-button
                  v-if="canSend"
                  text
                  :icon="ShieldCheck"
                  @click="openApproval"
                  >会话权限</el-button
                >
                <small
                  v-if="selected"
                  :title="`发给 ${selected.executor} / ${queueLabel}`"
                >
                  发给 {{ selected.executor }} / {{ queueLabel }}
                  <template v-if="activeManagedTurn"> · 排队发送</template>
                </small>
                <small v-else>选择会话后可发送</small>
              </div>
              <div class="composer-buttons">
                <el-button
                  v-if="interruptibleTurn && draft.trim()"
                  :disabled="!!sending || !!stopping"
                  @click="send(interruptibleTurn)"
                  >中断后发送</el-button
                >
                <el-button
                  v-if="activeManagedTurn"
                  :icon="Square"
                  :disabled="!!sending || !!stopping"
                  @click="stop(activeManagedTurn.taskId)"
                  >停止本轮</el-button
                >
                <template v-if="activeCodexTurn">
                  <el-button
                    :disabled="!!sending || !!stopping"
                    @click="controlCodex('stop')"
                    >停止本轮</el-button
                  >
                  <el-button
                    :disabled="!draft.trim() || !!sending || !!stopping"
                    @click="controlCodex('steer')"
                    >插话本轮</el-button
                  >
                </template>
                <el-button
                  native-type="submit"
                  :loading="sending === selection && !!sending"
                  :disabled="!selected || !draft.trim() || !!sending"
                  :icon="Send"
                  type="primary"
                  title="Ctrl+Enter 或 ⌘+Enter"
                  >发送</el-button
                >
              </div>
            </div>
          </div>
        </form>
        <section v-else class="composer handoff-composer" aria-label="终端接管">
          <div class="handoff">
            <div class="handoff-copy">
              <strong>在 Claude Code 终端继续</strong>
              <p>在项目终端输入或处理审批，工作台会显示后续活动。</p>
              <p v-if="!nativeActionLabel" class="handoff-note">
                此会话暂无有效的接管命令，请在原生终端查看。
              </p>
            </div>
            <div class="handoff-actions">
              <el-button
                v-if="nativeCanStop"
                :icon="Square"
                :loading="stopping === selection"
                :disabled="!!stopping"
                @click="stop()"
                >停止会话</el-button
              >
              <el-button
                v-if="nativeActionLabel"
                :icon="ExternalLink"
                :disabled="!selected || opening"
                @click="openNative"
                >{{ nativeActionLabel }}</el-button
              >
              <el-button :icon="ShieldCheck" @click="openApproval"
                >会话权限</el-button
              >
            </div>
          </div>
        </section>
      </main>
      <aside
        v-if="selected"
        v-show="detailsOpen"
        id="external-agent-details"
        class="workbench-details"
        aria-label="会话详情"
        @keydown.esc.stop="setDetails(false)"
      >
        <div
          v-if="!overlayDetails"
          class="pane-resize details-resize"
          role="separator"
          aria-label="调整会话详情宽度"
          aria-orientation="vertical"
          :aria-valuemin="detailMin"
          :aria-valuemax="detailMax"
          :aria-valuenow="shownDetailWidth"
          tabindex="0"
          @mousedown.left="beginDetailsResize"
          @keydown="resizePane($event, 'details')"
        />
        <div class="panel-heading">
          <h2>会话详情</h2>
          <button
            ref="detailsClose"
            type="button"
            class="workbench-icon"
            aria-label="关闭会话详情"
            title="关闭会话详情"
            @click="setDetails(false)"
          >
            <X :size="16" />
          </button>
        </div>
        <div class="details-content">
          <section class="detail-group">
            <h3>会话环境</h3>
            <dl class="data-block">
              <div>
                <dt>执行器</dt>
                <dd>{{ selected.executor }}</dd>
              </div>
              <div>
                <dt>接入方式</dt>
                <dd>{{ runtimeLabels[selected.runtime ?? "codex"] }}</dd>
              </div>
              <div>
                <dt>工作目录</dt>
                <dd class="workspace-path">{{ selected.project }}</dd>
              </div>
            </dl>
          </section>
          <section v-if="focusedReceipt" class="details-tasks">
            <h3>任务回执</h3>
            <p class="detail-task-message">{{ focusedReceipt.message }}</p>
            <span
              class="receipt-state"
              :data-tone="receiptTone(focusedReceipt.status)"
            >
              <i class="status-dot" aria-hidden="true" />
              {{ stateLabels[focusedReceipt.status] }}
            </span>
            <dl class="data-block detail-task-source">
              <div>
                <dt>任务来源</dt>
                <dd v-if="focusedReceipt.origin === 'workbench'">
                  工作台直接发送
                </dd>
                <dd v-else-if="focusedReceipt.sourceSessionId">
                  <el-button link type="primary" @click="returnToSource"
                    >来源 Chat</el-button
                  >
                </dd>
                <dd v-else class="detail-muted">未记录（旧任务）</dd>
              </div>
            </dl>
            <el-button text :icon="ArrowLeft" @click="focusSelectedTask"
              >在对话中查看</el-button
            >
          </section>
          <template v-else>
            <section v-if="taskFocus" class="details-tasks">
              <h3>任务回执</h3>
              <p class="detail-task-status">
                {{
                  observationError
                    ? "当前无法读取最新回执，已保留已知记录。"
                    : selectedLinkLoaded
                      ? "未找到该任务回执，可能来自旧记录或已归档。"
                      : "正在读取任务回执…"
                }}
              </p>
            </section>
            <section v-if="taskSummary.size" class="details-tasks">
              <h3>发送回执</h3>
              <dl class="data-block receipt-summary">
                <div v-for="[status, count] in taskSummary" :key="status">
                  <dt>{{ stateLabels[status] }}</dt>
                  <dd>{{ count }}</dd>
                </div>
              </dl>
              <el-button text :icon="ArrowLeft" @click="openReceipts"
                >在对话中查看</el-button
              >
            </section>
          </template>
        </div>
      </aside>
    </div>
  </div>

  <BaseDialog
    :model-value="approvalDetailsPending"
    title="完整审批请求"
    width="720px"
    @update:model-value="approvalDetails = undefined"
  >
    <template v-if="approvalDetails">
      <strong>{{ approvalDetails.approval.title }}</strong>
      <ul
        v-if="approvalDetails.approval.paths.length"
        class="approval-paths"
        aria-label="涉及路径"
      >
        <li v-for="path in approvalDetails.approval.paths" :key="path">
          {{ path }}
        </li>
      </ul>
      <template v-if="approvalDetails.details">
        <template v-if="approvalDetails.details.command">
          <p>命令</p>
          <pre class="approval-command approval-command-full" tabindex="0">{{
            approvalDetails.details.command
          }}</pre>
        </template>
        <template v-if="approvalDetails.details.change">
          <p>修改内容</p>
          <pre class="approval-command approval-command-full" tabindex="0">{{
            approvalDetails.details.change
          }}</pre>
        </template>
      </template>
      <p v-else-if="approvalDetails.error" role="alert">
        无法读取完整请求。{{ approvalDetails.error }}
      </p>
      <p v-else role="status">正在读取完整请求…</p>
      <p v-if="error" role="alert">{{ error }}</p>
    </template>
    <template #footer>
      <el-button @click="approvalDetails = undefined">关闭</el-button>
      <el-button
        v-if="approvalDetails?.approval.canApprove"
        type="primary"
        :disabled="
          !approvalDetails.details ||
          decidingLinks.has(selection) ||
          !!observationError
        "
        @click="decide(approvalDetails.approval, 'approve')"
        >允许一次</el-button
      >
    </template>
  </BaseDialog>

  <BaseDialog
    v-model="dialogOpen"
    :title="mode === 'link' ? '添加外部会话' : '会话权限'"
    width="480px"
  >
    <div v-if="mode === 'link'" class="workbench-dialog">
      <label
        >接入方式
        <el-select
          v-model="runtime"
          :disabled="loadingDialog"
          @change="changeRuntime"
        >
          <el-option
            v-for="(label, value) in runtimeLabels"
            :key="value"
            :label="label"
            :value="value"
          />
        </el-select>
      </label>
      <div>
        <label for="external-agent-project-path">项目文件夹</label>
        <div class="project-path">
          <el-input
            id="external-agent-project-path"
            v-model="projectPath"
            placeholder="粘贴绝对路径"
            :disabled="loadingDialog"
            @input="dialogError = ''"
            @keydown.enter.prevent="loadProject()"
          />
          <el-button
            :icon="FolderOpen"
            :disabled="loadingDialog"
            @click="loadProject(true)"
            >浏览…</el-button
          >
          <el-button
            :loading="loadingDialog"
            :disabled="!projectPath.trim()"
            @click="loadProject()"
            >加载</el-button
          >
        </div>
      </div>
      <el-radio-group
        v-if="projectReady && canChooseSessionMode"
        v-model="sessionMode"
        aria-label="会话操作"
        :disabled="loadingDialog"
      >
        <el-radio value="link">关联已有会话</el-radio>
        <el-radio value="create">新建会话</el-radio>
      </el-radio-group>
      <label v-if="!newSession && projectReady && candidates.length"
        >选择会话
        <el-select
          v-model="candidate"
          aria-label="已有会话"
          filterable
          placeholder="选择会话"
        >
          <el-option
            v-for="item in candidates"
            :key="item.id"
            :label="
              [
                item.title,
                item.updatedAt && new Date(item.updatedAt).toLocaleString(),
                item.id.slice(-6),
              ]
                .filter(Boolean)
                .join(' · ')
            "
            :value="item.id"
          />
        </el-select>
      </label>
      <p
        v-else-if="
          !newSession && projectReady && !loadingDialog && !dialogError
        "
        class="empty-hint"
      >
        这个项目下没有可关联的会话。
      </p>
      <details v-if="projectReady && !newSession">
        <summary>按会话 ID 查找</summary>
        <div class="session-lookup">
          <el-input
            v-model="lookupId"
            aria-label="会话 ID"
            @keydown.enter.prevent="findSessionById"
          />
          <el-button
            :disabled="!lookupId.trim() || loadingDialog"
            @click="findSessionById"
            >查找</el-button
          >
        </div>
      </details>
      <p
        v-if="runtime === 'agy-acp' && candidate && !newSession"
        class="empty-hint"
      >
        等终端里的当前轮结束后，再从工作台继续。
      </p>
      <label
        >{{ newSession ? "会话名称" : "执行者名称" }}
        <el-input v-model="executor" maxlength="80" />
      </label>
    </div>
    <div v-else class="workbench-dialog">
      <section class="dialog-section">
        <h3>Chat 派工授权</h3>
        <p class="dialog-note">
          允许指定来源 Chat
          和智能体向此会话派工。此授权只决定派工对象，不代表任务来源或执行审批。
        </p>
        <p v-if="!canSend" class="dialog-note">
          原生后台会话通过 Claude Code
          终端收发消息，工作台只读跟踪，不代管派工授权。
        </p>
        <template v-else-if="selected">
          <label
            >来源 Chat
            <el-select
              v-model="permissionChat"
              filterable
              placeholder="选择会话"
            >
              <el-option
                v-for="item in conversations"
                :key="item.id"
                :label="item.name"
                :value="item.id"
              />
            </el-select>
          </label>
          <label
            >智能体
            <el-select
              v-model="permissionAgent"
              filterable
              placeholder="选择智能体"
            >
              <el-option
                v-for="item in agents"
                :key="item.id"
                :label="item.name"
                :value="item.id"
              />
            </el-select>
          </label>
        </template>
      </section>
      <section class="dialog-section">
        <h3>执行审批</h3>
        <p v-if="capabilities.approval === 'none'">
          此会话仅处理文本消息，不向工作台发送审批请求。
        </p>
        <p v-else-if="selected && codexControl[selected.id]">
          共享服务发到工作台的命令审批可在工作台逐项确认，其余请求在 Codex
          处理。
        </p>
        <template v-else-if="capabilities.approval === 'workbench'">
          <p>
            Claude Code、Antigravity 和 DSH
            共用此策略，适用于发到工作台的权限请求。
          </p>
          <label
            >下游默认策略
            <el-select v-model="approvalPolicy.policy" :disabled="savingPolicy">
              <el-option value="manual" label="逐项确认" />
              <el-option value="deny" label="拒绝所有请求" />
              <el-option
                value="workspace-read"
                label="允许项目内读取，其余逐项确认"
              />
              <el-option value="model" label="模型审核" />
            </el-select>
          </label>
          <template v-if="approvalPolicy.policy === 'model'">
            <el-checkbox v-model="approvalPolicy.autoApprove"
              >允许模型自动批准</el-checkbox
            >
            <div v-if="approvalEngine === 'jev'" class="policy-thresholds">
              <label v-for="{ key, label } in thresholds" :key="key">
                {{ label }}（JEV）
                <el-input-number
                  v-model="approvalPolicy[key]"
                  :min="0"
                  :max="1"
                  :step="0.05"
                  :precision="2"
                />
              </label>
            </div>
            <p v-else-if="approvalEngine === 'llm'">
              普通 LLM 建议拒绝时，交由你确认。
            </p>
            <p v-else>审批模型尚未就绪，请在审批模型设置中检查渠道。</p>
          </template>
          <el-button
            :loading="savingPolicy"
            :disabled="loadingDialog"
            @click="saveApprovalPolicy"
            >保存下游策略</el-button
          >
        </template>
        <p v-else-if="capabilities.nextMessage === 'terminal'">
          执行审批由 Claude Code 原生终端处理。需要确认时，请在终端操作。
        </p>
        <p v-else-if="capabilities.native === 'codex'">
          执行审批由 Codex 处理。需要确认时，请打开 Codex。
        </p>
        <p v-else>执行审批由原生会话处理。需要确认时，请到对应客户端操作。</p>
      </section>
    </div>
    <p v-if="dialogError" class="workbench-error" role="alert">
      {{ dialogError }}
    </p>
    <template #footer>
      <el-button
        v-if="mode === 'link'"
        type="primary"
        :disabled="
          !projectReady ||
          (!newSession && !candidate) ||
          !executor.trim() ||
          loadingDialog
        "
        @click="attach"
        >{{ newSession ? "新建" : "关联" }}</el-button
      >
      <template v-else-if="selected && canSend">
        <el-button
          v-if="selected.sourceSessionId"
          :disabled="loadingDialog"
          @click="savePermission(true)"
          >撤回派工授权</el-button
        >
        <el-button
          type="primary"
          :disabled="!permissionChat || !permissionAgent || loadingDialog"
          @click="savePermission()"
          >允许派工</el-button
        >
      </template>
      <el-button v-else-if="selected" @click="mode = ''">关闭</el-button>
    </template>
  </BaseDialog>
</template>

<style scoped>
.agent-workbench {
  --conversation-width: 720px;
  --workspace-gutter: 24px;
  --reading-bg: var(--container-bg);
  --warning-ink: color-mix(
    in srgb,
    var(--warning-color) 46%,
    var(--text-color)
  );
  --status-ink: var(--text-color-secondary);
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  color: var(--text-color);
}
.workbench-toolbar {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  padding: 10px 16px;
  min-height: 63px;
  border-bottom: 1px solid var(--border-color);
  background: var(--container-bg);
}
.workbench-title {
  flex: 1 1 140px;
  min-width: 0;
  display: grid;
  gap: 2px;
}
.workbench-title strong {
  font-size: 17px;
  line-height: 1.35;
}
.workbench-title small {
  font-size: 12px;
}
.workbench-title strong,
.workbench-title small,
.session-name,
.session-runtime,
.receipt-message {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
small,
.empty-hint {
  color: var(--text-color-secondary);
}
.toolbar-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
}
.toolbar-actions :deep(.el-button + .el-button),
.approval-actions :deep(.el-button + .el-button),
.composer-buttons :deep(.el-button + .el-button),
.handoff-actions :deep(.el-button + .el-button),
.pending-actions :deep(.el-button + .el-button) {
  margin-inline-start: 0;
}
.workbench-toolbar :deep(.el-button),
.composer :deep(.el-button),
.new-activity :deep(.el-button),
.handoff :deep(.el-button) {
  height: 28px;
  padding: 0 8px;
  border-radius: 5px;
  font-size: 12px;
}
.workbench-icon {
  display: inline-grid;
  place-items: center;
  flex: none;
  width: 30px;
  height: 30px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--text-color-secondary);
  cursor: pointer;
}
.workbench-icon:hover,
.workbench-icon[aria-expanded="true"] {
  color: var(--primary-color);
  background: var(--hover-bg);
}
.workbench-icon:focus-visible,
.session-row:focus-visible,
.pane-resize:focus-visible,
.timeline:focus-visible,
.receipts:focus-visible {
  outline: 2px solid var(--primary-color);
  outline-offset: -2px;
}
[data-tone="attention"] {
  --status-dot: var(--warning-color);
  --status-ink: var(--warning-ink);
}
[data-tone="uncertain"] {
  --status-dot: var(--warning-color);
  --status-ink: var(--text-color-secondary);
}
[data-tone="running"] {
  --status-dot: var(--primary-color);
  --status-ink: color-mix(in srgb, var(--primary-color) 46%, var(--text-color));
}
[data-tone="error"] {
  --status-dot: var(--danger-color);
  --status-ink: color-mix(in srgb, var(--danger-color) 46%, var(--text-color));
}
[data-tone="success"] {
  --status-dot: var(--success-color, var(--el-color-success));
  --status-ink: color-mix(
    in srgb,
    var(--success-color, var(--el-color-success)) 46%,
    var(--text-color)
  );
}
.status-dot {
  display: inline-block;
  width: 6px;
  height: 6px;
  flex: none;
  border-radius: 50%;
  background: var(--status-dot, var(--text-color-secondary));
}
.session-state {
  display: inline-flex;
  gap: 6px;
  align-items: center;
  padding: 3px 8px;
  border: 1px solid transparent;
  border-radius: 5px;
  font-size: 12px;
  color: var(--status-ink);
  background: color-mix(in srgb, var(--text-color-secondary) 10%, transparent);
  white-space: nowrap;
}
.session-state[data-tone="attention"] {
  background: color-mix(in srgb, var(--warning-color) 13%, transparent);
}
.session-state[data-tone="running"] {
  background: color-mix(in srgb, var(--primary-color) 11%, transparent);
}
.session-state[data-tone="success"] {
  background: color-mix(in srgb, var(--success-color) 12%, transparent);
}
.session-state[data-tone="error"] {
  background: color-mix(in srgb, var(--danger-color) 12%, transparent);
}
.session-state[data-tone="uncertain"] {
  border-style: dashed;
  border-color: color-mix(in srgb, var(--warning-color) 50%, transparent);
}
.workbench-body {
  position: relative;
  isolation: isolate;
  display: grid;
  grid-template-columns: var(--nav-track) minmax(0, 1fr) var(--details-track);
  flex: 1;
  min-height: 0;
}
.workbench-nav,
.workbench-details {
  position: relative;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  background: var(--sidebar-bg);
}
.workbench-nav {
  grid-column: 1;
  border-inline-end: 1px solid var(--border-color);
}
.workbench-details {
  grid-column: 3;
  border-inline-start: 1px solid var(--border-color);
}
.navigation-overlay .workbench-nav,
.details-overlay .workbench-details {
  position: absolute;
  grid-column: auto;
  z-index: 2;
  inset-block: 0;
  box-sizing: border-box;
  background-color: var(--sidebar-bg);
  backdrop-filter: blur(var(--ui-blur));
  box-shadow: var(--el-box-shadow-light);
}
.navigation-overlay .workbench-nav {
  inset-inline-start: 0;
  width: min(270px, 85%);
}
.details-overlay .workbench-details {
  inset-inline-end: 0;
  width: min(290px, 85%);
  background-color: var(--card-bg);
}
.pane-scrim {
  position: absolute;
  z-index: 1;
  inset: 0;
  padding: 0;
  border: 0;
  background: rgb(0 0 0 / 16%);
}
.pane-resize {
  position: absolute;
  z-index: 1;
  inset-block: 0;
  width: 6px;
  cursor: col-resize;
}
.pane-resize:hover,
.pane-resize:focus-visible {
  background: color-mix(in srgb, var(--primary-color) 40%, transparent);
}
.nav-resize {
  inset-inline-end: -3px;
}
.details-resize {
  inset-inline-start: -3px;
}
.resizing-pane {
  cursor: col-resize;
}
.panel-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 63px;
  padding: 13px 14px;
  gap: 4px;
}
.panel-heading h2 {
  font-size: 14px;
  font-weight: 700;
  margin: 0;
}
.add-session {
  align-self: stretch;
  margin: 0 14px 12px;
  justify-content: center;
}
.project-filter {
  display: flex;
  padding: 0 14px 14px;
  gap: 6px;
}
.project-filter :deep(.el-select) {
  flex: 1;
  min-width: 0;
}
.session-list,
.details-content {
  min-height: 0;
  overflow: auto;
  padding: 0 9px 16px;
}
.session-group + .session-group {
  margin-top: 16px;
}
.session-group h3 {
  margin: 0 8px 4px;
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--text-color-secondary);
  font-size: 12px;
  font-weight: 600;
}
.session-group h3 span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.session-group h3 svg {
  flex: none;
  color: var(--primary-color);
}
.session-row {
  position: relative;
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  column-gap: 8px;
  row-gap: 1px;
  width: 100%;
  min-width: 0;
  min-height: 46px;
  padding: 7px 9px;
  color: var(--text-color);
  text-align: start;
  font: inherit;
  font-size: 13px;
  background: transparent;
  border: 1px solid transparent;
  border-radius: 6px;
  cursor: pointer;
}
.session-row > .status-dot {
  grid-row: 1 / 3;
  align-self: center;
}
.session-row:hover {
  background: var(--hover-bg);
}
.session-row.selected {
  box-shadow: inset 2px 0 var(--primary-color);
  background: color-mix(in srgb, var(--primary-color) 11%, transparent);
}
.session-name {
  grid-column: 2;
  grid-row: 1;
  min-width: 0;
  font-weight: 600;
}
.session-runtime {
  grid-column: 2;
  grid-row: 2;
  min-width: 0;
  color: var(--text-color-secondary);
  font-size: 11px;
}
.session-meta {
  grid-column: 3;
  grid-row: 1 / 3;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  justify-self: end;
  white-space: nowrap;
}
.session-meta small {
  flex: none;
  color: var(--status-ink);
  font-size: 11px;
}
.unread-count {
  flex: none;
  padding: 0 4px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--primary-color) 14%, transparent);
  font-size: 11px;
  color: var(--primary-color);
}
.details-content {
  padding: 0 15px 14px;
  background: var(--card-bg);
  font-size: 13px;
}
.detail-group {
  padding: 13px 0;
  border-bottom: 1px solid var(--border-color);
}
.details-content h3 {
  margin: 0 0 8px;
  font-size: 13px;
}
.data-block {
  display: grid;
  gap: 8px;
  margin: 0;
}
.data-block > div {
  display: grid;
  grid-template-columns: 56px minmax(0, 1fr);
  gap: 5px;
  min-width: 0;
}
.data-block dt {
  color: var(--text-color-secondary);
  font-size: 12px;
}
.data-block dd {
  margin: 0;
  min-width: 0;
  overflow-wrap: anywhere;
}
.workspace-path {
  width: fit-content;
  max-width: 100%;
  padding: 3px 6px;
  border-radius: 4px;
  background: var(--input-bg);
  color: var(--text-color-secondary);
  font-family: var(--font-family-mono, monospace);
  font-size: 11px;
  overflow-wrap: anywhere;
}
.detail-task-message {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
  overflow: hidden;
  overflow-wrap: anywhere;
  margin: 0 0 7px;
}
.detail-task-status {
  margin: 0 0 4px;
  color: var(--text-color-secondary);
  font-size: 12px;
}
.details-tasks {
  border-bottom: 1px solid var(--border-color);
  padding: 13px 0;
}
.details-tasks h3 {
  margin: 0 0 8px;
  font-size: 13px;
}
.receipt-state {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 2px 6px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--text-color-secondary) 10%, transparent);
  color: var(--status-ink);
  font-size: 12px;
}
.receipt-state[data-tone="attention"] {
  background: color-mix(in srgb, var(--warning-color) 14%, transparent);
}
.receipt-state[data-tone="running"] {
  background: color-mix(in srgb, var(--primary-color) 12%, transparent);
}
.receipt-state[data-tone="success"] {
  background: color-mix(in srgb, var(--success-color) 12%, transparent);
}
.receipt-state[data-tone="error"] {
  background: color-mix(in srgb, var(--danger-color) 12%, transparent);
}
.receipt-state[data-tone="uncertain"] {
  background: color-mix(in srgb, var(--warning-color) 8%, transparent);
  border: 1px dashed color-mix(in srgb, var(--warning-color) 50%, transparent);
  color: var(--text-color-secondary);
}
.detail-task-source {
  margin-top: 10px;
}
.detail-muted {
  color: var(--text-color-secondary);
}
.details-tasks :deep(.el-button) {
  margin-top: 10px;
}
.receipt-summary > div {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}
.workbench-main {
  grid-column: 2;
  background: var(--reading-bg);
  min-height: 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
  overflow-x: hidden;
}
.timeline {
  min-height: 0;
  overflow: auto;
  flex: 1;
  padding: 23px var(--workspace-gutter) 14px;
  scrollbar-gutter: stable both-edges;
}
.timeline-content {
  max-width: var(--conversation-width);
  min-width: 0;
  margin-inline: auto;
}
.timeline-turn {
  display: grid;
  gap: 6px;
  margin-bottom: 15px;
}
.dispatch-divider {
  display: flex;
  align-items: center;
  gap: 7px;
  color: var(--text-color-secondary);
  font-size: 12px;
  margin: 3px 0 6px;
}
.dispatch-divider svg {
  color: var(--primary-color);
}
.dispatch-divider::after {
  content: "";
  flex: 1;
  height: 1px;
  background: var(--border-color);
}
.timeline-content > .timeline-event {
  margin-bottom: 6px;
}
.pending-group {
  display: grid;
  gap: 8px;
  margin-block: 8px;
}
.pending-group > .receipts {
  margin-block: 0;
}
.receipts {
  display: grid;
  gap: 6px;
  margin-block: 8px;
}
.event-text {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  margin-top: 4px;
}
.approval-card,
.receipt {
  min-width: 0;
  padding: 8px 10px;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  background: var(--card-bg);
}
.approval-card {
  padding: 0;
  border-color: color-mix(
    in srgb,
    var(--warning-color) 55%,
    var(--border-color)
  );
  font-size: 13px;
  overflow-wrap: anywhere;
}
.approval-status {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 7px 11px;
  border-radius: 7px 7px 0 0;
  background: color-mix(in srgb, var(--warning-color) 14%, transparent);
  color: var(--text-color);
  font-size: 12px;
  font-weight: 600;
}
.approval-body {
  padding: 9px 11px 10px;
}
.approval-status svg {
  color: var(--warning-color);
}
.approval-paths {
  margin: 6px 0;
  padding-inline-start: 17px;
}
.approval-truncation {
  margin: 6px 0;
  color: var(--text-color);
}
.approval-command {
  margin: 6px 0;
  padding: 8px 9px;
  max-height: 12rem;
  overflow: auto;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  border-radius: 5px;
  background: var(--input-bg);
  font-size: 12px;
}
.approval-command-full {
  max-height: 45vh;
}
.approval-card summary {
  cursor: pointer;
  color: var(--text-color-secondary);
}
.receipt {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 4px 10px;
  font-size: 12px;
  overflow-wrap: anywhere;
}
.timeline :deep([data-task]:focus-visible),
.timeline :deep(.task-highlight) {
  outline: 1px solid var(--primary-color);
  outline-offset: -1px;
  scroll-margin-block: 9px;
}
.receipt-message {
  min-width: 100px;
  flex: 1;
}
.approval-actions,
.composer-actions,
.composer-buttons,
.new-activity {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
}
.approval-actions {
  justify-content: flex-end;
  margin-top: 8px;
}
.pending-actions {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
}
.pending-actions :deep(.el-button) {
  border-color: color-mix(
    in srgb,
    var(--warning-color) 42%,
    var(--border-color)
  );
  background: color-mix(in srgb, var(--warning-color) 10%, transparent);
  color: var(--warning-ink);
}
.new-activity {
  justify-content: center;
  padding: 3px var(--workspace-gutter);
}
.new-activity :deep(.el-button + .el-button) {
  margin-inline-start: 0;
}
.composer {
  flex: none;
  width: 100%;
  max-width: calc(var(--conversation-width) + 2 * var(--workspace-gutter));
  box-sizing: border-box;
  margin-inline: auto;
  padding: 8px var(--workspace-gutter) 13px;
}
.conversation-empty .timeline {
  display: none;
}
.conversation-empty .composer {
  margin-block: auto;
}
.composer-heading {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 6px 12px;
  margin: 0 4px 8px;
}
.composer-heading strong {
  font-size: 14px;
}
.composer-heading span {
  display: inline-flex;
  align-items: center;
  min-width: 0;
  gap: 5px;
  overflow-wrap: anywhere;
  color: var(--text-color-secondary);
  font-size: 12px;
}
.composer-heading svg {
  flex: none;
}
.composer-input {
  padding: 7px;
  border: 1px solid var(--border-color);
  border-radius: 9px;
  background: var(--input-bg);
}
.composer-input:focus-within {
  border-color: var(--primary-color);
}
.composer textarea {
  display: block;
  width: 100%;
  box-sizing: border-box;
  min-height: 40px;
  max-height: min(135px, 23vh);
  padding: 4px 6px;
  resize: none;
  border: 0;
  outline: none;
  background: transparent;
  color: var(--text-color);
  font: inherit;
  font-size: 14px;
  line-height: 1.5;
}
.composer textarea::placeholder {
  color: var(--text-color-secondary);
}
.composer-actions {
  justify-content: space-between;
  padding-top: 5px;
}
.composer-context {
  display: flex;
  gap: 6px;
  align-items: center;
  flex-wrap: wrap;
}
.composer-context > small {
  padding-inline: 4px;
}
.composer-context :deep(.el-button) {
  padding-inline: 6px;
}
.composer-buttons {
  margin-inline-start: auto;
}
.handoff {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 12px;
  padding: 10px 12px;
  border: 1px solid var(--border-color);
  border-radius: 9px;
  background: var(--card-bg);
}
.handoff-copy {
  min-width: 0;
}
.handoff-copy strong {
  font-size: 14px;
}
.handoff-copy p {
  margin: 4px 0 0;
  color: var(--text-color-secondary);
  font-size: 12px;
  line-height: 1.5;
}
.handoff-copy .handoff-note {
  color: var(--warning-ink);
}
.handoff-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  margin-inline-start: auto;
}
.workbench-error {
  color: var(--danger-color);
  padding: 8px 14px;
  overflow-wrap: anywhere;
}
.empty-hint {
  margin: 8px;
  font-size: 13px;
}
.workbench-dialog {
  display: grid;
  gap: 14px;
}
.workbench-dialog label {
  display: grid;
  gap: 6px;
}
.workbench-dialog p {
  margin: 0;
}
.dialog-section {
  display: grid;
  gap: 8px;
}
.dialog-section + .dialog-section {
  padding-top: 12px;
  border-top: 1px solid var(--border-color);
}
.dialog-section h3 {
  margin: 0;
  font-size: 13px;
}
.dialog-note {
  color: var(--text-color-secondary);
  font-size: 12px;
  line-height: 1.5;
}
.project-path,
.session-lookup {
  display: flex;
  gap: 8px;
  margin-top: 6px;
}
.policy-thresholds {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}
@media (max-width: 759px) {
  .agent-workbench {
    --workspace-gutter: 10px;
  }
  .workbench-toolbar {
    gap: 7px;
    min-height: 56px;
    padding: 8px 10px;
  }
  .workbench-title strong {
    font-size: 15px;
  }
  .panel-heading {
    min-height: 54px;
    padding: 10px 12px;
  }
  .timeline {
    padding-top: 16px;
  }
  .composer {
    padding-bottom: 10px;
  }
}
@media (max-width: 620px) {
  .workbench-toolbar {
    align-items: center;
    row-gap: 4px;
  }
  .workbench-title {
    flex: 1 1 120px;
  }
  .toolbar-actions {
    flex-basis: 100%;
    justify-content: flex-end;
  }
}
</style>
