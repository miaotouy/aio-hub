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
import { backendChatGenerationClient } from "@/services/backend-chat-generation-client";
import type { ChatGenerationSnapshot } from "@/shared/runtime/chat-generation";
import type { ToolTaskSnapshot, ToolApproval } from "@/shared/runtime/tools";
import type { ParsedToolRequest } from "@/shared/tool-calling/types";

type Pending = ToolTaskSnapshot & { approval: ToolApproval };
export function useSessionTaskApprovals(
  session: () => string | null | undefined,
  waiting: () => boolean
) {
  const tasks = shallowRef<Pending[]>([]),
    generations = shallowRef<ChatGenerationSnapshot[]>([]),
    loadFailed = ref(false),
    silentBusy = ref(false),
    busy = reactive(new Set<string>());
  const controlledGenerations = computed(() => {
    const ids = new Set(tasks.value.map((task) => task.owner?.generationId));
    return generations.value.filter(
      (run) =>
        run.sessionId === session() && ids.has(run.id) && run.localToolLoop
    );
  });
  const hasSilentControl = computed(
    () => controlledGenerations.value.length > 0
  );
  const isSilent = computed(
    () =>
      hasSilentControl.value &&
      controlledGenerations.value.every((run) => run.isSilent)
  );
  const requests = computed(() =>
    tasks.value
      .filter((t) => t.owner?.sessionId === session())
      .map((t) => ({
        id: t.approval.id,
        taskId: t.id,
        generationId: t.owner?.generationId,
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
      const runs = list.some(
        (t) => t.owner?.sessionId === id && t.owner.generationId
      )
        ? await backendChatGenerationClient.list(id, true)
        : [];
      if (v !== revision || disposed) return;
      generations.value = runs;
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
  async function setSilent(value: boolean) {
    if (silentBusy.value || busy.size) return;
    const ids = controlledGenerations.value.map((run) => run.id);
    if (!ids.length) return;
    silentBusy.value = true;
    ++revision;
    clearTimeout(timer);
    try {
      const results = await Promise.allSettled(
        ids.map((id) => backendChatGenerationClient.setSilent(id, value))
      );
      const updated = new Map(
        results.flatMap((result) =>
          result.status === "fulfilled"
            ? [[result.value.id, result.value] as const]
            : []
        )
      );
      generations.value = generations.value.map(
        (run) => updated.get(run.id) ?? run
      );
      const failure = results.find((result) => result.status === "rejected");
      if (failure?.status === "rejected") throw failure.reason;
    } finally {
      await refresh();
      silentBusy.value = false;
    }
  }
  return {
    requests,
    refresh,
    settle,
    loadFailed,
    busy,
    hasSilentControl,
    isSilent,
    silentBusy,
    setSilent,
  };
}
