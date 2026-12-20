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

<!-- 任务中心：左侧任务投影、右侧详情与控制；窗口只观察共享后台。 -->

<script setup lang="ts">
import { subAgentTasks } from "@/services/backend-sub-agents-client";
import {
  computed,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
  watch,
} from "vue";
import BaseDialog from "@/components/common/BaseDialog.vue";
import BackgroundTaskList from "./BackgroundTaskList.vue";
import BackgroundTaskDetail from "./BackgroundTaskDetail.vue";
import SubagentControlPanel from "./SubagentControlPanel.vue";
import { type BackgroundTaskSnapshot } from "@/services/background-tasks/types";
import { useLlmChatStore } from "@/tools/llm-chat/stores/llmChatStore";
import { useAgentStore } from "@/tools/agent-manager/stores/agentStore";
import { createModuleLogger } from "@/utils/logger";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { useChatPanelActions } from "../composables/useChatPanelActions";
import {
  buildSessionNavigation,
  sessionRootId,
} from "@/tools/llm-chat/composables/sidebar/sessionNavigation";
import { customMessage } from "@/utils/customMessage";
import { useBackgroundTaskCenter } from "../composables/useBackgroundTaskCenter";
import { Bot, Activity } from "lucide-vue-next";
import {
  compareTaskPriority,
  isActiveTaskState,
} from "./backgroundTaskPresentation";

interface Props {
  /** 是否显示任务中心（v-model） */
  modelValue: boolean;
}

const props = defineProps<Props>();

const emit = defineEmits<{
  (e: "update:modelValue", value: boolean): void;
}>();

const logger = createModuleLogger("sub-agent/background-task-center");
const errorHandler = createModuleErrorHandler(
  "sub-agent/background-task-center"
);
const store = useLlmChatStore();
const { openTaskPanel } = useChatPanelActions();
const agentStore = useAgentStore();
const { activeTab, setActiveTab, focusedTaskId, clearFocusedTask } =
  useBackgroundTaskCenter();

/** 可用子智能体数量统计 */
const availableSubagentCount = computed(
  () =>
    agentStore.agents.filter((a) => a.subAgentConfig?.enabled === true).length
);

/** 任务快照列表；整体替换，避免深层响应式开销 */
const tasks = shallowRef<BackgroundTaskSnapshot[]>([]);
const refreshError = ref<string | null>(null);
const refreshing = ref(false);
const hasMore = ref(subAgentTasks.hasMore);
const loadingHistory = ref(false);
async function loadHistory() {
  try {
    await subAgentTasks.loadMore();
  } catch {
    /* Projection exposes the retryable error. */
  }
}
async function focusHistory(id: string) {
  try {
    await subAgentTasks.ensure(id);
  } catch {
    /* Preserve the current selection on failed reads. */
  }
}
async function retryRefresh() {
  refreshing.value = true;
  try {
    await subAgentTasks.refresh();
  } catch {
    /* Cache exposes the actionable error inline. */
  } finally {
    refreshing.value = false;
  }
}
/** 当前选中的任务 ID */
const selectedTaskId = ref<string | null>(null);

const selectedTask = computed<BackgroundTaskSnapshot | null>(
  () => tasks.value.find((task) => task.taskId === selectedTaskId.value) ?? null
);

const activeCount = computed(
  () => tasks.value.filter((task) => isActiveTaskState(task.state)).length
);

/** 读取窗口内的后台投影，保留当前选择。 */
function refreshTasks(): void {
  tasks.value = subAgentTasks.listTasks().sort(compareTaskPriority);
  refreshError.value = subAgentTasks.error;
  hasMore.value = subAgentTasks.hasMore;
  loadingHistory.value = subAgentTasks.loadingHistory;

  const requestedTaskId = focusedTaskId.value;
  if (
    requestedTaskId &&
    tasks.value.some((task) => task.taskId === requestedTaskId)
  ) {
    selectedTaskId.value = requestedTaskId;
    clearFocusedTask();
    return;
  }

  if (
    selectedTaskId.value &&
    !tasks.value.some((task) => task.taskId === selectedTaskId.value)
  ) {
    selectedTaskId.value = null;
  }
  if (!selectedTaskId.value && tasks.value.length > 0) {
    selectedTaskId.value = tasks.value[0].taskId;
  }
}

let unsubscribe: (() => void) | undefined;

onMounted(() => {
  refreshTasks();
  unsubscribe = subAgentTasks.subscribe(refreshTasks, () =>
    props.modelValue && selectedTaskId.value ? [selectedTaskId.value] : []
  );
  if (props.modelValue && focusedTaskId.value)
    void focusHistory(focusedTaskId.value);
  logger.debug("后台任务中心已订阅任务变更");
});

onBeforeUnmount(() => {
  unsubscribe?.();
  unsubscribe = undefined;
});

watch(
  () => props.modelValue,
  (visible) => {
    if (visible) {
      refreshTasks();
      void retryRefresh();
      if (focusedTaskId.value) void focusHistory(focusedTaskId.value);
    }
  }
);

watch(focusedTaskId, () => {
  if (props.modelValue) {
    refreshTasks();
    if (focusedTaskId.value) void focusHistory(focusedTaskId.value);
  }
});

watch(selectedTaskId, (id) => {
  if (id) void focusHistory(id);
});

function handleSelect(taskId: string): void {
  selectedTaskId.value = taskId;
}

/** 在来源会话的工作区打开对应任务。 */
async function handleOpenChild(task: BackgroundTaskSnapshot): Promise<void> {
  if (!task.childSessionId) {
    return;
  }
  try {
    const navigation = buildSessionNavigation(store.sessions);
    const parent = task.parentSessionId;
    if (!parent || !navigation.byId.has(parent)) {
      customMessage.info("来源会话不可用，可在这里查看任务详情");
      return;
    }
    const root = sessionRootId(navigation, parent);
    await openTaskPanel({
      taskId: task.taskId,
      childSessionId: task.childSessionId,
      sourceSessionId: root,
    });
    emit("update:modelValue", false);
    logger.info("已从任务中心打开子会话", {
      taskId: task.taskId,
      childSessionId: task.childSessionId,
    });
  } catch (error) {
    errorHandler.handle(error, {
      userMessage: "打开子会话失败",
      context: { taskId: task.taskId, childSessionId: task.childSessionId },
    });
  }
}
</script>

<template>
  <BaseDialog
    :model-value="props.modelValue"
    width="920px"
    height="640px"
    content-class="task-center-content"
    :close-on-backdrop-click="true"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <template #header>
      <div class="center-header">
        <div class="center-title-group">
          <h3 class="center-title">任务与子智能体中心</h3>
          <span v-if="activeTab === 'tasks'" class="center-count">
            进行中 {{ activeCount }} / 共 {{ tasks.length }}
          </span>
        </div>

        <!-- 顶部 Tab 切换胶囊 -->
        <div class="center-nav-tabs">
          <button
            type="button"
            class="nav-tab-btn"
            :class="{ 'is-active': activeTab === 'tasks' }"
            @click="setActiveTab('tasks')"
          >
            <Activity :size="14" />
            <span>后台任务</span>
            <span v-if="activeCount > 0" class="tab-badge is-active">
              {{ activeCount }}
            </span>
          </button>

          <button
            type="button"
            class="nav-tab-btn"
            :class="{ 'is-active': activeTab === 'subagents' }"
            @click="setActiveTab('subagents')"
          >
            <Bot :size="14" />
            <span>子智能体管理</span>
            <span class="tab-badge">
              {{ availableSubagentCount }}
            </span>
          </button>
        </div>
      </div>
    </template>

    <div class="center-main-wrapper">
      <div v-if="refreshError" class="center-refresh-error" role="alert">
        <span>{{ refreshError }}</span>
        <button type="button" :disabled="refreshing" @click="retryRefresh">
          {{ refreshing ? "刷新中…" : "重试" }}
        </button>
      </div>
      <!-- 视图 1：后台任务执行流 -->
      <div v-show="activeTab === 'tasks'" class="center-body">
        <div class="center-list-pane">
          <BackgroundTaskList
            :tasks="tasks"
            :selected-task-id="selectedTaskId"
            @select="handleSelect"
          />
          <el-button
            v-if="hasMore"
            class="history-more"
            :loading="loadingHistory"
            @click="loadHistory"
            >加载更早任务</el-button
          >
        </div>
        <div class="center-detail-pane">
          <BackgroundTaskDetail
            :task="selectedTask"
            @open-child="handleOpenChild"
          />
        </div>
      </div>

      <!-- 视图 2：子智能体配置管理 -->
      <div v-show="activeTab === 'subagents'" class="center-subagent-view">
        <SubagentControlPanel />
      </div>
    </div>
  </BaseDialog>
</template>

<style scoped>
.center-refresh-error {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 16px;
  color: var(--danger-color);
}
.center-refresh-error button {
  margin-left: auto;
  color: var(--primary-color);
  background: transparent;
  border: 1px solid var(--border-color);
  border-radius: 4px;
  cursor: pointer;
}
/* 让两栏布局贴合对话框内容区（BaseDialog 默认内边距在此场景不需要） */
:deep(.task-center-content) {
  padding: 0;
  overflow: hidden;
}
.center-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  width: 100%;
  min-width: 0;
}

.center-title-group {
  display: flex;
  align-items: baseline;
  gap: 10px;
  min-width: 0;
}

.center-title {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  color: var(--text-color);
  letter-spacing: 0.2px;
}

.center-count {
  font-size: 12px;
  color: var(--text-color-light);
  font-variant-numeric: tabular-nums;
}

/* 顶部选项卡药丸切换 */
.center-nav-tabs {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 3px;
  border-radius: 8px;
  background-color: var(--el-fill-color-light);
  border: var(--border-width) solid var(--border-color);
}

.nav-tab-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 12px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-color-light);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: all 0.2s ease;
}

.nav-tab-btn:hover {
  color: var(--text-color);
}

.nav-tab-btn.is-active {
  background-color: var(--card-bg);
  color: var(--primary-color);
  font-weight: 600;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.08);
}

.tab-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 16px;
  height: 16px;
  padding: 0 4px;
  border-radius: 8px;
  font-size: 10px;
  background-color: var(--el-fill-color);
  color: var(--text-color-light);
}

.tab-badge.is-active {
  background-color: var(--primary-color);
  color: #fff;
}

.center-main-wrapper {
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.center-body {
  display: flex;
  flex: 1;
  min-height: 0;
}

.center-subagent-view {
  height: 100%;
  min-height: 0;
}

.history-more {
  margin: 8px;
  flex-shrink: 0;
}
.center-list-pane {
  display: flex;
  flex-direction: column;
  :deep(.task-list) {
    flex: 1;
    min-height: 0;
  }
  width: 300px;
  flex-shrink: 0;
  min-height: 0;
  border-right: var(--border-width) solid var(--border-color);
  background-color: var(--card-bg);
  overflow: hidden;
}

.center-detail-pane {
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}
</style>
