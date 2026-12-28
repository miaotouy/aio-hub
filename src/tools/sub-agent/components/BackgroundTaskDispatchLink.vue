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
import { subAgentTasks } from "@/services/backend-sub-agents-client";
import {
  computed,
  onMounted,
  onUnmounted,
  reactive,
  ref,
  shallowRef,
  watch,
} from "vue";
import {
  Ban,
  ChevronRight,
  ExternalLink,
  PanelRight,
  PictureInPicture2,
  MessageSquarePlus,
  Save,
} from "lucide-vue-next";
import type { ChatMessageNode } from "@/shared/chat/types/message";
import type { BackgroundTaskActivity } from "@/services/background-tasks/types";
import { confirmCancelTask } from "../composables/confirmCancelTask";
import { dispatchLinks, resolveDispatch } from "./taskDispatch";
import { useLlmChatStore } from "@/tools/llm-chat/stores/llmChatStore";
import { useChatSettings } from "@/tools/llm-chat/composables/settings/useChatSettings";
import BackgroundTaskAgentAvatar from "./BackgroundTaskAgentAvatar.vue";
import { customMessage } from "@/utils/customMessage";
import { formatRelativeTime } from "@/utils/time";
import { createModuleLogger } from "@/utils/logger";
import {
  useChatPanelActions,
  type ChatPanelMode,
} from "../composables/useChatPanelActions";
import {
  getActivityActorName,
  getOriginDisplayName,
  getTaskStatePresentation,
  getTaskPreview,
  isActiveTaskState,
  getTaskDispatchAnchorId,
} from "./backgroundTaskPresentation";

const logger = createModuleLogger("background-task-dispatch-link");

const props = defineProps<{
  message: ChatMessageNode;
  screenshotMode?: boolean;
}>();
const chatStore = useLlmChatStore();
const { settings } = useChatSettings();
const { toggleTaskPanel, isPanelActive } = useChatPanelActions();

const useOutsideAvatar = computed(() => {
  const preferences = settings.value.uiPreferences;
  return (
    preferences.showAvatar &&
    preferences.bubbleLayout.mode === "bubble" &&
    preferences.bubbleLayout.avatarPlacement === "outside"
  );
});

const targetAvatarSize = computed(
  () => settings.value.uiPreferences.bubbleLayout.avatarSize
);

const dispatchAvatarLayoutStyle = computed(() => ({
  "--dispatch-avatar-gap": `${settings.value.uiPreferences.bubbleLayout.avatarGap}px`,
}));

type DispatchDisplayTask = NonNullable<ReturnType<typeof resolveDispatch>>;

/** 透视：同一任务、同一形态再次点击会收起，切换任务时保持当前形态。 */
function handlePeek(
  task: DispatchDisplayTask,
  requestedMode: ChatPanelMode
): void {
  toggleTaskPanel({
    taskId: task.taskId,
    childSessionId: task.childSessionId,
    sourceSessionId: task.parentSessionId,
    mode: requestedMode,
  });
}

function isPeekActive(
  task: DispatchDisplayTask,
  requestedMode: ChatPanelMode
): boolean {
  return isPanelActive(task.taskId, requestedMode);
}

const links = computed(() => dispatchLinks(props.message));
const tasks = shallowRef<DispatchDisplayTask[]>([]);
function refresh(): void {
  const next: DispatchDisplayTask[] = [];
  for (const link of links.value.values()) {
    const task = resolveDispatch(link, subAgentTasks.getSnapshot(link.taskId));
    if (task) next.push(task);
  }
  tasks.value = next;
}

// 由投影批量刷新，历史任务由 observedIds 定向补齐。
let unsubscribe: (() => void) | undefined;
onMounted(() => {
  refresh();
  unsubscribe = subAgentTasks.subscribe(refresh, () => links.value.keys());
  void subAgentTasks.refresh().catch(() => {});
});
onUnmounted(() => unsubscribe?.());
watch(links, refresh);

async function openChild(task: DispatchDisplayTask): Promise<void> {
  try {
    await chatStore.switchSession(task.childSessionId);
  } catch {
    customMessage.error("打开子会话失败，请从任务中心重试");
  }
}

/** 活动流水倒序：最新在上，与任务中心详情保持一致 */
function recentActivities(task: DispatchDisplayTask): BackgroundTaskActivity[] {
  return [...task.recentActivity].reverse();
}

function taskSubtitle(task: DispatchDisplayTask): string {
  const agent = getOriginDisplayName(task.targetAgent);
  return [task.title && task.title !== agent ? agent : "", getTaskPreview(task)]
    .filter(Boolean)
    .join(" · ");
}

const expandedTaskIds = ref<Set<string>>(new Set());

function isTickerOpen(taskId: string): boolean {
  return expandedTaskIds.value.has(taskId);
}

function toggleTicker(taskId: string): void {
  const next = new Set(expandedTaskIds.value);
  if (next.has(taskId)) {
    next.delete(taskId);
  } else {
    next.add(taskId);
  }
  expandedTaskIds.value = next;
}

const whisperDrafts = reactive<Record<string, string>>({});
const whisperOpenTaskId = ref<string | null>(null);
const whisperSendingTaskId = ref<string | null>(null);

function toggleWhisper(taskId: string): void {
  if (whisperOpenTaskId.value === taskId) {
    whisperOpenTaskId.value = null;
    return;
  }
  if (!(taskId in whisperDrafts)) {
    whisperDrafts[taskId] = "";
  }
  whisperOpenTaskId.value = taskId;
}

function handleHalt(task: DispatchDisplayTask): void {
  if (task.live && isActiveTaskState(task.state))
    void confirmCancelTask(task, getOriginDisplayName(task.targetAgent));
}

async function sendWhisper(task: DispatchDisplayTask): Promise<void> {
  const message = (whisperDrafts[task.taskId] ?? "").trim();
  if (
    !task.live ||
    !isActiveTaskState(task.state) ||
    !message ||
    whisperSendingTaskId.value
  ) {
    return;
  }

  whisperSendingTaskId.value = task.taskId;
  try {
    const result = await subAgentTasks.appendGuidance(task.taskId, message);
    if (!result.appended) {
      customMessage.warning("任务已结束，请在子会话中补充要求");
      return;
    }
    whisperDrafts[task.taskId] = "";
    whisperOpenTaskId.value = null;
    customMessage.success("已补充要求，下轮派发时生效");
  } catch (error) {
    logger.warn("从派遣卡片向子会话追加指导失败", {
      taskId: task.taskId,
      error,
    });
    customMessage.error(
      error instanceof Error ? error.message : "追加失败，请打开子会话后重试"
    );
  } finally {
    whisperSendingTaskId.value = null;
  }
}
</script>

<template>
  <div v-if="tasks.length" class="dispatch-links" @click.stop>
    <div
      v-for="task in tasks"
      :key="task.taskId"
      class="dispatch-link-shell"
      :class="{ 'has-outside-avatar': useOutsideAvatar }"
      :style="dispatchAvatarLayoutStyle"
    >
      <BackgroundTaskAgentAvatar
        v-if="useOutsideAvatar"
        class="dispatch-external-avatar"
        :actor-id="task.targetAgent.actorId"
        :alt="getOriginDisplayName(task.targetAgent)"
        :size="targetAvatarSize"
        shape="square"
        :radius="6"
      />
      <div
        :id="getTaskDispatchAnchorId(task.taskId)"
        class="dispatch-link"
        tabindex="-1"
      >
        <BackgroundTaskAgentAvatar
          v-if="!useOutsideAvatar"
          class="dispatch-target-avatar"
          :actor-id="task.targetAgent.actorId"
          :alt="getOriginDisplayName(task.targetAgent)"
          :size="32"
          shape="square"
          :radius="6"
        />
        <div class="dispatch-info">
          <div class="dispatch-heading">
            <strong
              :title="task.title || getOriginDisplayName(task.targetAgent)"
            >
              {{ task.title || getOriginDisplayName(task.targetAgent) }}
            </strong>
            <span
              class="dispatch-state"
              :class="`dispatch-state-${getTaskStatePresentation(task.state).tone}`"
            >
              <span
                v-if="isActiveTaskState(task.state)"
                class="dispatch-state-dot"
              />
              {{ getTaskStatePresentation(task.state).label }}
            </span>
          </div>
          <div class="dispatch-summary" :title="taskSubtitle(task)">
            {{ taskSubtitle(task) }}
          </div>
          <div v-if="!screenshotMode" class="dispatch-actions">
            <button
              type="button"
              class="dispatch-action dispatch-peek"
              :class="{ 'action-btn-active': isPeekActive(task, 'sheet') }"
              title="在侧栏查看对应任务"
              @click="handlePeek(task, 'sheet')"
            >
              <PanelRight :size="12" />
              <span>{{
                isPeekActive(task, "sheet")
                  ? "收起侧栏"
                  : task.state === "completed"
                    ? "查看完整结果"
                    : task.state === "awaiting_approval"
                      ? "处理审批"
                      : "查看过程"
              }}</span>
            </button>
            <button
              type="button"
              class="dispatch-action dispatch-peek"
              :class="{ 'action-btn-active': isPeekActive(task, 'pip') }"
              title="在悬浮只读窗口中透视子会话"
              @click="handlePeek(task, 'pip')"
            >
              <PictureInPicture2 :size="12" />
              <span>悬浮透视</span>
            </button>
            <button
              v-if="task.live && isActiveTaskState(task.state)"
              type="button"
              class="dispatch-action dispatch-halt"
              title="停止这次子任务"
              @click="handleHalt(task)"
            >
              <Ban :size="12" />
              <span>停止</span>
            </button>
            <button
              v-if="task.live && isActiveTaskState(task.state)"
              type="button"
              class="dispatch-action dispatch-whisper-toggle"
              :aria-expanded="whisperOpenTaskId === task.taskId"
              title="补充要求，供下轮派发使用"
              @click="toggleWhisper(task.taskId)"
            >
              <MessageSquarePlus :size="12" />
              <span>补充下轮要求</span>
            </button>
            <button
              v-if="task.recentActivity.length"
              type="button"
              class="dispatch-ticker"
              :class="{ 'is-open': isTickerOpen(task.taskId) }"
              :aria-expanded="isTickerOpen(task.taskId)"
              @click="toggleTicker(task.taskId)"
            >
              <ChevronRight :size="12" class="dispatch-ticker-caret" />
              近期活动
            </button>
          </div>
          <div
            v-if="!screenshotMode && isTickerOpen(task.taskId)"
            class="dispatch-drawer"
          >
            <ol class="dispatch-drawer-inner">
              <li
                v-for="activity in recentActivities(task)"
                :key="activity.id"
                class="dispatch-activity"
              >
                <span class="dispatch-activity-dot" />
                <span class="dispatch-activity-summary">{{
                  activity.summary
                }}</span>
                <span class="dispatch-activity-meta">
                  {{ getActivityActorName(activity.actor) }} ·
                  {{ formatRelativeTime(activity.timestamp) }}
                </span>
              </li>
            </ol>
          </div>

          <div
            v-if="
              !screenshotMode &&
              task.live &&
              isActiveTaskState(task.state) &&
              whisperOpenTaskId === task.taskId
            "
            class="dispatch-whisper"
          >
            <textarea
              v-model="whisperDrafts[task.taskId]"
              class="dispatch-whisper-input"
              rows="2"
              placeholder="补充下一轮的要求…"
              :disabled="whisperSendingTaskId === task.taskId"
              @keydown.ctrl.enter.prevent="sendWhisper(task)"
            />
            <div class="dispatch-whisper-footer">
              <span>下轮派发时生效 · Ctrl+Enter 保存</span>
              <button
                type="button"
                class="dispatch-whisper-send"
                :disabled="
                  !(whisperDrafts[task.taskId] ?? '').trim() ||
                  whisperSendingTaskId === task.taskId
                "
                @click="sendWhisper(task)"
              >
                <Save :size="12" />
                <span>{{
                  whisperSendingTaskId === task.taskId ? "保存中…" : "保存"
                }}</span>
              </button>
            </div>
          </div>
        </div>
        <button
          v-if="!screenshotMode"
          type="button"
          class="dispatch-open"
          @click="openChild(task)"
        >
          <ExternalLink :size="14" />
          <span>打开子会话</span>
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.dispatch-links {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.dispatch-link-shell {
  min-width: 0;
}

.dispatch-link-shell.has-outside-avatar {
  display: flex;
  align-items: flex-start;
  gap: var(--dispatch-avatar-gap, 10px);
}

.dispatch-external-avatar,
.dispatch-target-avatar {
  flex-shrink: 0;
}

.dispatch-link {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  gap: 10px;
  flex: 1;
  min-width: 0;
  padding: 9px 10px;
  border: var(--border-width) solid var(--border-color);
  border-radius: 8px;
  background-color: var(--card-bg);
}

.dispatch-link:focus-visible {
  outline: 2px solid var(--primary-color);
  outline-offset: 2px;
}

.dispatch-info {
  flex: 1 1 180px;
  min-width: 0;
}

.dispatch-heading {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  font-size: 12px;
  color: var(--text-color);
}

.dispatch-heading strong {
  flex: 1;
  min-width: 0;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dispatch-state {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
  margin-left: 4px;
  color: var(--primary-color);
}

/* 呼吸圆点：定宽尺寸 + transform/opacity，避免聊天列表 reflow */
.dispatch-state-dot {
  width: 6px;
  height: 6px;
  flex-shrink: 0;
  border-radius: 50%;
  background-color: currentColor;
}

.dispatch-state-running .dispatch-state-dot {
  animation: dispatch-state-pulse 1.4s ease-in-out infinite;
}

@keyframes dispatch-state-pulse {
  0%,
  100% {
    opacity: 1;
    transform: scale(1);
  }
  50% {
    opacity: 0.4;
    transform: scale(0.7);
  }
}

@media (prefers-reduced-motion: reduce) {
  .dispatch-state-running .dispatch-state-dot {
    animation: none;
  }
}

.dispatch-state-warning {
  color: var(--warning-color);
}
.dispatch-state-danger {
  color: var(--danger-color);
}
.dispatch-state-success {
  color: var(--success-color);
}
.dispatch-state-info {
  color: var(--text-color-light);
}

.dispatch-summary {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  margin-top: 3px;
  font-size: 12px;
  color: var(--text-color-light);
}

.dispatch-open {
  display: inline-flex;
  white-space: nowrap;
  align-items: center;
  align-self: flex-start;
  margin-top: 1px;
  gap: 5px;
  flex-shrink: 0;
  padding: 5px 8px;
  border: var(--border-width) solid var(--border-color);
  border-radius: 6px;
  background-color: var(--container-bg);
  color: var(--primary-color);
  cursor: pointer;
  font-size: 12px;
}

.dispatch-open:hover {
  background-color: color-mix(
    in srgb,
    var(--primary-color) 12%,
    var(--container-bg)
  );
}

/* ---------- 活动记录 ---------- */
.dispatch-ticker {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 2px 4px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  font-size: 11px;
  line-height: 16px;
  color: var(--text-color-light);
  text-align: left;
  cursor: pointer;
}

.dispatch-ticker:hover {
  background-color: color-mix(in srgb, var(--primary-color) 8%, transparent);
}

.dispatch-ticker-caret {
  flex-shrink: 0;
  color: var(--primary-color);
  transition: transform 0.18s ease;
}

.dispatch-ticker.is-open .dispatch-ticker-caret {
  transform: rotate(90deg);
}

.dispatch-drawer-inner {
  overflow: hidden;
  list-style: none;
  margin: 0;
  padding: 0;
}

.dispatch-activity {
  display: flex;
  align-items: baseline;
  gap: 6px;
  padding: 3px 4px 3px 8px;
  font-size: 11px;
  line-height: 1.5;
  color: var(--text-color);
}

.dispatch-activity-dot {
  flex-shrink: 0;
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background-color: var(--info-color);
}

.dispatch-activity-summary {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dispatch-activity-meta {
  flex-shrink: 0;
  color: var(--text-color-light);
  font-variant-numeric: tabular-nums;
}

@media (prefers-reduced-motion: reduce) {
  .dispatch-ticker-caret {
    transition: none;
  }
}

/* ---------- 卡片内控制 ---------- */
.dispatch-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-top: 6px;
}

.dispatch-action {
  display: inline-flex;
  flex-shrink: 0;
  white-space: nowrap;
  align-items: center;
  gap: 4px;
  padding: 3px 8px;
  border-radius: 6px;
  border: 1px solid currentColor;
  background-color: transparent;
  font-size: 11px;
  line-height: 16px;
  cursor: pointer;
  transition: background-color 0.2s;
}

.dispatch-halt {
  color: var(--danger-color);
}

.dispatch-halt:hover {
  background-color: color-mix(in srgb, var(--danger-color) 12%, transparent);
}

.dispatch-whisper-toggle {
  color: var(--primary-color);
}

.dispatch-whisper-toggle:hover {
  background-color: color-mix(in srgb, var(--primary-color) 12%, transparent);
}

.dispatch-peek {
  color: var(--text-color-secondary);
}

.dispatch-peek:hover {
  background-color: var(--fill-color);
}

.dispatch-action.action-btn-active {
  color: var(--primary-color);
  background-color: color-mix(in srgb, var(--primary-color) 16%, transparent);
  border-color: var(--primary-color);
}

.dispatch-whisper {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 6px;
  padding: 8px;
  border: var(--border-width) solid var(--border-color);
  border-radius: 6px;
  background-color: var(--container-bg);
}

.dispatch-whisper-input {
  width: 100%;
  box-sizing: border-box;
  resize: vertical;
  min-height: 48px;
  padding: 6px 8px;
  border: var(--border-width) solid var(--border-color);
  border-radius: 6px;
  background-color: var(--card-bg);
  color: var(--text-color);
  font: inherit;
  font-size: 12px;
  line-height: 1.5;
}

.dispatch-whisper-input:focus-visible {
  outline: 2px solid var(--primary-color);
  outline-offset: 1px;
}

.dispatch-whisper-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11px;
  color: var(--text-color-light);
}

.dispatch-whisper-send {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
  padding: 4px 10px;
  border: 0;
  border-radius: 6px;
  background-color: var(--primary-color);
  color: var(--button-text-color, white);
  font-size: 11px;
  cursor: pointer;
  white-space: nowrap;
}

.dispatch-whisper-send:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
</style>
