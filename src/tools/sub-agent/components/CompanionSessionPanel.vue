<!-- Copyright 2026 miaotouy(Github@miaotouy) -->
<!-- SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { ExternalLink, PictureInPicture2, X } from "lucide-vue-next";
import Avatar from "@/components/common/Avatar.vue";
import RichTextRenderer from "@/tools/rich-text-renderer/RichTextRenderer.vue";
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
  getTaskSummary,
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
const stateSummary = computed(() =>
  taskSnapshot.value ? getTaskSummary(taskSnapshot.value) : ""
);
const taskTitle = computed(
  () => taskRequest.value?.trim().split(/\r?\n/, 1)[0] || "子任务"
);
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
        <button
          type="button"
          class="companion-icon-btn"
          title="切换呈现位置"
          :aria-label="panel.placement === 'pane' ? '浮动显示' : '停靠到功能区'"
          @click="movePanel"
        >
          <PictureInPicture2 :size="15" />
        </button>
        <button
          v-if="panel.placement === 'pip'"
          type="button"
          class="companion-icon-btn"
          title="关闭伴生视图"
          aria-label="关闭伴生视图"
          @click="closeCompanion"
        >
          <X :size="15" />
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
      </div>
    </div>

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
          <RichTextRenderer
            v-if="result.kind === 'available'"
            :content="result.text"
            :enable-enter-animation="false"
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

    <footer class="companion-footer">
      <button
        type="button"
        class="companion-jump"
        :disabled="!childSessionId"
        title="切换到该子会话继续完整操作"
        @click="jumpToFullSession"
      >
        <ExternalLink :size="13" />
        <span>跳转到完整会话</span>
      </button>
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

/* ---------- 底部 ---------- */
.companion-footer {
  flex-shrink: 0;
  display: flex;
  justify-content: flex-end;
  padding: 8px 12px;
  border-top: var(--border-width) solid var(--border-color);
  background-color: var(--bg-color-soft);
}

.companion-jump {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 5px 10px;
  border: var(--border-width) solid var(--border-color);
  border-radius: 6px;
  background-color: var(--container-bg);
  color: var(--primary-color);
  font-size: 12px;
  cursor: pointer;
  transition: background-color 0.18s;
}

.companion-jump:hover:not(:disabled) {
  background-color: color-mix(
    in srgb,
    var(--primary-color) 12%,
    var(--container-bg)
  );
}

.companion-jump:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
</style>
