// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { computed, ref, shallowRef, watch, type Ref } from "vue";
import { backendSubAgentsClient } from "@/services/backend-sub-agents-client";
import { backendToolsClient } from "@/services/backend-tools-client";
import type { SubAgentApproval } from "@/shared/runtime/sub-agents";
import type { BackgroundTaskApprovalRecord } from "@/services/background-tasks/types";
/** Observe only the selected sub-generation's durable approvals. */
export function useSubAgentApprovals(
  taskId: Ref<string | undefined>,
  savedHistory?: Ref<readonly BackgroundTaskApprovalRecord[] | undefined>
) {
  const approvals = shallowRef<SubAgentApproval[]>([]);
  const error = ref<string | null>(null);
  const busy = ref(new Set<string>());
  let version = 0;
  async function refresh() {
    const id = taskId.value,
      ticket = ++version;
    if (!id) return;
    try {
      const next = await backendSubAgentsClient.approvals(id);
      if (ticket !== version || id !== taskId.value) return;
      approvals.value = next;
      error.value = null;
    } catch (cause) {
      if (ticket === version && id === taskId.value)
        error.value =
          cause instanceof Error ? cause.message : "审批暂时无法更新，请重试";
    }
  }
  watch(
    taskId,
    (id, _, cleanup) => {
      ++version;
      approvals.value = [];
      error.value = null;
      if (!id) return;
      let stopped = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const poll = async () => {
        await refresh();
        if (!stopped) timer = setTimeout(() => void poll(), 900);
      };
      void poll();
      cleanup(() => {
        stopped = true;
        ++version;
        clearTimeout(timer);
      });
    },
    { immediate: true }
  );
  async function resolve(item: SubAgentApproval, decision: "approve" | "deny") {
    if (busy.value.has(item.approval.id)) return;
    const selected = taskId.value;
    busy.value.add(item.approval.id);
    ++version;
    try {
      await backendToolsClient.resolveApproval({
        taskId: item.taskId,
        approvalId: item.approval.id,
        decision,
      });
      if (selected === taskId.value) await refresh();
    } catch (cause) {
      if (selected === taskId.value) {
        await refresh();
        error.value =
          cause instanceof Error ? cause.message : "审批操作失败，请刷新后重试";
      }
    } finally {
      busy.value.delete(item.approval.id);
    }
  }
  const history = computed<BackgroundTaskApprovalRecord[]>(() => {
    const records = new Map(
      (savedHistory?.value ?? []).map((record) => [record.requestId, record])
    );
    for (const { approval } of approvals.value) {
      if (approval.status === "pending") continue;
      records.set(approval.id, {
        requestId: approval.id,
        toolId: "",
        methodName: "",
        toolName: approval.title,
        decision: approval.status === "approved" ? "approved" : "rejected",
        origin: approval.audit?.origin ?? "cancelled",
        arbiterEngine: approval.audit?.arbiter?.engine,
        arbiterAction: approval.audit?.arbiter?.action,
        risk: approval.audit?.arbiter?.risk,
        riskLevel: approval.audit?.arbiter?.llm?.riskLevel,
        at: new Date(approval.resolvedAt ?? approval.requestedAt).toISOString(),
      });
    }
    return [...records.values()].sort(
      (a, b) => Date.parse(b.at) - Date.parse(a.at)
    );
  });
  return { approvals, history, error, busy, refresh, resolve };
}
