<!-- Copyright 2026 miaotouy(Github@miaotouy) -->
<!-- SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { ref, shallowRef, watch } from "vue";
import { History } from "lucide-vue-next";
import { backendSubAgentsClient } from "@/services/backend-sub-agents-client";
import type { SubAgentHistoryPage } from "@/shared/runtime/sub-agents";
import { formatDateTime } from "@/utils/time";
import {
  getTaskStatePresentation,
  getTaskSummary,
} from "./backgroundTaskPresentation";

const props = defineProps<{ childSessionId: string; selected?: string }>();
const emit = defineEmits<{ select: [id: string] }>();
const open = ref(false);
const loading = ref(false);
const error = ref("");
const page = shallowRef<SubAgentHistoryPage>({ tasks: [] });
let version = 0;
watch(
  () => props.childSessionId,
  () => {
    open.value = false;
  }
);
watch(open, (visible) => {
  version++;
  page.value = { tasks: [] };
  if (visible) void load();
});
async function load() {
  const ticket = ++version;
  loading.value = true;
  error.value = "";
  try {
    const next = await backendSubAgentsClient.history({
      childSessionId: props.childSessionId,
      limit: 20,
      before: page.value.next,
    });
    if (ticket === version)
      page.value = {
        tasks: [...page.value.tasks, ...next.tasks],
        next: next.next,
      };
  } catch (cause) {
    if (ticket === version)
      error.value = cause instanceof Error ? cause.message : "任务读取失败";
  } finally {
    if (ticket === version) loading.value = false;
  }
}
</script>
<template>
  <el-popover
    v-model:visible="open"
    trigger="click"
    placement="bottom-end"
    :width="310"
  >
    <template #reference>
      <button
        type="button"
        class="history-toggle"
        aria-label="切换历史任务"
        :aria-expanded="open"
      >
        <History :size="14" />历史任务
      </button>
    </template>
    <div class="history-list" aria-label="子会话任务" :aria-busy="loading">
      <button
        v-for="task in page.tasks"
        :key="task.taskId"
        type="button"
        :aria-current="selected === task.taskId"
        @click="
          open = false;
          emit('select', task.taskId);
        "
      >
        <span>{{ task.requestPreview || getTaskSummary(task) }}</span>
        <small
          >{{ formatDateTime(task.createdAt, "MM-dd HH:mm:ss") }} ·
          {{ getTaskStatePresentation(task.state).label }}</small
        >
      </button>
      <span v-if="error" role="alert">{{ error }}</span>
      <button
        v-if="error || page.next || loading"
        type="button"
        :disabled="loading"
        @click="load"
      >
        {{ loading ? "正在读取…" : error ? "重试" : "更早的任务" }}
      </button>
      <span v-else-if="!page.tasks.length">暂无历史任务</span>
    </div>
  </el-popover>
</template>
<style scoped>
.history-list {
  max-height: min(360px, 50vh);
  overflow: auto;
  overscroll-behavior: contain;
}
button {
  display: flex;
  align-items: center;
  gap: 4px;
  border: 0;
  background: transparent;
  color: var(--text-color-secondary);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
  padding: 5px 7px;
  border-radius: 5px;
}
.history-list button {
  width: 100%;
  flex-direction: column;
  align-items: stretch;
  text-align: left;
  padding: 8px;
  font-size: 13px;
  color: var(--text-color);
}
.history-list button span {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.history-list small {
  color: var(--text-color-light);
  font-size: 12px;
}
button:hover {
  background: var(--fill-color);
}
button[aria-current="true"],
button[aria-expanded="true"] {
  background: color-mix(in srgb, var(--primary-color) 12%, transparent);
  color: var(--primary-color);
}
</style>
