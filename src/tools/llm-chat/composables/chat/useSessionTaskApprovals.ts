// Copyright 2026 miaotouy(Github@miaotouy) · SPDX-License-Identifier: Apache-2.0
import {
  computed,
  onScopeDispose,
  reactive,
  ref,
  shallowRef,
  watch,
} from "vue";
import { backendToolsClient } from "@/services/backend-tools-client";
import type { ToolTaskSnapshot, ToolApproval } from "@/shared/runtime/tools";
import type { ParsedToolRequest } from "@/shared/tool-calling/types";

type Pending = ToolTaskSnapshot & { approval: ToolApproval };
export function useSessionTaskApprovals(
  session: () => string | null | undefined,
  waiting: () => boolean
) {
  const tasks = shallowRef<Pending[]>([]),
    loadFailed = ref(false),
    busy = reactive(new Set<string>());
  const requests = computed(() =>
    tasks.value
      .filter((t) => t.owner?.sessionId === session())
      .map((t) => ({
        id: t.approval.id,
        taskId: t.id,
        approval: t.approval,
        externalId: undefined,
        expiresAt: t.approval.expiresAt ?? null,
        request: {
          requestId: t.approval.id,
          toolId: t.toolId,
          methodName: t.method,
          toolName: t.method,
          methodDisplayName: t.approval.title,
          rawBlock: "",
          args:
            t.approval.details.type === "canvasFileEdit"
              ? {
                  type: "canvasFileEdit",
                  candidateId: String(t.approval.details.candidateId),
                }
              : {},
        } as ParsedToolRequest,
      }))
  );
  let revision = 0,
    timer: ReturnType<typeof setTimeout> | undefined,
    disposed = false;
  async function refresh() {
    clearTimeout(timer);
    const v = ++revision,
      id = session();
    if (!id || disposed) return;
    try {
      const list = await backendToolsClient.listApprovals();
      if (v !== revision || disposed) return;
      tasks.value = list.filter(
        (t): t is Pending =>
          t.owner?.sessionId === id &&
          t.approval?.status === "pending" &&
          t.approval.phase !== "arbitrating"
      );
      loadFailed.value = false;
    } catch {
      if (v === revision && !disposed) loadFailed.value = true;
    } finally {
      if (v === revision && !disposed && (waiting() || requests.value.length))
        timer = setTimeout(refresh, 1500);
    }
  }
  watch([session, waiting], refresh, { immediate: true });
  onScopeDispose(() => {
    disposed = true;
    clearTimeout(timer);
  });
  async function settle(
    rows: { id: string; taskId: string }[],
    decision: "approve" | "deny"
  ) {
    const pending = rows.filter((r) => !busy.has(r.id));
    if (!pending.length) return;
    pending.forEach((r) => busy.add(r.id));
    try {
      const results = await Promise.allSettled(
        pending.map((r) =>
          backendToolsClient.resolveApproval({
            taskId: r.taskId,
            approvalId: r.id,
            decision,
          })
        )
      );
      const failure = results.find((r) => r.status === "rejected");
      if (failure?.status === "rejected") throw failure.reason;
    } finally {
      await refresh();
      pending.forEach((r) => busy.delete(r.id));
    }
  }
  return { requests, refresh, settle, loadFailed, busy };
}
