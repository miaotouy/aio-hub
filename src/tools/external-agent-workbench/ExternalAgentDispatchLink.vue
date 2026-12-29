<!-- Copyright 2026 miaotouy(Github@miaotouy) -->
<!-- SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";
import { RouterLink } from "vue-router";
import { ArrowUpRight, CornerDownRight } from "lucide-vue-next";
import { getMessageText } from "@/shared/chat/message-parts";
import type { ChatMessageNode } from "@/shared/chat/types/message";
import { callExternalAgent } from "@/services/backend-external-agents-client";
import {
  isExternalAgentTerminalStatus,
  type ExternalAgentReceipt,
} from "@/shared/runtime/external-agents";

const props = defineProps<{
  receipts: unknown[];
  resultNodes?: Record<string, ChatMessageNode>;
}>();
type TaskStatus = ExternalAgentReceipt["status"];
const statuses = ref<Record<string, TaskStatus>>({});
const labels: Record<TaskStatus, string> = {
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
const taskHints: Partial<Record<TaskStatus, string>> = {
  awaiting_approval: "在工作台处理此任务的审批。",
  awaiting_input: "在工作台回答智能体的问题。",
  completed: "可在工作台查看本轮交付。",
};

function resultExcerpt(node?: ChatMessageNode) {
  if (!node) return "";
  const lines = getMessageText(node).trim().split(/\r?\n/);
  const content = / 下游任务已(?:完成|结束)$/.test(lines[0])
    ? lines.slice(1)
    : lines;
  const preview = content.find(
    (line) => line.trim() && !/^\s*(?:#+\s|`{3}|\|)/.test(line)
  );
  const line = (preview ?? content.join(" ")).trim().replace(/^[-*>]+\s+/, "");
  return line.length > 160 ? line.slice(0, 160) + "…" : line;
}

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
    const delivered = props.resultNodes?.["external-result-" + taskId];
    const result =
      delivered?.metadata?.origin?.taskId === taskId ? delivered : undefined;
    const recordedStatus = result?.metadata?.externalTaskStatus;
    const liveStatus = statuses.value[taskId];
    const terminalStatus = isExternalAgentTerminalStatus(recordedStatus)
      ? recordedStatus
      : isExternalAgentTerminalStatus(liveStatus)
        ? liveStatus
        : isExternalAgentTerminalStatus(status)
          ? status
          : undefined;
    const displayStatus =
      terminalStatus ?? (result ? undefined : (liveStatus ?? status));
    const knownStatus =
      typeof displayStatus === "string" && Object.hasOwn(labels, displayStatus)
        ? (displayStatus as TaskStatus)
        : undefined;
    return [
      {
        taskId,
        linkId,
        executor,
        track: !terminalStatus,
        hasResult: !!result,
        state: knownStatus,
        label: knownStatus ? labels[knownStatus] : result ? "已结束" : "已提交",
        summary:
          resultExcerpt(result) || (knownStatus && taskHints[knownStatus]),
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
  <article v-for="link in links" :key="link.taskId" class="external-receipt">
    <div class="dispatch-body">
      <div class="dispatch-heading">
        <span class="dispatch-name">
          <CornerDownRight :size="14" aria-hidden="true" />
          <strong>派工给 {{ link.executor }}</strong>
        </span>
        <span class="dispatch-status" :data-state="link.state">{{
          link.label
        }}</span>
      </div>
      <p v-if="link.summary" class="dispatch-summary">{{ link.summary }}</p>
    </div>
    <RouterLink
      class="dispatch-link"
      :data-external-task-link="link.taskId"
      :to="{
        path: '/external-agent-workbench',
        query: { linkId: link.linkId, taskId: link.taskId },
      }"
    >
      {{
        link.hasResult || link.state === "completed"
          ? "查看完整结果"
          : "查看运行"
      }}
      <ArrowUpRight :size="13" aria-hidden="true" />
    </RouterLink>
  </article>
</template>

<style scoped>
.external-receipt {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px 12px;
  margin-block: 4px;
  padding: 7px 9px;
  border: 1px solid var(--border-color);
  border-radius: 7px;
  background: var(--card-bg);
  color: var(--text-color);
  font-size: 12px;
}
.dispatch-body {
  flex: 1 1 210px;
  min-width: 0;
}
.dispatch-heading,
.dispatch-name,
.dispatch-status,
.dispatch-link {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}
.dispatch-heading {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 9px;
}
.dispatch-name strong {
  overflow-wrap: anywhere;
}
.dispatch-name svg {
  flex: none;
  color: var(--primary-color);
}
.dispatch-status {
  --status: var(--text-color-secondary);
  padding: 1px 6px;
  color: var(--text-color);
  background: color-mix(in srgb, var(--status) 12%, transparent);
  border-radius: 4px;
}
.dispatch-status::before {
  content: "";
  width: 5px;
  height: 5px;
  flex: none;
  border-radius: 50%;
  background: var(--status);
}
.dispatch-status[data-state="awaiting_approval"],
.dispatch-status[data-state="awaiting_input"],
.dispatch-status[data-state="uncertain"] {
  --status: var(--warning-color);
}
.dispatch-status[data-state="completed"] {
  --status: var(--success-color, var(--el-color-success));
}
.dispatch-status[data-state="running"] {
  --status: var(--primary-color);
}
.dispatch-status[data-state="failed"] {
  --status: var(--danger-color);
}
.dispatch-summary {
  margin: 4px 0 0;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
  overflow-wrap: anywhere;
  color: var(--text-color-secondary);
  line-height: 1.5;
}
.dispatch-link {
  flex: none;
  margin-inline-start: auto;
  padding: 4px 6px;
  border-radius: 4px;
  color: var(--primary-color);
}
.dispatch-link:hover {
  background: var(--hover-bg);
}
.dispatch-link:focus-visible {
  outline: 2px solid var(--primary-color);
  outline-offset: 1px;
}
</style>
