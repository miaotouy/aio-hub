// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { Ref } from "vue";
import type {
  ChatSessionIndex,
  ChatSessionDetail,
} from "@/shared/chat/session";
/** Coalesced invalidation reads; loaded drafts are adopted through the baseline-aware session reader. */
export function createSessionImportProjection(
  state: {
    sessionIndexMap: Ref<Map<string, ChatSessionIndex>>;
    sessionDetailMap: Ref<Map<string, ChatSessionDetail>>;
  },
  ports: {
    list(): Promise<{ sessions: ChatSessionIndex[] }>;
    refresh(id: string, revision: number): Promise<unknown>;
  }
) {
  let pending: Promise<void> | undefined,
    again = false;
  return function refresh(): Promise<void> {
    if (pending) {
      again = true;
      return pending;
    }
    pending = (async () => {
      do {
        again = false;
        const catalog = await ports.list(),
          updates: ChatSessionIndex[] = [];
        for (const index of catalog.sessions) {
          const local = state.sessionIndexMap.value.get(index.id),
            detail = state.sessionDetailMap.value.get(index.id);
          // Navigation can advance on acceptance before the session content changes.
          if (
            local &&
            (local.subAgent?.latestTaskId !== index.subAgent?.latestTaskId ||
              local.subAgent?.parentSessionId !==
                index.subAgent?.parentSessionId ||
              local.subAgent?.parentTaskId !== index.subAgent?.parentTaskId ||
              local.subAgent?.agentId !== index.subAgent?.agentId ||
              local.subAgent?.defaultName !== index.subAgent?.defaultName ||
              local.subAgent?.title !== index.subAgent?.title ||
              local.subAgent?.lastUsedAt !== index.subAgent?.lastUsedAt)
          )
            local.subAgent = index.subAgent;
          if (
            detail &&
            local &&
            (detail.repositoryRevision ?? 0) < (index.repositoryRevision ?? 0)
          )
            updates.push(index);
          else if (!detail) state.sessionIndexMap.value.set(index.id, index);
        }
        await Promise.all(
          updates.map((index) =>
            ports.refresh(index.id, index.repositoryRevision!)
          )
        );
      } while (again);
    })().finally(() => {
      pending = undefined;
    });
    return pending;
  };
}
