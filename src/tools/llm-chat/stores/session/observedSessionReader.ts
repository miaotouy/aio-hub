// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { Ref } from "vue";
import type {
  ChatSessionDetail,
  ChatSessionIndex,
} from "../../../../shared/chat/session";
import type { SessionSnapshot } from "@/shared/runtime/sessions";
type ObservedSession = Pick<SessionSnapshot, "index" | "detail">;
interface Ports {
  attach(sessionId: string): Promise<unknown>;
  load(sessionId: string): Promise<ObservedSession | null>;
  get(sessionId: string): Promise<ObservedSession | null>;
  apply(
    index: ChatSessionIndex,
    detail: ChatSessionDetail,
    incoming: ObservedSession
  ): Promise<boolean>;
}
/** Shared content observation by ID; neither main-window selection nor generation repair belongs here. */
export function createObservedSessionReader(
  state: {
    sessionIndexMap: Ref<Map<string, ChatSessionIndex>>;
    sessionDetailMap: Ref<Map<string, ChatSessionDetail>>;
  },
  ports: Ports
) {
  const pending = new Map<string, Promise<ChatSessionDetail | null>>();
  return function refreshObservedSession(
    id: string
  ): Promise<ChatSessionDetail | null> {
    const existing = pending.get(id);
    if (existing) return existing;
    const read = (async () => {
      // Establish backend ownership before any legacy loading path can repair active nodes.
      await ports.attach(id);
      const loaded = state.sessionDetailMap.value.has(id);
      const snapshot = await (loaded ? ports.get(id) : ports.load(id));
      if (!snapshot) return null;
      const detail = state.sessionDetailMap.value.get(id);
      const index = state.sessionIndexMap.value.get(id);
      if (!detail || !index) {
        state.sessionIndexMap.value.set(id, snapshot.index);
        state.sessionDetailMap.value.set(id, snapshot.detail);
      } else if (
        (snapshot.index.repositoryRevision ?? 0) >
        (detail.repositoryRevision ?? 0)
      ) {
        if (!(await ports.apply(index, detail, snapshot)))
          throw new Error("子会话有尚未保存的编辑，请先保存或导出，再重试");
      }
      await ports.attach(id);
      return state.sessionDetailMap.value.get(id) ?? null;
    })().finally(() => pending.delete(id));
    pending.set(id, read);
    return read;
  };
}
