// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { getMessageText } from "@/shared/chat/content";
import { listen } from "@/platform/native/events";
import { shallowReactive, watch, type Ref } from "vue";
import type { RequestContextUsage } from "@/shared/chat/context-usage";
import type { ChatGenerationSnapshot } from "@/shared/runtime/chat-generation";
import { isRecordCall, type RecordPreview } from "../../utils/nativeRecords";
import { backendChatGenerationClient } from "@/services/backend-chat-generation-client";
import { backendSessionsClient } from "@/services/backend-sessions-client";
import {
  BackendGenerationObserver,
  type GenerationObserverPorts,
  type GenerationOutput,
  generationControlNode,
  generationIsActive,
} from "../../services/backendGenerationObserver";
import { useChatStorageSeparated } from "../../composables/storage/useChatStorageSeparated";
import { sessionViews } from "../../composables/storage/sessionViews";
import { BranchNavigator } from "../../utils/BranchNavigator";
import {
  projectRuntimeMetadata,
  sessionReadBase,
  projectRuntimeStream,
} from "../../composables/storage/runtimeSessionView";
import {
  completeAndDisposeStreamingMessageSource,
  disposeStreamingMessageSource,
  setStreamingActiveParts,
  setStreamingArtifact,
  syncStreamingMessageContent,
} from "../../composables/chat/useStreamingMessageSources";
import type {
  ChatSessionDetail,
  ChatSessionIndex,
} from "../../../../shared/chat/session";
import { createModuleLogger } from "@/utils/logger";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { redactText } from "@/services/agent-control/redact";
import { deepEqual } from "@/utils/sync-helpers";
const logger = createModuleLogger("llm-chat/backend-generation");
const errors = createModuleErrorHandler("llm-chat/backend-generation");
export function createBackendGenerationManager(state: {
  sessionIndexMap: Ref<Map<string, ChatSessionIndex>>;
  sessionDetailMap: Ref<Map<string, ChatSessionDetail>>;
  generatingNodes: Ref<Set<string>>;
  waitingGenerationSessions: Ref<Map<string, string>>;
}) {
  const queued = shallowReactive(new Map<string, ChatGenerationSnapshot>());
  const snapshots = shallowReactive(new Map<string, ChatGenerationSnapshot>());
  const nativeToolPreviews = shallowReactive(new Map<string, RecordPreview>());
  const previewOwners = new Map<string, string>();
  // No draft is persisted. Keep only the interrupted records for this loaded turn.
  const interrupted = new Map<string, string>();
  function clearInterrupted(session: string) {
    const node = interrupted.get(session);
    if (node) nativeToolPreviews.delete(node);
    interrupted.delete(session);
  }
  watch(
    () => [...state.sessionDetailMap.value.keys()],
    () => {
      for (const id of interrupted.keys())
        if (!state.sessionDetailMap.value.has(id)) clearInterrupted(id);
    }
  );
  const preparation = shallowReactive(new Map<string, string>());
  const contextUsage = shallowReactive(
    new Map<string, { nodeId: string; usage: RequestContextUsage }>()
  );
  // Nodes made by a running reply are still the same branch as its first output.
  const branchOf = shallowReactive(new Map<string, string>());
  const activeRuns = shallowReactive(new Map<string, ChatGenerationSnapshot>());
  // Keep list indicators for sessions without a loaded tree, without observing their streams.
  const unloadedActive = shallowReactive(new Set<string>());
  const sessionNodes = (id: string) =>
    state.sessionDetailMap.value.get(id)?.nodes;
  watch(
    () => {
      const ids = new Set<string>();
      for (const run of activeRuns.values()) {
        const id = generationControlNode(run, sessionNodes(run.sessionId));
        if (id) ids.add(id);
      }
      return ids;
    },
    (current, previous) => {
      for (const id of previous)
        if (!current.has(id)) state.generatingNodes.value.delete(id);
      for (const id of current) state.generatingNodes.value.add(id);
    }
  );
  const storage = useChatStorageSeparated();
  const applied = new WeakMap<ChatSessionDetail, number>();
  // The send receipt and the first stream read often race for the same tree.
  const syncing = new WeakMap<ChatSessionDetail, Promise<boolean | null>>();
  async function syncSession(
    index: ChatSessionIndex,
    detail: ChatSessionDetail,
    minimum?: number,
    signal?: AbortSignal
  ): Promise<boolean | null> {
    while (true) {
      signal?.throwIfAborted();
      if (
        minimum !== undefined &&
        applied.has(detail) &&
        (detail.repositoryRevision ?? 0) >= minimum
      )
        return true;
      const pending = syncing.get(detail);
      if (pending) {
        const result = await pending;
        if (!result) return result;
        // A later event may require a newer snapshot than the receipt did.
        continue;
      }
      const task = (async () => {
        const baseHash = sessionReadBase(detail);
        const snapshot = baseHash
          ? await backendSessionsClient.readChanges(index.id, baseHash)
          : await backendSessionsClient.get(index.id);
        signal?.throwIfAborted();
        if (!snapshot || snapshot.index.repositoryRevision! < (minimum ?? 0))
          return null;
        if (
          !(await storage.applyRuntimeSession(index, detail, snapshot, signal))
        )
          return false;
        applied.set(detail, snapshot.index.repositoryRevision!);
        return true;
      })();
      syncing.set(detail, task);
      try {
        return await task;
      } finally {
        syncing.delete(detail);
      }
    }
  }
  const follow = new Map<string, string>();
  const warned = new Set<string>();
  let lastError = 0;
  const updateSessionActivity = (
    run: ChatGenerationSnapshot,
    previousActivity = run.updatedAt
  ) => {
    const index = state.sessionIndexMap.value.get(run.sessionId);
    const detail = state.sessionDetailMap.value.get(run.sessionId);
    const activity = Math.max(run.updatedAt, previousActivity);
    const timestamp = new Date(activity).toISOString();
    for (const session of [index, detail]) {
      if (session && Date.parse(session.updatedAt) < activity)
        session.updatedAt = timestamp;
    }
  };
  function showOutput(detail: ChatSessionDetail, output: GenerationOutput[]) {
    for (const item of output) {
      const node = detail.nodes[item.nodeId];
      if (!node) continue;
      setStreamingActiveParts(item.nodeId, item.activePartIds);
      if (!projectRuntimeStream(detail, item.nodeId, item.parts)) continue;
      if (node.role === "assistant")
        syncStreamingMessageContent(item.nodeId, getMessageText(node));
    }
  }
  const ports: GenerationObserverPorts = {
    subscribeChanges: (wake) =>
      listen<string[]>("chat-generation://changed", ({ payload }) => {
        if (Array.isArray(payload)) wake(payload);
      }),
    projectionCurrent: (run) => {
      const detail = state.sessionDetailMap.value.get(run.sessionId);
      return (
        !!detail &&
        applied.has(detail) &&
        (detail.repositoryRevision ?? 0) >= run.sessionRevision
      );
    },
    activeScan(runs) {
      const active = new Set(
        runs
          .filter(
            (run) =>
              !run.awaitingStart &&
              !state.sessionDetailMap.value.has(run.sessionId)
          )
          .map((run) => run.sessionId)
      );
      for (const id of unloadedActive)
        if (!active.has(id)) unloadedActive.delete(id);
      for (const id of active) unloadedActive.add(id);
    },
    loaded: (id) => state.sessionDetailMap.value.has(id),
    sessionNodes,
    needsProjection: (run) =>
      run.nodeIds.some((id) =>
        ["waiting", "generating", "queued"].includes(
          state.sessionDetailMap.value.get(run.sessionId)?.nodes[id]?.status ??
            ""
        )
      ),
    ownership: (run) => {
      unloadedActive.delete(run.sessionId);
      if (generationIsActive(run)) clearInterrupted(run.sessionId);
      snapshots.set(run.id, run);
      updateSessionActivity(run);
      for (const id of run.nodeIds)
        branchOf.set(id, run.branchAnchorId ?? run.assistantNodeId);
      if (run.pendingBranch && run.status !== "cancelled")
        queued.set(run.id, run);
      else queued.delete(run.id);
      if (run.status === "waitingApproval")
        state.waitingGenerationSessions.value.set(run.id, run.sessionId);
      else state.waitingGenerationSessions.value.delete(run.id);
      if (generationIsActive(run) && !run.awaitingStart)
        activeRuns.set(run.id, run);
      else activeRuns.delete(run.id);
    },
    nativeToolPreview: (run, preview) => {
      const previous = previewOwners.get(run.id);
      const current = generationIsActive(run) ? preview : undefined;
      if (previous && previous !== current?.nodeId) {
        const node = sessionNodes(run.sessionId)?.[previous];
        const last = nativeToolPreviews.get(previous);
        if (
          node &&
          last &&
          !generationIsActive(run) &&
          run.status !== "completed" &&
          !node.metadata?.toolCallsRequested?.length &&
          last.calls.some(isRecordCall)
        ) {
          clearInterrupted(run.sessionId);
          interrupted.set(run.sessionId, previous);
          nativeToolPreviews.set(previous, {
            nodeId: previous,
            calls: last.calls.filter(isRecordCall),
            interrupted: true,
          });
        } else nativeToolPreviews.delete(previous);
        previewOwners.delete(run.id);
      }
      if (
        current &&
        !deepEqual(nativeToolPreviews.get(current.nodeId), current)
      ) {
        previewOwners.set(run.id, current.nodeId);
        nativeToolPreviews.set(current.nodeId, current);
      }
    },
    contextUsage: (run, usage) => {
      if (!generationIsActive(run)) {
        contextUsage.delete(run.id);
        return;
      }
      if (!usage) return;
      const nodeId = run.assistantNodeId;
      const previous = contextUsage.get(run.id);
      if (previous?.nodeId !== nodeId || !deepEqual(previous.usage, usage))
        contextUsage.set(run.id, { nodeId, usage });
    },
    preparation: (run, message) => {
      if (message && generationIsActive(run)) preparation.set(run.id, message);
      else preparation.delete(run.id);
    },
    usage: (run, updates) => {
      const detail = state.sessionDetailMap.value.get(run.sessionId);
      if (!detail) return;
      for (const update of updates ?? []) {
        const node = detail.nodes[update.nodeId];
        if (!node) continue;
        if (
          node.metadata?.usageIncomplete === update.incomplete &&
          deepEqual(node.metadata.providerUsage, update.providerUsage)
        )
          continue;
        projectRuntimeMetadata(detail, node.id, {
          ...node.metadata,
          usage: update.providerUsage,
          providerUsage: update.providerUsage,
          estimatedUsage: undefined,
          usageIncomplete: update.incomplete,
          contentTokens: update.providerUsage.completionTokens,
        });
      }
    },
    artifact: setStreamingArtifact,
    async project(run, output, signal) {
      signal.throwIfAborted();
      const index = state.sessionIndexMap.value.get(run.sessionId),
        detail = state.sessionDetailMap.value.get(run.sessionId);
      if (!index || !detail) return false as const;
      const previousActivity = Math.max(
        Date.parse(index.updatedAt),
        Date.parse(detail.updatedAt)
      );
      if (
        !follow.has(run.id) &&
        (run.nodeIds.includes(detail.activeLeafId) ||
          (run.branchAnchorId &&
            !run.pendingBranch &&
            (branchOf.get(detail.activeLeafId) ?? detail.activeLeafId) ===
              run.branchAnchorId))
      )
        follow.set(run.id, detail.activeLeafId);
      const previousLeaf = detail.activeLeafId;
      if (
        !applied.has(detail) ||
        (detail.repositoryRevision ?? 0) < run.sessionRevision
      ) {
        const result = await syncSession(
          index,
          detail,
          run.sessionRevision,
          signal
        );
        signal.throwIfAborted();
        if (result === null) throw new Error("生成消息正在同步，请稍后重试");
        if (!result) {
          if (!warned.has(run.sessionId)) {
            warned.add(run.sessionId);
            errors.handle(new Error("当前会话有尚未确认的编辑"), {
              userMessage: "后台回复已更新，当前窗口仍有待保存的修改",
              showToUser: true,
            });
          }
          return false as const;
        }
      }
      const tail =
        run.nodeIds[run.nodeIds.length - 1] ??
        (run.deferredAssistant && !run.pendingBranch
          ? run.inputNodeIds?.[run.inputNodeIds.length - 1]
          : undefined);
      if (
        tail &&
        detail.nodes[tail] &&
        previousLeaf === follow.get(run.id) &&
        (detail.activeLeafId === previousLeaf || detail.activeLeafId === tail)
      ) {
        follow.set(run.id, tail);
        if (previousLeaf !== tail || detail.activeLeafId !== tail) {
          detail.activeLeafId = tail;
          BranchNavigator.updateSelectionMemory(detail, tail);
          sessionViews.remember(detail);
        }
      }
      updateSessionActivity(run, previousActivity);
      if (!generationIsActive(run)) return;
      showOutput(detail, output);
    },
    settled: (run) => {
      if (
        run.pendingBranch &&
        run.status === "error" &&
        !state.sessionDetailMap.value.get(run.sessionId)?.nodes[
          run.pendingBranch.targetId
        ]
      ) {
        errors.handle(new Error(run.error), {
          showToUser: true,
          userMessage: "原发送位置已删除，待发送消息已停止",
        });
      }
      if (run.status !== "completed") {
        const node = state.sessionDetailMap.value.get(run.sessionId)?.nodes[
          run.nodeIds[run.nodeIds.length - 1]
        ];
        logger.warn("聊天生成结束", {
          runId: run.id,
          sessionId: run.sessionId,
          nodeId: run.nodeIds[run.nodeIds.length - 1],
          modelId: run.binding.modelId,
          profileId: run.binding.profileId,
          status: run.status,
          reason: redactText(
            node?.metadata?.error ??
              run.error ??
              (run.status === "cancelled"
                ? "已取消"
                : run.status === "interrupted"
                  ? "后台中断"
                  : "生成失败")
          ),
          errorDetail: node?.metadata?.errorDetail
            ? redactText(node.metadata.errorDetail)
            : undefined,
          elapsedMs: run.updatedAt - run.acceptedAt,
          streamBytes: run.streamBytes,
        });
      }
      for (const id of run.nodeIds) {
        completeAndDisposeStreamingMessageSource(id);
      }
      follow.delete(run.id);
    },
    error: (error) => {
      if (Date.now() - lastError > 20000) {
        lastError = Date.now();
        logger.warn("生成观察暂时中断，将继续连接", error);
      }
    },
  };

  // A detached view follows the upstream leaf and has no local editing baseline.
  // Each mounting owns its readers, so closing A and reopening A cannot reuse a late read.
  function openDetachedView(
    id: string,
    refresh: (minimum: number) => Promise<ChatSessionDetail | null>
  ) {
    const streams = new Map<string, GenerationOutput[]>();
    const reader = new BackendGenerationObserver(backendChatGenerationClient, {
      ...ports,
      projectionCurrent: (run) =>
        (state.sessionDetailMap.value.get(id)?.repositoryRevision ?? 0) >=
        run.sessionRevision,
      async project(run, output, signal) {
        const detail = await refresh(run.sessionRevision);
        signal.throwIfAborted();
        if (!detail) return false;
        if (generationIsActive(run)) {
          streams.set(run.id, output);
          showOutput(detail, output);
        } else streams.delete(run.id);
      },
    });
    reader.listenForChanges();
    return {
      attach: () => reader.attach(id),
      discover: (count: number, activeIds: string[]) =>
        reader.discoverSessionRuns(id, count, activeIds),
      replay(detail: ChatSessionDetail) {
        for (const output of streams.values()) showOutput(detail, output);
      },
      stop() {
        reader.stop();
        clearInterrupted(id);
        for (const run of snapshots.values()) {
          if (run.sessionId !== id) continue;
          snapshots.delete(run.id);
          activeRuns.delete(run.id);
          queued.delete(run.id);
          contextUsage.delete(run.id);
          preparation.delete(run.id);
          state.waitingGenerationSessions.value.delete(run.id);
          const preview = previewOwners.get(run.id);
          if (preview) nativeToolPreviews.delete(preview);
          previewOwners.delete(run.id);
          for (const nodeId of run.nodeIds) {
            branchOf.delete(nodeId);
            if (streams.has(run.id)) {
              setStreamingActiveParts(nodeId, []);
              disposeStreamingMessageSource(nodeId);
            }
          }
        }
        streams.clear();
      },
    };
  }
  const observer = new BackendGenerationObserver(
    backendChatGenerationClient,
    ports
  );
  return Object.assign(observer, {
    openDetachedView,
    syncSession,
    snapshots,
    nativeToolPreviews,
    preparation,
    queued,
    branchOf,
    contextUsage,
    isSessionActive(sessionId: string) {
      return (
        unloadedActive.has(sessionId) ||
        [...activeRuns.values()].some((run) => run.sessionId === sessionId)
      );
    },
    followFrom(runId: string, leaf: string) {
      follow.set(runId, leaf);
    },
  });
}
