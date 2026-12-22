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
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import {
  ArrowLeft,
  ExternalLink,
  FolderOpen,
  List,
  Plus,
  RefreshCw,
  Send,
  ShieldCheck,
  Square,
} from "lucide-vue-next";
import { ElMessageBox } from "element-plus";
import BaseDialog from "@/components/common/BaseDialog.vue";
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
  ExternalApprovalSettings,
  ExternalNativeState,
} from "@/shared/runtime/external-agents";
import ExternalAgentQuestionForm from "./ExternalAgentQuestionForm.vue";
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
const navigation = ref(true);
const error = ref("");
const observationError = ref("");
const dialogError = ref("");
const timelines = ref<Record<string, ExternalAgentEvent[]>>({});
const receipts = ref<Record<string, ExternalAgentReceipt[]>>({});
const nativeStates = ref<Record<string, ExternalNativeState>>({});
const terminalResumeCommands = ref<Record<string, string | undefined>>({});
const codexControl = ref<Record<string, boolean>>({});
const codexActiveTurns = ref<Record<string, string | null | undefined>>({});
const approvals = ref<Record<string, ExternalApproval[]>>({});
const questions = ref<Record<string, ExternalAgentQuestion[]>>({});
const previews = ref<
  Record<string, { taskId?: string; text: string } | undefined>
>({});
const cursors = new Map<string, number>();
const unread = ref<Record<string, number>>({});
const timeline = ref<HTMLElement>();
const approvalsPanel = ref<HTMLElement>();
const questionsPanel = ref<HTMLElement>();
const answering = ref("");
const draft = ref("");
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
const deciding = ref("");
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
const nativeActionLabel = computed(() => {
  switch (capabilities.value.native) {
    case "codex":
      return "打开 Codex";
    case "attach":
      return "复制接管命令";
    case "resume":
      return terminalResumeCommand.value && "复制 AGY 续聊命令";
  }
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
const selectedPreview = computed(() => previews.value[selection.value]);
const canSend = computed(
  () => !!selected.value && capabilities.value.nextMessage !== "terminal"
);
const nativeCanStop = computed(
  () =>
    capabilities.value.stop === "session" &&
    ["working", "waiting"].includes(nativeStates.value[selection.value])
);
const runtimeLabels: Record<ExternalAgentRuntimeKind, string> = {
  codex: "Codex Desktop",
  "claude-managed": "Claude Code · 新建文本会话",
  "claude-background": "Claude Code · 关联原生后台",
  "claude-acp": "Claude Code · ACP 会话",
  "agy-acp": "Antigravity · ACP 会话",
  "dsh-acp": "DSH · ACP 会话",
};
const projects = computed(() => [
  ...new Set(links.value.map((item) => item.project)),
]);
const visibleLinks = computed(() =>
  links.value.filter(
    (item) => !projectFilter.value || item.project === projectFilter.value
  )
);
const events = computed(() => timelines.value[selection.value] ?? []);
const activeCodexTurn = computed(() => {
  if (!codexControl.value[selection.value]) return;
  const active = codexActiveTurns.value[selection.value];
  if (active !== undefined) return active ?? undefined;
  for (let index = events.value.length - 1; index >= 0; index--) {
    const latest = events.value[index];
    if (latest?.kind !== "start") continue;
    if (
      latest.turnId &&
      !events.value.some(
        (event) =>
          event.turnId === latest.turnId &&
          ["end", "cancel", "error"].includes(event.kind)
      )
    )
      return latest.turnId;
    return;
  }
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
  return turns;
});
const taskFocus = computed(() =>
  typeof route.query.taskId === "string" ? route.query.taskId : ""
);
const focusedReceipt = computed(() =>
  messages.value.find((item) => item.taskId === taskFocus.value)
);
const sourceChat = computed(
  () => focusedReceipt.value?.sourceSessionId ?? selected.value?.sourceSessionId
);
const visibleReceipts = computed(() =>
  messages.value.filter(
    (item) =>
      !["completed", "cancelled"].includes(item.status) ||
      item.taskId === taskFocus.value
  )
);
const stateLabels: Record<ExternalAgentReceipt["status"], string> = {
  sending: "正在发送",
  queued: "已入队",
  running: "已被本轮接收",
  awaiting_approval: "等待审批",
  awaiting_input: "等待回答",
  stopping: "正在停止",
  completed: "本轮已完成",
  cancelled: "本轮已停止",
  uncertain: "待核对",
  failed: "发送或执行失败",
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
  if (receipts.value[id]?.some((receipt) => receipt.status === "stopping"))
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
    !!codexActiveTurns.value[id] ||
    (codexActiveTurns.value[id] !== null && latest?.kind === "start") ||
    receipts.value[id]?.some((receipt) => receipt.status === "running");
  if (active) return "执行中";
  if (
    receipts.value[id]?.some((receipt) =>
      ["sending", "queued"].includes(receipt.status)
    )
  )
    return "有待接收消息";
  return latest ? "空闲" : "等待活动";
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

function showPending(panel?: HTMLElement) {
  panel?.scrollIntoView({ block: "nearest" });
  panel?.focus({ preventScroll: true });
}

function focusTask() {
  if (!taskFocus.value) return false;
  const target = [
    ...(timeline.value?.querySelectorAll<HTMLElement>("[data-task]") ?? []),
  ].find((item) => item.dataset.task === taskFocus.value);
  if (!target) return false;
  target.scrollIntoView({ block: "nearest" });
  return true;
}

async function read(linkId: string) {
  if (!linkId || watching.has(linkId) || disposed) return;
  watching.add(linkId);
  try {
    const page = await callExternalAgent("externalAgents.read", {
      linkId,
      after: cursors.get(linkId),
      watchApprovals: linkId === selection.value,
      taskId:
        linkId === selection.value ? taskFocus.value || undefined : undefined,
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
    approvals.value[linkId] = page.approvals ?? [];
    questions.value[linkId] = page.questions ?? [];
    codexControl.value[linkId] = page.codexControlAvailable ?? false;
    codexActiveTurns.value[linkId] = page.codexActiveTurnId;
    if (page.nativeState) nativeStates.value[linkId] = page.nativeState;
    previews.value[linkId] = page.preview;
    if (current) observationError.value = page.observationError ?? "";
    if (page.events.length) {
      timelines.value[linkId] = [
        ...(timelines.value[linkId] ?? []),
        ...page.events,
      ];
      if (!current || (!atBottom && !firstRead))
        unread.value[linkId] = (unread.value[linkId] ?? 0) + page.events.length;
    }
    if (current) {
      await nextTick();
      if (
        linkId === selection.value &&
        (atBottom || firstRead) &&
        !(firstRead && focusTask())
      )
        scrollEnd();
      if (
        focusedPanel &&
        linkId === selection.value &&
        document.activeElement === document.body
      )
        (focusedPanel.isConnected ? focusedPanel : timeline.value)?.focus({
          preventScroll: true,
        });
    }
  } catch (cause) {
    if (linkId === selection.value) observationError.value = messageOf(cause);
  } finally {
    watching.delete(linkId);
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
watch(taskFocus, async () => {
  await nextTick();
  focusTask();
});
watch(selection, async (id) => {
  if (projectFilter.value && selected.value?.project !== projectFilter.value)
    projectFilter.value = "";
  error.value = "";
  observationError.value = "";
  notice.value = "";
  draft.value = drafts.get(id) ?? "";
  await nextTick();
  if (!focusTask()) scrollEnd();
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
  permissionChat.value = selected.value?.sourceSessionId ?? "";
  permissionAgent.value = selected.value?.dispatchAgentId ?? "";
  mode.value = "approval";
  dialogError.value = "";
  loadingDialog.value = true;
  try {
    const [chat, savedAgents, policy, channel] = await Promise.all([
      backendSessionsClient.list(),
      backendAgentsClient.list(),
      hasCallbacks
        ? callExternalAgent("externalAgents.approvalPolicy", {})
        : undefined,
      hasCallbacks
        ? approvalSettingsClient.read().catch(() => undefined)
        : undefined,
    ]);
    conversations.value = chat.sessions;
    agents.value = savedAgents.agents.map((agent) => ({
      id: agent.id,
      name: agent.displayName || agent.name,
    }));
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

async function decide(
  approval: ExternalApproval,
  decision: "approve" | "deny"
) {
  const linkId = selection.value;
  if (!linkId || deciding.value) return;
  error.value = "";
  if (approvalsPanel.value?.contains(document.activeElement))
    approvalsPanel.value.focus({ preventScroll: true });
  deciding.value = approval.id;
  try {
    await callExternalAgent("externalAgents.decide", {
      linkId,
      approvalId: approval.id,
      decision,
    });
    void read(linkId);
  } catch (cause) {
    error.value = messageOf(cause);
  } finally {
    deciding.value = "";
  }
}

async function answerQuestion(
  question: ExternalAgentQuestion,
  answers?: ExternalAgentAnswers
) {
  const linkId = selection.value;
  if (!linkId || answering.value) return;
  error.value = "";
  if (questionsPanel.value?.contains(document.activeElement))
    questionsPanel.value.focus({ preventScroll: true });
  answering.value = question.id;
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
    answering.value = "";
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
    const nativeId = link.session.nativeId;
    const command =
      native === "resume"
        ? terminalResumeCommand.value
        : nativeId && /^[a-f0-9]{8}$/i.test(nativeId)
          ? `claude attach ${nativeId}`
          : undefined;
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
  const id = link.session.id;
  if (!id || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) return;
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
    if (!taskId && result.status !== "stopped" && result.status !== "idle")
      error.value = "Claude Code 尚未确认停止，请在原生会话核对。";
    void read(link.id);
  } catch (cause) {
    error.value = messageOf(cause);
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
  <div class="agent-workbench" :class="{ 'navigation-hidden': !navigation }">
    <header class="workbench-toolbar">
      <el-button
        text
        :icon="List"
        aria-label="切换会话导航"
        :aria-expanded="navigation"
        @click="navigation = !navigation"
      />
      <div class="workbench-title">
        <strong>{{ selected?.session.title ?? "智能体工作台" }}</strong>
        <small v-if="selected" :title="selected.project"
          >{{ basename(selected.project) }} · {{ selected.executor }}</small
        >
      </div>
      <span v-if="selected" class="session-state">{{
        state(selected.id)
      }}</span>
      <div class="toolbar-actions">
        <el-button
          v-if="sourceChat"
          text
          :icon="ArrowLeft"
          @click="
            router.push({
              path: '/llm-chat',
              query: {
                sessionId: sourceChat,
                nodeId: focusedReceipt?.sourceNodeId,
              },
            })
          "
          >来源 Chat</el-button
        >
        <el-button
          v-if="nativeActionLabel"
          text
          :icon="ExternalLink"
          :disabled="!selected || opening"
          @click="openNative"
          >{{ nativeActionLabel }}</el-button
        >
        <el-button
          v-if="nativeCanStop"
          text
          :icon="Square"
          :loading="stopping === selection"
          @click="stop()"
          >停止会话</el-button
        >
        <el-button v-if="canSend" text :icon="ShieldCheck" @click="openApproval"
          >执行审批</el-button
        >
        <el-button :icon="Plus" type="primary" @click="beginLink"
          >添加会话</el-button
        >
      </div>
    </header>

    <aside v-show="navigation" class="workbench-nav" aria-label="会话导航">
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
        <button
          v-for="link in visibleLinks"
          :key="link.id"
          class="session-row"
          :class="{ selected: link.id === selection }"
          :aria-current="link.id === selection ? 'true' : undefined"
          @click="select(link.id)"
        >
          <span class="session-name">{{ link.session.title }}</span>
          <small>{{ basename(link.project) }} · {{ state(link.id) }}</small>
          <span
            v-if="unread[link.id]"
            class="unread-count"
            :aria-label="`${unread[link.id]} 条新活动`"
            >{{ unread[link.id] }}</span
          >
        </button>
        <p v-if="!visibleLinks.length" class="empty-hint">
          添加会话后，可在这里按项目切换。
        </p>
      </div>
    </aside>

    <main class="workbench-main">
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
        @scroll.passive="nearTimelineEnd() && (unread[selection] = 0)"
      >
        <p v-if="!events.length" class="empty-hint">
          {{
            selected
              ? "会话有新消息或活动时，会显示在这里。"
              : "从左侧选择会话，或添加外部会话。"
          }}
        </p>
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
          <article
            v-for="event in turn"
            :key="event.position"
            class="timeline-event"
            :class="[
              { focused: event.taskId && event.taskId === taskFocus },
              `event-${event.kind}`,
            ]"
            :data-task="event.taskId"
          >
            <header>
              <strong>{{ eventLabel(event) }}</strong
              ><time :datetime="event.at">{{ formatTime(event.at) }}</time>
            </header>
            <details v-if="event.text.length > 1200 || event.kind === 'tool'">
              <summary>
                {{ event.text.slice(0, 120)
                }}{{ event.text.length > 120 ? "…" : "" }}
              </summary>
              <div class="event-text">{{ event.text }}</div>
            </details>
            <div v-else-if="event.text" class="event-text">
              {{ event.text }}
            </div>
          </article>
        </section>
        <article
          v-if="
            selectedPreview &&
            (!selectedPreview.taskId ||
              !events.some(
                (event) =>
                  event.taskId === selectedPreview?.taskId &&
                  event.kind === 'assistant'
              ))
          "
          class="timeline-event event-assistant"
          :data-task="selectedPreview.taskId"
        >
          <header>
            <strong>{{ selected?.executor }} · 正在回复</strong>
          </header>
          <div class="event-text">{{ selectedPreview.text }}</div>
        </article>
        <section
          v-if="questions[selection]?.length"
          ref="questionsPanel"
          class="receipts question-list"
          aria-label="待回答"
          tabindex="-1"
        >
          <ExternalAgentQuestionForm
            v-for="question in questions[selection]"
            :key="question.id"
            :question="question"
            :busy="!!answering"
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
            class="receipt"
            :data-task="approval.taskId"
          >
            <strong>{{ approval.title }}</strong>
            <div v-if="approval.reviewReason" class="event-text">
              {{ approval.reviewReason }}
            </div>
            <div v-for="path in approval.paths" :key="path" class="event-text">
              {{ path }}
            </div>
            <div v-if="approval.command" class="event-text">
              {{ approval.command }}
            </div>
            <details v-if="approval.change">
              <summary>请求修改的内容</summary>
              <div class="event-text">{{ approval.change }}</div>
            </details>
            <div class="composer-actions">
              <el-button
                size="small"
                :disabled="!!deciding"
                @click="decide(approval, 'deny')"
                >{{ approval.denyLabel ?? "拒绝" }}</el-button
              >
              <el-button
                v-if="approval.canApprove"
                type="primary"
                size="small"
                :disabled="!!deciding"
                @click="decide(approval, 'approve')"
                >允许一次</el-button
              >
            </div>
          </article>
        </section>
        <section
          v-if="visibleReceipts.length"
          class="receipts"
          aria-label="发送回执"
        >
          <div
            v-for="item in visibleReceipts"
            :key="item.taskId"
            class="receipt"
            :class="{ focused: item.taskId === taskFocus }"
            :data-task="item.taskId"
          >
            <strong>{{
              localQueue && item.status === "queued"
                ? item.queuePosition
                  ? `队列第 ${item.queuePosition} 位`
                  : "等待发送"
                : stateLabels[item.status]
            }}</strong>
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
              v-else-if="item.needsNativeOpen && item.status === 'queued'"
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
              >{{ item.status === "queued" ? "撤回" : "停止本轮" }}</el-button
            >
          </div>
        </section>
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
        <label for="external-agent-message">{{
          selected ? `发给 ${selected.executor}` : "发送消息"
        }}</label>
        <textarea
          id="external-agent-message"
          :value="draft"
          :disabled="!selected"
          maxlength="12000"
          rows="3"
          placeholder="输入下一轮要求"
          @input="editDraft(($event.target as HTMLTextAreaElement).value)"
          @keydown.ctrl.enter.prevent="send()"
        />
        <div class="composer-actions">
          <small>{{
            selected
              ? localQueue
                ? "下一轮发送 · 由 AIO Hub 排队"
                : "下一轮发送 · 由 Codex 接收"
              : "选择会话后可发送"
          }}</small>
          <el-button
            v-if="interruptibleTurn"
            :disabled="!draft.trim() || !!sending || !!stopping"
            @click="send(interruptibleTurn)"
            >中断后发送</el-button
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
            >发送</el-button
          >
        </div>
      </form>
      <div v-else class="composer">
        在 Claude Code 终端继续对话，新的活动会显示在这里。
      </div>
    </main>
  </div>

  <BaseDialog
    v-model="dialogOpen"
    :title="mode === 'link' ? '添加外部会话' : '执行审批'"
    width="480px"
  >
    <div v-if="mode === 'link'" class="workbench-dialog">
      <label
        >执行方式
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
      <p v-if="capabilities.approval === 'none'">此会话仅处理文本消息。</p>
      <p v-else-if="selected && codexControl[selected.id]">
        Codex 发到工作台的命令审批逐项确认。其他审批可在 Codex 处理。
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
      <p v-else>执行审批由原生会话处理。需要确认时，请打开对应会话操作。</p>
      <template v-if="selected">
        <label
          >允许派工的来源 Chat
          <el-select v-model="permissionChat" filterable placeholder="选择会话">
            <el-option
              v-for="item in conversations"
              :key="item.id"
              :label="item.name"
              :value="item.id"
            />
          </el-select>
        </label>
        <label
          >允许派工的智能体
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
      <template v-else-if="selected">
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
    </template>
  </BaseDialog>
</template>

<style scoped>
.agent-workbench {
  display: grid;
  grid-template: auto minmax(0, 1fr) / minmax(175px, 245px) minmax(0, 1fr);
  height: 100%;
  color: var(--text-color);
}
.agent-workbench.navigation-hidden {
  grid-template-columns: 0 minmax(0, 1fr);
}
.workbench-toolbar {
  grid-column: 1 / -1;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--border-color);
  background: var(--container-bg);
  flex-wrap: wrap;
}
.workbench-title {
  min-width: 0;
  display: grid;
  gap: 3px;
  flex: 1;
}
.workbench-title strong,
.workbench-title small,
.session-name,
.receipt-message {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
small,
.empty-hint,
time {
  color: var(--text-color-secondary);
}
.toolbar-actions {
  display: flex;
  gap: 5px;
  flex-wrap: wrap;
}
.toolbar-actions :deep(.el-button + .el-button) {
  margin-left: 0;
}
.session-state {
  font-size: 12px;
  color: var(--text-color-secondary);
  white-space: nowrap;
}
.workbench-nav {
  display: flex;
  flex-direction: column;
  min-width: 0;
  border-right: 1px solid var(--border-color);
  background: var(--sidebar-bg);
}
.project-filter {
  display: flex;
  padding: 10px;
  gap: 4px;
}
.session-list {
  overflow: auto;
  padding: 0 8px 12px;
}
.session-row {
  position: relative;
  display: grid;
  width: 100%;
  min-width: 0;
  gap: 4px;
  padding: 10px 25px 10px 10px;
  color: var(--text-color);
  text-align: left;
  font: inherit;
  background: transparent;
  border: 1px solid transparent;
  border-radius: 6px;
  cursor: pointer;
}
.session-row:hover,
.session-row.selected {
  background: color-mix(in srgb, var(--primary-color) 12%, transparent);
}
.session-row.selected,
.focused {
  border-color: var(--primary-color);
}
.session-name {
  font-weight: 600;
}
.unread-count {
  position: absolute;
  right: 8px;
  top: 10px;
  font-size: 11px;
  color: var(--primary-color);
}
.workbench-main {
  min-height: 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
}
.timeline {
  min-height: 0;
  overflow: auto;
  flex: 1;
  padding: 16px clamp(12px, 3vw, 38px);
}
.timeline-event,
.timeline-turn,
.receipts {
  max-width: 850px;
  margin: 0 auto 8px;
}
.question-list {
  display: grid;
  gap: 8px;
}
.timeline-turn {
  border-inline-start: 1px solid var(--border-color);
  padding-inline-start: 8px;
  margin-bottom: 18px;
}
.timeline-event {
  border: 1px solid transparent;
  padding: 8px 12px;
  border-radius: 8px;
}
.timeline-event.focused,
.receipt.focused {
  border-color: var(--primary-color);
}
.event-user,
.event-assistant {
  background: var(--card-bg);
}
.event-tool,
.event-files,
.event-plan {
  border-left-color: var(--border-color);
}
.timeline-event header,
.receipt {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 6px 12px;
}
.timeline-event strong,
.receipt strong {
  font-size: 13px;
}
.timeline-event time {
  font-size: 11px;
}
.event-text {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  margin-top: 4px;
}
summary {
  cursor: pointer;
  color: var(--text-color-secondary);
}
.receipt {
  margin: 4px 0;
  padding: 6px 10px;
  border: 1px solid var(--border-color);
  border-radius: 6px;
  background: var(--container-bg);
}
.receipt-message {
  min-width: 100px;
  flex: 1;
}
.composer {
  display: grid;
  gap: 8px;
  padding: 12px clamp(12px, 3vw, 38px);
  border-top: 1px solid var(--border-color);
  background: var(--container-bg);
}
.composer textarea {
  width: 100%;
  resize: vertical;
  min-height: 62px;
  max-height: 230px;
  box-sizing: border-box;
  font: inherit;
  color: var(--text-color);
  background: var(--input-bg);
  border: 1px solid var(--border-color);
  border-radius: 6px;
  padding: 8px 10px;
}
.composer-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.new-activity {
  align-self: center;
  margin: 4px;
}
.workbench-error {
  color: var(--danger-color);
  padding: 8px 14px;
}
.empty-hint {
  margin: 10px;
}
.workbench-dialog {
  display: grid;
  gap: 12px;
}
.workbench-dialog label {
  display: grid;
  gap: 6px;
}
.workbench-dialog p {
  margin: 0;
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
@media (max-width: 720px) {
  .agent-workbench {
    grid-template-columns: minmax(128px, 31%) minmax(0, 1fr);
  }
  .toolbar-actions {
    flex-basis: 100%;
  }
}
</style>
