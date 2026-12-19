<!-- Copyright 2026 miaotouy(Github@miaotouy) -->
<!-- SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";
import { RouterLink } from "vue-router";
import { ExternalLink } from "lucide-vue-next";
import { callExternalAgent } from "@/services/backend-external-agents-client";
import type { ExternalAgentReceipt } from "@/shared/runtime/external-agents";

const props = defineProps<{ receipts: unknown[] }>();
const statuses = ref<Record<string, ExternalAgentReceipt["status"]>>({});
const labels: Record<ExternalAgentReceipt["status"], string> = {
  sending: "正在发送",
  queued: "已入队",
  running: "执行中",
  awaiting_approval: "等待审批",
  awaiting_input: "等待回答",
  stopping: "正在停止",
  completed: "已完成",
  cancelled: "已停止",
  uncertain: "待核对",
  failed: "发送或执行失败",
};
const links = computed(() =>
  props.receipts.flatMap((receipt) => {
    if (!receipt || typeof receipt !== "object") return [];
    const { taskId, linkId, executor, status } = receipt as Record<
      string,
      unknown
    >;
    if (
      typeof taskId !== "string" ||
      typeof linkId !== "string" ||
      typeof executor !== "string"
    )
      return [];
    const liveStatus = statuses.value[taskId] ?? String(status);
    return [
      {
        taskId,
        linkId,
        executor,
        track: !["completed", "failed", "cancelled"].includes(liveStatus),
        label: Object.prototype.hasOwnProperty.call(labels, liveStatus)
          ? labels[liveStatus as ExternalAgentReceipt["status"]]
          : "已提交",
      },
    ];
  })
);
let refreshing = false;
let timer: ReturnType<typeof setInterval>;
async function refresh() {
  const taskIds = links.value
    .filter((link) => link.track)
    .map((link) => link.taskId)
    .slice(0, 32);
  if (!taskIds.length || refreshing) return;
  refreshing = true;
  try {
    statuses.value = {
      ...statuses.value,
      ...(await callExternalAgent("externalAgents.statuses", { taskIds })),
    };
  } catch {
    // Keep the accepted receipt visible while the background host reconnects.
  } finally {
    refreshing = false;
  }
}
onMounted(() => {
  void refresh();
  timer = setInterval(refresh, 2200);
});
onUnmounted(() => clearInterval(timer));
</script>

<template>
  <div v-for="link in links" :key="link.taskId" class="external-receipt">
    <span>{{ link.executor }} · {{ link.label }}</span>
    <RouterLink
      :to="{
        path: '/external-agent-workbench',
        query: { linkId: link.linkId, taskId: link.taskId },
      }"
    >
      <ExternalLink :size="14" aria-hidden="true" />查看运行
    </RouterLink>
  </div>
</template>

<style scoped>
.external-receipt {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  padding: 7px 10px;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  background: var(--card-bg);
  color: var(--text-color);
  font-size: 12px;
}
a {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--primary-color);
}
</style>
