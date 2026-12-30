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
import ToolCallingApprovalPanel from "./ToolCallingApprovalPanel.vue";
import { useAppearanceInteractions } from "@/appearance/session";
import { useSessionTaskApprovals } from "../../composables/chat/useSessionTaskApprovals";
import { computed, ref, watch } from "vue";
import { useToolCallingStore } from "../../stores/toolCallingStore";
import { useLlmChatStore } from "../../stores/llmChatStore";
import { useWindowSyncBus } from "@/composables/useWindowSyncBus";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { describeArbitration } from "@/services/decision-arbiter/presentation";

const toolCallingStore = useToolCallingStore();
const llmChatStore = useLlmChatStore();
const bus = useWindowSyncBus();
const errorHandler = createModuleErrorHandler("llm-chat/window-approvals");

/**
 * 本次消息的静默执行开关 (单次状态)
 */
const windowIsSilent = ref(false);
const props = withDefaults(
  defineProps<{ waiting?: boolean; showWindowRequests?: boolean }>(),
  { waiting: false, showWindowRequests: true }
);
const backend = useSessionTaskApprovals(
  () => llmChatStore.currentSessionId,
  () => props.waiting
);
const isSilent = computed(() =>
  backend.hasSilentControl.value ? backend.isSilent.value : windowIsSilent.value
);
async function setSilent(value: boolean) {
  try {
    if (backend.hasSilentControl.value) await backend.setSilent(value);
    if (windowRequests.value.length) windowIsSilent.value = value;
  } catch (error) {
    errorHandler.error(error, "修改工具执行后的停止方式失败，请重试");
  }
}
const windowRequests = computed(() =>
  props.showWindowRequests
    ? toolCallingStore.pendingRequests.filter(
        (r) => r.sessionId === llmChatStore.currentSessionId || !!r.externalId
      )
    : []
);
const currentSessionPendingRequests = computed(() => [
  ...windowRequests.value,
  ...backend.requests.value,
]);
const waitingApproval = computed(
  () => currentSessionPendingRequests.value.length > 0
);
useAppearanceInteractions({ waitingApproval: () => waitingApproval.value });
const presentations = computed(() =>
  Object.fromEntries(
    currentSessionPendingRequests.value.map((item) => {
      const audit =
        ("approval" in item ? item.approval.audit : undefined) ??
        toolCallingStore.getAuditRecord?.(item.request.requestId);
      // 待人工处理时展示此前的模型证据；保留审计中的最终处理来源。
      return [
        item.request.requestId,
        describeArbitration(
          audit?.origin === "manual" && audit.arbiter
            ? { ...audit, origin: audit.arbiter.engine ?? "jev" }
            : audit
        ),
      ];
    })
  )
);

// 当有新的请求进入时，尝试同步节点的静默状态到 UI
watch(
  () => currentSessionPendingRequests.value[0]?.request.requestId,
  () => {
    const detail = llmChatStore.currentSessionDetail;
    if (!detail?.nodes) return;

    // 查找当前正在等待审批的工具节点
    const pendingNode = Object.values(detail.nodes).find(
      (node) =>
        node.role === "tool" &&
        node.status === "generating" &&
        node.metadata?.toolCalls?.some(
          (tc) => tc.status === "awaiting_approval"
        )
    );

    if (pendingNode?.metadata?.isSilent !== undefined) {
      windowIsSilent.value = !!pendingNode.metadata.isSilent;
    } else {
      windowIsSilent.value = false;
    }
  },
  { immediate: true }
);

// 监听静默开关，同步到相关的工具节点元数据中
watch(windowIsSilent, (val) => {
  const sessionId = llmChatStore.currentSessionId;
  const detail = llmChatStore.currentSessionDetail;
  if (!sessionId || !detail || !detail.nodes) return;

  // 找到当前正在等待审批的工具节点 (通常是活动路径上的最后一个 role: 'tool' 节点)
  const pendingNodeId =
    currentSessionPendingRequests.value[0]?.request.requestId;
  if (!pendingNodeId) return;

  // 遍历节点找到对应的工具消息节点
  Object.values(detail.nodes).forEach((node) => {
    if (
      node.role === "tool" &&
      node.status === "generating" &&
      node.metadata?.toolCalls?.some((tc) => tc.status === "awaiting_approval")
    ) {
      if (!node.metadata) node.metadata = {};
      node.metadata.isSilent = val || undefined;
    }
  });
});

async function settleRequests(
  ids: string[],
  decision: "approved" | "rejected"
) {
  if (!ids.length || backend.silentBusy.value) return;
  const visible = new Set(ids);
  const localIds = windowRequests.value
    .filter((r) => visible.has(r.id))
    .map((r) => r.id);
  const tasks = backend.requests.value.filter((r) => visible.has(r.id));
  try {
    await Promise.all([
      backend.settle(tasks, decision === "approved" ? "approve" : "deny"),
      settleWindowRequests(localIds, decision),
    ]);
  } catch (error) {
    errorHandler.error(error, "提交审批决定失败，请重试");
  }
}
async function settleWindowRequests(
  ids: string[],
  decision: "approved" | "rejected"
) {
  if (!ids.length) return;
  if (bus.windowType === "detached-component") {
    await bus.requestAction(
      decision === "approved"
        ? "llm-chat:approve-tool-calls-by-ids"
        : "llm-chat:reject-tool-calls-by-ids",
      { ids }
    );
  } else if (decision === "approved") toolCallingStore.approveByIds(ids);
  else toolCallingStore.rejectByIds(ids);
}
const handleApprove = (id: string) => settleRequests([id], "approved");
const handleReject = (id: string) => settleRequests([id], "rejected");
// 批量操作按当前可见的本会话与外部请求 ID 结算。
const handleApproveAll = () =>
  settleRequests(
    currentSessionPendingRequests.value.map((item) => item.id),
    "approved"
  );
const handleRejectAll = () =>
  settleRequests(
    currentSessionPendingRequests.value.map((item) => item.id),
    "rejected"
  );
</script>

<template>
  <ToolCallingApprovalPanel
    :is-silent="isSilent"
    :show-silent-control="
      backend.hasSilentControl.value || !!windowRequests.length
    "
    :silent-busy="backend.silentBusy.value"
    :requests="currentSessionPendingRequests"
    :window-request-count="windowRequests.length"
    :waiting="waiting"
    :load-failed="backend.loadFailed.value"
    :busy="backend.busy"
    :presentations="presentations"
    :session-key="llmChatStore.currentSessionId"
    @approve="handleApprove"
    @reject="handleReject"
    @approve-all="handleApproveAll"
    @reject-all="handleRejectAll"
    @refresh="backend.refresh"
    @update:is-silent="setSilent"
  />
</template>
