<!-- Copyright 2026 miaotouy(Github@miaotouy) -->
<!-- SPDX-License-Identifier: Apache-2.0 -->

<!--
  功能区「后台任务」面板：以列表形式展示全局后台任务投影。
  点击任务行会在共享任务中心中定位并打开详情，
  面板本身只观察后台，不承载任务控制。
-->

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { ExternalLink, RefreshCw } from "lucide-vue-next";
import { subAgentTasks } from "@/services/backend-sub-agents-client";
import type { BackgroundTaskSnapshot } from "@/services/background-tasks/types";
import BackgroundTaskList from "@/tools/sub-agent/components/BackgroundTaskList.vue";
import { useBackgroundTaskCenter } from "@/tools/sub-agent/composables/useBackgroundTaskCenter";
import {
  compareTaskPriority,
  isActiveTaskState,
} from "@/tools/sub-agent/components/backgroundTaskPresentation";

const props = defineProps<{ active: boolean }>();

const { focusTaskInCenter, openTaskCenter } = useBackgroundTaskCenter();

const tasks = ref<BackgroundTaskSnapshot[]>([]);
const refreshError = ref<string | null>(null);
const refreshing = ref(false);
const loadingHistory = ref(false);
const hasMore = ref(false);

const activeCount = computed(
  () => tasks.value.filter((task) => isActiveTaskState(task.state)).length
);

function refreshTasks(): void {
  tasks.value = subAgentTasks.listTasks().sort(compareTaskPriority);
  refreshError.value = subAgentTasks.error;
  hasMore.value = subAgentTasks.hasMore;
  loadingHistory.value = subAgentTasks.loadingHistory;
}

watch(
  () => props.active,
  (active, _, onCleanup) => {
    if (active) {
      refreshTasks();
      onCleanup(subAgentTasks.subscribe(refreshTasks));
    }
  },
  { immediate: true }
);

async function retryRefresh(): Promise<void> {
  refreshing.value = true;
  try {
    await subAgentTasks.refresh();
  } catch {
    /* 投影保留可重试的错误状态，供行内重试入口展示 */
  } finally {
    refreshing.value = false;
  }
}

async function loadHistory(): Promise<void> {
  try {
    await subAgentTasks.loadMore();
  } catch {
    /* 同上：错误由投影状态呈现 */
  }
}
</script>

<template>
  <div class="task-pane">
    <div class="pane-summary">
      <span class="summary-count">
        进行中 {{ activeCount }} · 已加载 {{ tasks.length }}
      </span>
      <div class="summary-actions">
        <button
          type="button"
          class="summary-button"
          :disabled="refreshing"
          title="刷新任务列表"
          aria-label="刷新任务列表"
          @click="retryRefresh"
        >
          <RefreshCw :size="14" :class="{ spinning: refreshing }" />
        </button>
        <button
          type="button"
          class="summary-button summary-open"
          title="在任务中心打开"
          @click="openTaskCenter"
        >
          <ExternalLink :size="14" />
          <span>任务中心</span>
        </button>
      </div>
    </div>

    <div v-if="refreshError" class="pane-error" role="alert">
      <span>{{ refreshError }}</span>
      <button type="button" :disabled="refreshing" @click="retryRefresh">
        {{ refreshing ? "刷新中…" : "重试" }}
      </button>
    </div>

    <div class="pane-list">
      <BackgroundTaskList :tasks="tasks" @select="focusTaskInCenter" />
    </div>

    <div v-if="hasMore" class="pane-more">
      <button
        type="button"
        class="load-more"
        :disabled="loadingHistory"
        @click="loadHistory"
      >
        {{ loadingHistory ? "加载中…" : "加载更早任务" }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.task-pane {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  color: var(--text-color);
}

.pane-summary {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 10px;
  border-bottom: var(--border-width) solid var(--border-color);
}

.summary-count {
  font-size: 12px;
  color: var(--text-color-light);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.summary-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.summary-button {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 6px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--text-color-light);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}

.summary-button:hover {
  background: var(--hover-bg);
  color: var(--primary-color);
}

.summary-button:focus-visible {
  outline: 2px solid var(--primary-color);
  outline-offset: -2px;
}

.summary-open {
  padding: 0 8px;
}

.summary-button:disabled {
  cursor: default;
  opacity: 0.6;
}

.spinning {
  animation: spin 1s linear infinite;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

.pane-error {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  font-size: 12px;
  color: var(--danger-color);
}

.pane-error span {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pane-error button {
  flex-shrink: 0;
  border: 1px solid var(--border-color);
  border-radius: 4px;
  background: transparent;
  color: var(--primary-color);
  font: inherit;
  cursor: pointer;
}

.pane-list {
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

.pane-more {
  flex-shrink: 0;
  padding: 6px 8px;
  border-top: var(--border-width) solid var(--border-color);
}

.load-more {
  width: 100%;
  height: 26px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--text-color-light);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}

.load-more:hover:not(:disabled) {
  background: var(--hover-bg);
  color: var(--primary-color);
}

.load-more:disabled {
  cursor: default;
  opacity: 0.6;
}
</style>
