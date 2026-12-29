// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { Ref } from "vue";
import type {
  ChatSessionDetail,
  ChatSessionDraft,
} from "@/shared/chat/session";
import type { backendSessionsClient } from "@/services/backend-sessions-client";
import type { createBackendGenerationManager } from "./backendGenerationManager";
import type { SessionMaps } from "./sessionAccessManager";
import type { ChatSelection } from "../../types/sync";
import {
  applyRuntimeDetail,
  applyDetachedChanges,
} from "../../composables/storage/runtimeSessionView";
import { BranchNavigator } from "../../utils/BranchNavigator";

type Saved = Extract<ChatSelection, { kind: "saved" }>;
type Generations = ReturnType<typeof createBackendGenerationManager>;

/** A component owns one selection. Only the upstream window can change it. */
export function createDetachedSessionReader(
  state: SessionMaps & { newSessionDraft: Ref<ChatSessionDraft | null> },
  sessions: Pick<
    typeof backendSessionsClient,
    "get" | "readChanges" | "observeHead"
  >,
  openView: Generations["openDetachedView"],
  requestSelection: () => void,
  report: (error: unknown) => void
) {
  let active: ReturnType<typeof mount> | undefined;
  const details = state.sessionDetailMap.value;
  function mount(initial: Saved) {
    const id = initial.sessionId;
    let selection = initial;
    let closed = false;
    let attached = false;
    let baseHash: string | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let pending: Promise<void> | undefined;
    let checking: Promise<void> | undefined;
    const view = openView(id, refresh);

    function locate(detail: ChatSessionDetail) {
      const leaf = selection.activeLeafId;
      // A selection may arrive before the node is committed. Keep sending disabled
      // until the target exists, even if the snapshot suggests another branch.
      if (!detail.nodes[leaf]) {
        if (
          detail.activeLeafId &&
          (detail.repositoryRevision ?? 0) >= selection.repositoryRevision
        )
          requestSelection();
        detail.activeLeafId = "";
        return;
      }
      detail.activeLeafId = leaf;
      BranchNavigator.updateSelectionMemory(detail, leaf);
    }
    async function load() {
      const current = details.get(id);
      const update =
        current && baseHash
          ? await sessions.readChanges(id, baseHash)
          : await sessions.get(id);
      if (closed) return;
      if (!update) {
        clear();
        state.sessionIndexMap.value.delete(id);
        requestSelection();
        return;
      }
      const index = state.sessionIndexMap.value.get(id);
      if (!index) state.sessionIndexMap.value.set(id, update.index);
      else if (
        (index.repositoryRevision ?? 0) <=
        (update.index.repositoryRevision ?? 0)
      )
        Object.assign(index, update.index);
      if ("baseHash" in update) {
        applyDetachedChanges(current!, update);
      } else if (current) {
        applyRuntimeDetail(current, update.detail);
      } else {
        locate(update.detail);
        details.set(id, update.detail);
      }
      if (current) {
        view.replay(current);
        locate(current);
      }
      baseHash = update.contentHash;
    }
    async function refresh(minimum: number): Promise<ChatSessionDetail | null> {
      while (!closed) {
        const detail = details.get(id);
        if (detail && (detail.repositoryRevision ?? 0) >= minimum)
          return detail;
        if (pending) {
          await pending;
          continue;
        }
        pending = load().finally(() => {
          pending = undefined;
        });
        await pending;
        if (!closed && (details.get(id)?.repositoryRevision ?? 0) < minimum)
          throw new Error("会话版本尚未同步");
      }
      return null;
    }
    async function scan() {
      if (!attached) {
        if (!(await refresh(selection.repositoryRevision)) || closed) return;
        await view.attach();
        if (closed) return;
        attached = true;
      }
      const head = await sessions.observeHead(id);
      if (closed) return;
      if (!head || head.deleted) {
        clear();
        state.sessionIndexMap.value.delete(id);
        requestSelection();
        return;
      }
      if (!(await refresh(head.revision)) || closed) return;
      await view.discover(head.runCount, head.activeRunIds);
    }
    function check() {
      if (closed || checking) return;
      clearTimeout(timer);
      checking = scan()
        .catch((error) => {
          if (!closed) report(error);
        })
        .finally(() => {
          checking = undefined;
          if (!closed) timer = setTimeout(check, 1200);
        });
    }
    return {
      id,
      refresh,
      check,
      select(next: Saved) {
        selection = next;
        const detail = details.get(id);
        if (detail && detail.activeLeafId !== next.activeLeafId) locate(detail);
        if (
          !detail ||
          (detail.repositoryRevision ?? 0) < next.repositoryRevision
        ) {
          void refresh(next.repositoryRevision).catch((error) => {
            if (!closed) report(error);
          });
          check();
        }
      },
      stop() {
        closed = true;
        clearTimeout(timer);
        view.stop();
        details.delete(id);
      },
    };
  }
  function clear() {
    active?.stop();
    active = undefined;
    const draft = state.newSessionDraft.value;
    if (draft) {
      details.delete(draft.index.id);
      state.sessionIndexMap.value.delete(draft.index.id);
      state.newSessionDraft.value = null;
    }
    state.currentSessionId.value = null;
  }
  function select(next: ChatSelection) {
    if (next.kind === "saved" && active?.id === next.sessionId) {
      active.select(next);
      return;
    }
    if (
      next.kind === "draft" &&
      next.draft.index.id === state.newSessionDraft.value?.index.id
    ) {
      state.newSessionDraft.value = next.draft;
      return;
    }
    clear();
    if (next.kind === "draft") {
      state.newSessionDraft.value = next.draft;
      state.currentSessionId.value = next.draft.index.id;
    } else if (next.kind === "saved") {
      state.currentSessionId.value = next.sessionId;
      active = mount(next);
      active.check();
    }
  }
  return {
    select,
    clear,
    check: () => active?.check(),
    refresh(id: string, minimum: number) {
      return active?.id === id ? active.refresh(minimum) : undefined;
    },
  };
}
