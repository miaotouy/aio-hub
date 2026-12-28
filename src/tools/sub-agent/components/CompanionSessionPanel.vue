<!-- Copyright 2026 miaotouy(Github@miaotouy) -->
<!-- SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { ExternalLink, PictureInPicture2, Send } from "lucide-vue-next";
import CompanionTaskHistory from "./CompanionTaskHistory.vue";
import SubAgentApprovals from "./SubAgentApprovals.vue";
import { useCompanionReply } from "../composables/useCompanionReply";
import { confirmCancelTask } from "../composables/confirmCancelTask";
import type { BackgroundTaskState } from "@/services/background-tasks/types";
import { subAgentTasks } from "@/services/backend-sub-agents-client";
import Avatar from "@/components/common/Avatar.vue";
import MessageContent from "@/tools/llm-chat/components/message/MessageContent.vue";
import { textMessageParts } from "@/shared/chat/content";
import { formatDateTime } from "@/utils/time";
import MessageList from "@/tools/llm-chat/components/message/MessageList.vue";
import { useLlmChatStore } from "@/tools/llm-chat/stores/llmChatStore";
import { useChatWorkspace } from "@/tools/llm-chat/composables/ui/useChatWorkspace";
import { useWindowSyncBus } from "@/composables/useWindowSyncBus";
import { useAgentStore } from "@/tools/agent-manager/stores/agentStore";
import { resolveAgentAvatarPath } from "@/tools/agent-manager/utils/agentAssetUtils";
import { customMessage } from "@/utils/customMessage";
import { useCompanionSessionContent } from "../composables/useCompanionSessionContent";
import type { ChatPanelDescriptor } from "@/tools/llm-chat/types/workspace";
import {
  getOriginDisplayName,
  getTaskStatePresentation,
  getTaskPreview,
  isActiveTaskState,
} from "./backgroundTaskPresentation";
const props = withDefaults(
  defineProps<{ panel: ChatPanelDescriptor; active?: boolean }>(),
  { active: true }
);
const {
  childSessionId,
  taskSnapshot,
  taskRequest,
  result,
  sessionIndex,
  sessionDetail,
  messages,
  isLoading,
  errorMessage,
  refresh,
} = useCompanionSessionContent(() => ({
  childSessionId: props.panel.childSessionId!,
  taskId: props.panel.taskId,
}));
const chatStore = useLlmChatStore();
const agentStore = useAgentStore();
const workspace = useChatWorkspace();
const bus = useWindowSyncBus();
const messageListRef = ref<InstanceType<typeof MessageList>>();
const agentName = computed(() =>
  taskSnapshot.value
    ? getOriginDisplayName(taskSnapshot.value.targetAgent)
    : props.panel.title || "子会话"
);
const avatarSrc = computed(() =>
  resolveAgentAvatarPath(
    agentStore.getAgentById(taskSnapshot.value?.targetAgent.actorId || "")
  )
);
const statePresentation = computed(() =>
  getTaskStatePresentation(taskSnapshot.value?.state ?? "created")
);
const stateSummary = computed(() => {
  const task = taskSnapshot.value;
  if (!task) return "";
  return isActiveTaskState(task.state)
    ? getTaskPreview(task)
    : formatDateTime(task.createdAt, "MM-dd HH:mm:ss");
});
// Keep the original reply's parent chain for file and workspace references.
const delivery = computed(() => {
  if (result.value.kind !== "available") return null;
  const node = sessionDetail.value?.nodes[result.value.nodeId];
  return node
    ? { ...node, content: textMessageParts(result.value.text) }
    : null;
});
const taskTitle = computed(
  () => taskRequest.value?.trim().split(/\r?\n/, 1)[0] || "子任务"
);
const { draft, submit, submission, receipt, guidanceSaved, syncError } =
  useCompanionReply(childSessionId, taskSnapshot);
const selectedActive = computed(
  () => taskSnapshot.value && isActiveTaskState(taskSnapshot.value.state)
);
const waiting = ref<string>();
const latest = ref<{
  id: string;
  createdAt: string;
  state: BackgroundTaskState;
}>();
const hasActive = ref(false);
function updateRelated() {
  const tasks = subAgentTasks.childActivity(childSessionId.value);
  waiting.value = tasks.find((t) => t.state === "awaiting_approval")?.taskId;
  hasActive.value = tasks.some((t) => isActiveTaskState(t.state));
  const newest = tasks[0];
  latest.value = newest && {
    id: newest.taskId,
    createdAt: newest.createdAt,
    state: newest.state,
  };
}
const releaseRelated = subAgentTasks.subscribe(updateRelated);
watch(childSessionId, updateRelated, { immediate: true });
const related = computed(() => {
  const selected = props.panel.taskId;
  if (waiting.value && waiting.value !== selected)
    return { id: waiting.value, label: "有任务待审批" };
  const sent = receipt.value;
  const newest = latest.value;
  if (
    sent &&
    sent.taskId !== selected &&
    !subAgentTasks.getSnapshot(sent.taskId)
  )
    return {
      id: sent.taskId,
      label: sent.queued ? "已排队 · 查看本轮" : "已发送 · 查看本轮",
    };
  if (
    !newest ||
    newest.id === selected ||
    !taskSnapshot.value ||
    newest.createdAt < taskSnapshot.value.createdAt
  )
    return null;
  if (newest.id === sent?.taskId)
    return {
      id: newest.id,
      label: `${getTaskStatePresentation(newest.state).label} · 查看本轮`,
    };
  return { id: newest.id, label: "查看最新任务" };
});
function selectTask(taskId: string) {
  if (props.panel.taskId === taskId) return;
  const { sourceSessionId, placement, windowLabel, title } = props.panel;
  void workspace
    .openPanel("companion", {
      childSessionId: childSessionId.value,
      taskId,
      sourceSessionId,
      placement,
      windowLabel,
      title,
    })
    .catch(() => {});
}
const view = ref<"result" | "process" | null>(null);
const processScrollTop = ref<number>();
const keepResultMounted = ref(false);
const completed = computed(() => taskSnapshot.value?.state === "completed");
watch([childSessionId, () => props.panel.taskId], () => {
  view.value = null;
  processScrollTop.value = undefined;
  keepResultMounted.value = false;
});
watch(taskSnapshot, (task) => {
  if (task && task.taskId === props.panel.taskId && !view.value)
    view.value =
      task.state === "completed" && result.value.kind !== "empty"
        ? "result"
        : "process";
});
function showResult() {
  processScrollTop.value =
    messageListRef.value?.getScrollElement()?.scrollTop ??
    processScrollTop.value;
  view.value = "result";
}
function showProcess() {
  if (view.value === "result") keepResultMounted.value = true;
  view.value = "process";
}
const closeCompanion = () =>
  workspace.closePanel(props.panel.id, props.panel.sourceSessionId);
function readPosition() {
  return (
    messageListRef.value?.getScrollElement()?.scrollTop ??
    processScrollTop.value ??
    props.panel.scrollTop ??
    0
  );
}
function rememberReading() {
  return workspace.dispatch({
    kind: "reading",
    sessionId: props.panel.sourceSessionId,
    panelId: props.panel.id,
    scrollTop: readPosition(),
  });
}
const releaseFlusher = workspace.registerViewFlush(rememberReading);
onBeforeUnmount(() => {
  releaseRelated();
  releaseFlusher();
  void rememberReading().catch(() => {});
});
watch(
  () => props.active,
  async (active) => {
    if (!active) {
      await rememberReading();
      return;
    }
    await nextTick();
    const element = messageListRef.value?.getScrollElement();
    if (element && props.panel.scrollTop !== undefined)
      element.scrollTop = props.panel.scrollTop;
  }
);
watch(messageListRef, async (list) => {
  if (!list) return;
  await nextTick();
  const element = messageListRef.value?.getScrollElement();
  const top = processScrollTop.value ?? props.panel.scrollTop;
  if (element && top !== undefined) element.scrollTop = top;
});
function movePanel() {
  workspace.run({
    kind: "place",
    sessionId: props.panel.sourceSessionId,
    panelId: props.panel.id,
    placement: props.panel.placement === "pane" ? "pip" : "pane",
    windowLabel: bus.windowLabel,
    scrollTop: readPosition(),
  });
}
async function jumpToFullSession() {
  try {
    await chatStore.switchSession(childSessionId.value);
    closeCompanion();
    if (props.panel.placement === "pane") workspace.setExpanded(false);
  } catch {
    customMessage.error("打开子会话失败，请从任务中心重试");
  }
}
</script>
<template>
  <aside
    class="companion-sheet"
    role="complementary"
    aria-label="子会话伴生视图"
  >
    <header class="companion-header">
      <Avatar
        :src="avatarSrc || ''"
        :alt="agentName"
        :size="32"
        shape="square"
        :radius="6"
        class="companion-avatar"
      />
      <div class="companion-identity">
        <div class="companion-name" :title="agentName">
          {{ agentName }}
        </div>
        <div class="companion-state" :title="stateSummary">
          <span
            class="companion-state-dot"
            :class="`tone-${statePresentation.tone}`"
          />
          <span class="companion-state-label">
            {{ statePresentation.label }}
          </span>
          <span v-if="stateSummary" class="companion-state-summary">
            · {{ stateSummary }}
          </span>
        </div>
      </div>
      <div class="companion-header-actions">
        <CompanionTaskHistory
          :child-session-id="childSessionId"
          :selected="panel.taskId"
          @select="selectTask"
        />
        <button
          type="button"
          class="companion-icon-btn"
          title="打开完整会话"
          aria-label="打开完整会话"
          @click="jumpToFullSession"
        >
          <ExternalLink :size="15" />
        </button>
        <button
          type="button"
          class="companion-icon-btn"
          :title="panel.placement === 'pane' ? '浮动显示' : '停靠到功能区'"
          :aria-label="panel.placement === 'pane' ? '浮动显示' : '停靠到功能区'"
          @click="movePanel"
        >
          <PictureInPicture2 :size="15" />
        </button>
      </div>
    </header>

    <div
      v-if="taskSnapshot"
      :key="taskSnapshot.taskId"
      class="companion-task-controls"
    >
      <details>
        <summary :title="taskTitle">{{ taskTitle }}</summary>
        <div class="companion-request">
          {{ taskRequest || "原始要求暂不可用" }}
        </div>
      </details>
      <div class="companion-views" role="group" aria-label="任务内容">
        <button
          v-if="completed"
          type="button"
          :aria-pressed="view === 'result'"
          @click="showResult"
        >
          结果
        </button>
        <button
          type="button"
          :aria-pressed="view !== 'result'"
          @click="showProcess"
        >
          过程
        </button>
        <button
          v-if="selectedActive"
          type="button"
          class="companion-stop"
          @click="confirmCancelTask(taskSnapshot, agentName)"
        >
          取消任务
        </button>
        <button
          v-if="related"
          type="button"
          class="companion-related"
          @click="selectTask(related.id)"
        >
          {{ related.label }}
        </button>
      </div>
    </div>

    <SubAgentApprovals
      v-if="active && taskSnapshot?.state === 'awaiting_approval'"
      :task="taskSnapshot"
      pending-only
    />
    <div class="companion-body">
      <div v-if="isLoading" class="companion-placeholder">加载子会话中…</div>
      <div
        v-else-if="errorMessage"
        class="companion-placeholder companion-error"
      >
        <span>{{ errorMessage }}</span>
        <button type="button" class="companion-retry" @click="refresh">
          重试
        </button>
      </div>
      <template v-else>
        <div
          v-if="completed && (view === 'result' || keepResultMounted)"
          v-show="view === 'result'"
          :key="panel.taskId"
          class="companion-result"
        >
          <MessageContent
            v-if="delivery"
            :key="delivery.id"
            :message="delivery"
            :session-index="sessionIndex"
            :session-detail="sessionDetail"
            readonly
            screenshot-mode
            hide-statistics
            hide-diagnostics
          />
          <template v-else>
            <p>
              {{
                result.kind === "missing"
                  ? "原始全文已不可用。"
                  : "这次任务没有交付正文。"
              }}
            </p>
            <p
              v-if="result.kind === 'missing' && taskSnapshot?.result?.summary"
            >
              {{ taskSnapshot.result.summary }}
            </p>
          </template>
        </div>
        <template v-if="view !== 'result' || !completed">
          <p v-if="taskSnapshot?.error" class="companion-task-error">
            {{ taskSnapshot.error.message }}
          </p>
          <p
            v-else-if="completed && result.kind === 'empty'"
            class="companion-empty-result"
          >
            这次任务没有交付正文。
          </p>
          <div v-if="messages.length === 0" class="companion-placeholder">
            暂无消息
          </div>
          <MessageList
            ref="messageListRef"
            v-else
            :key="panel.taskId ?? childSessionId"
            :session-index="sessionIndex"
            :session-detail="sessionDetail"
            :messages="messages"
            :is-sending="false"
            :scope-session-id="childSessionId"
            :screenshot-mode="true"
            :readonly="true"
          />
        </template>
      </template>
    </div>

    <footer v-if="panel.taskId" class="companion-footer">
      <div
        v-if="syncError || submission?.error"
        role="alert"
        class="companion-error"
      >
        {{ submission?.error || syncError }}
      </div>
      <div v-else-if="guidanceSaved" role="status">已保存，下次派发时生效</div>
      <label class="reply-target">
        <span>发给 {{ agentName }} · 从最新对话继续</span>
        <textarea
          v-model="draft"
          rows="2"
          :disabled="!taskSnapshot || submission?.pending"
          placeholder="继续追问或补充要求…"
          @keydown.ctrl.enter.prevent="!$event.isComposing && submit()"
        />
      </label>
      <div class="reply-actions">
        <button
          type="button"
          :disabled="!draft.trim() || !taskSnapshot || submission?.pending"
          title="只保存要求，供下次派发使用"
          @click="submit(true)"
        >
          {{
            submission?.pending && submission.guidance
              ? "等待写入…"
              : "补充下轮要求"
          }}
        </button>
        <button
          type="button"
          class="send-reply"
          :disabled="!draft.trim() || !taskSnapshot || submission?.pending"
          title="发送并继续 (Ctrl+Enter)"
          @click="submit()"
        >
          <Send :size="13" />{{
            submission?.pending && !submission.guidance
              ? "正在发送…"
              : hasActive || selectedActive
                ? "排队发送"
                : "发送并继续"
          }}
        </button>
      </div>
    </footer>
  </aside>
</template>
<style scoped>
/* ---------- 宽屏伴生栏 ---------- */
.companion-sheet {
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  min-width: 0;
  box-sizing: border-box;
  background-color: var(--card-bg);
  contain: layout paint;
}

/* ---------- 头部 ---------- */
.companion-header {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 10px 12px;
  border-bottom: var(--border-width) solid var(--border-color);
  background-color: var(--bg-color-soft);
  flex-shrink: 0;
}

.companion-avatar {
  flex-shrink: 0;
}

.companion-identity {
  flex: 1;
  min-width: 0;
}

.companion-name {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-color);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.companion-state {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-top: 3px;
  font-size: 12px;
  color: var(--text-color-light);
  min-width: 0;
}

.companion-state-dot {
  flex-shrink: 0;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background-color: var(--info-color);
}

.companion-state-dot.tone-running {
  background-color: var(--primary-color);
  animation: companion-state-pulse 1.4s ease-in-out infinite;
}

.companion-state-dot.tone-success {
  background-color: var(--success-color);
}

.companion-state-dot.tone-danger {
  background-color: var(--danger-color);
}

.companion-state-dot.tone-warning {
  background-color: var(--warning-color);
}

@media (prefers-reduced-motion: reduce) {
  .companion-state-dot.tone-running {
    animation: none;
  }
}

@keyframes companion-state-pulse {
  0%,
  100% {
    opacity: 1;
    transform: scale(1);
  }
  50% {
    opacity: 0.45;
    transform: scale(0.75);
  }
}

.companion-state-label {
  flex-shrink: 0;
}

.companion-state-summary {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.companion-header-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.companion-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: var(--border-width) solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--text-color-secondary);
  cursor: pointer;
  transition:
    background-color 0.18s,
    color 0.18s;
}

.companion-icon-btn:hover {
  background-color: var(--fill-color);
  color: var(--text-color);
}

/* ---------- 任务内容 ---------- */
.companion-task-controls {
  flex-shrink: 0;
  padding: 8px 12px;
  border-bottom: var(--border-width) solid var(--border-color);
}

.companion-task-controls summary {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
  font-size: 13px;
  font-weight: 600;
}

.companion-request {
  max-height: 25vh;
  overflow: auto;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  margin-top: 6px;
  font-size: 13px;
}

.companion-views {
  display: flex;
  gap: 4px;
  margin-top: 6px;
}

.companion-views button {
  cursor: pointer;
  border: none;
  border-radius: 4px;
  padding: 4px 9px;
  background: transparent;
  color: var(--text-color-secondary);
}

.companion-views button:hover,
.companion-views button[aria-pressed="true"] {
  background: var(--fill-color);
  color: var(--text-color);
}

.companion-result {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 12px;
  overflow-wrap: anywhere;
}

.companion-task-error,
.companion-empty-result {
  max-height: 25vh;
  overflow: auto;
  flex-shrink: 0;
  margin: 8px 12px 0;
  overflow-wrap: anywhere;
}

.companion-task-error {
  color: var(--danger-color);
}

/* ---------- 消息区 ---------- */
.companion-body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.companion-body :deep(.message-list) {
  flex: 1;
  min-height: 0;
}

.companion-placeholder {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 24px;
  font-size: 13px;
  color: var(--text-color-light);
  text-align: center;
}

.companion-error {
  color: var(--danger-color);
}

.companion-retry {
  padding: 4px 12px;
  border: 1px solid var(--border-color);
  border-radius: 6px;
  background-color: var(--card-bg);
  color: var(--text-color);
  font-size: 12px;
  cursor: pointer;
}

.companion-retry:hover {
  background-color: var(--fill-color);
}

.companion-views .companion-stop {
  color: var(--danger-color);
}
.companion-views .companion-related {
  margin-left: auto;
  color: var(--primary-color);
}
.companion-views {
  flex-wrap: wrap;
}
.companion-footer {
  flex: none;
  display: grid;
  gap: 7px;
  padding: 10px 12px;
  border-top: var(--border-width) solid var(--border-color);
  color: var(--text-color-secondary);
  font-size: 12px;
  min-width: 0;
  grid-template-columns: minmax(0, 1fr);
}
.companion-footer .companion-error {
  max-height: 4em;
  overflow: auto;
  overflow-wrap: anywhere;
}
.reply-target {
  display: grid;
  gap: 6px;
  grid-template-columns: minmax(0, 1fr);
}
.reply-target span {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.reply-target textarea {
  border: var(--border-width) solid var(--border-color);
  border-radius: 7px;
  background: var(--input-bg);
  color: var(--text-color);
  font: inherit;
  font-size: 13px;
  line-height: 1.5;
  resize: vertical;
  min-height: 2em;
  max-height: 18vh;
  padding: 7px 9px;
}
.reply-target textarea:focus {
  outline: 1px solid var(--primary-color);
}
.reply-actions {
  display: flex;
  justify-content: space-between;
  gap: 8px;
}
.reply-actions button {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
  border: 0;
  border-radius: 6px;
  color: var(--text-color-secondary);
  background: transparent;
  font: inherit;
  cursor: pointer;
}
.reply-actions button:hover:not(:disabled) {
  background: var(--fill-color);
}
.reply-actions .send-reply,
.reply-actions .send-reply:hover:not(:disabled) {
  background: var(--primary-color);
  color: var(--el-color-white);
}
.reply-actions button:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
</style>
