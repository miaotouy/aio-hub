// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import { ref, type Ref } from "vue";
import type { RecoveryState } from "../../types/persistence";
import type { ChatMessageNode } from "../../types/message";
import type {
  ChatSessionDetail,
  ChatSessionDraft,
  ChatSessionIndex,
} from "../../types/session";
import type {
  ExportableChatSession,
  ResolvedSessionImport,
  SessionImportConflictStrategy,
} from "../../services/sessionImportExportService";
import { resolveConflicts } from "../../services/sessionImportExportService";
import type { FavoriteFolder } from "../../composables/storage/useChatStorageSeparated";
import {
  refreshLiveGreetingsIfNeeded,
  removeLiveGreetings,
  switchAgentGreetings,
} from "../../services/greetingService";
import {
  isSessionVolatile,
  markSessionPersistent,
  markSessionVolatile,
  useSessionManager,
} from "../../composables/session/useSessionManager";
import {
  loadNewSessionDraft,
  saveNewSessionDraft,
} from "../../composables/storage/useNewSessionDraftStorage";
import { getEffectiveMessageCount } from "../../utils/sessionMessageCount";
import { clearRetrievalCache } from "@/tools/recall/services/api";
import { createModuleLogger } from "@/utils/logger";
import type { createSessionHistoryManager } from "./sessionHistoryManager";
import type { createSessionRuntimeManager } from "./sessionRuntimeManager";

const logger = createModuleLogger("llm-chat/session-lifecycle");

export interface LifecycleState {
  sessionIndexMap: Ref<Map<string, ChatSessionIndex>>;
  sessionDetailMap: Ref<Map<string, ChatSessionDetail>>;
  newSessionDraft?: Ref<ChatSessionDraft | null>;
  currentSessionId: Ref<string | null>;
  favoriteFolders: Ref<FavoriteFolder[]>;
  sessionRecovery: Ref<RecoveryState>;
}

export interface LifecycleManagers {
  runtime: ReturnType<typeof createSessionRuntimeManager>;
  history: ReturnType<typeof createSessionHistoryManager>;
  executeOrProxy: <T>(
    action: string,
    params: unknown,
    localFn: () => T | Promise<T>
  ) => Promise<T>;
  fillMissingTokenMetadata: () => Promise<void>;
  getActivePath: (sessionId?: string | null) => ChatMessageNode[];
  restoreBackendGenerations?: (sessionId: string) => Promise<Set<string>>;
  cancelSessionApprovals?: (sessionId: string, reason: string) => void;
}

export interface InterruptedGenerationRepairResult {
  repairedCount: number;
  completedCount: number;
  erroredCount: number;
}

/**
 * 修复从磁盘加载出的残留 generating / waiting 节点。加载阶段没有对应运行时任务，
 * 因此这些状态必然来自崩溃、强退或进程终止。
 */
export function repairInterruptedGeneratingNodes(
  detail: ChatSessionDetail,
  now = new Date().toISOString(),
  backendOwned = new Set<string>()
): InterruptedGenerationRepairResult {
  let completedCount = 0;
  let erroredCount = 0;

  for (const node of Object.values(detail.nodes || {})) {
    if (
      backendOwned.has(node.id) ||
      (node.status !== "generating" && node.status !== "waiting")
    ) {
      continue;
    }
    const hasContent =
      typeof node.content === "string" && node.content.trim().length > 0;
    node.status = hasContent ? "complete" : "error";
    node.updatedAt = now;
    if (!hasContent) {
      node.metadata = { ...node.metadata, error: "生成意外中断" };
      erroredCount += 1;
    } else {
      completedCount += 1;
    }
  }

  const repairedCount = completedCount + erroredCount;
  if (repairedCount > 0) detail.updatedAt = now;
  return { repairedCount, completedCount, erroredCount };
}

export function createSessionLifecycleManager(
  state: LifecycleState,
  managers: LifecycleManagers
) {
  const newSessionDraft =
    state.newSessionDraft ?? ref<ChatSessionDraft | null>(null);
  function getSessionManager() {
    return useSessionManager();
  }

  async function getStorage() {
    const { useChatStorageSeparated } =
      await import("../../composables/storage/useChatStorageSeparated");
    return useChatStorageSeparated();
  }

  async function getInputManager() {
    const { useChatInputManager } =
      await import("../../composables/input/useChatInputManager");
    return useChatInputManager();
  }

  let recoveryAbortController: AbortController | null = null;
  let latestSwitchRequest = 0;

  function cancelIndexRecovery(): void {
    recoveryAbortController?.abort();
  }

  function startBackgroundIndexRecovery(
    storage: Awaited<ReturnType<typeof getStorage>>
  ): void {
    if (
      recoveryAbortController ||
      state.sessionRecovery.value.status !== "corrupt"
    ) {
      return;
    }
    const abortController = new AbortController();
    recoveryAbortController = abortController;
    state.sessionRecovery.value = {
      ...state.sessionRecovery.value,
      status: "recovering",
    };
    void storage
      .repairIndex({
        signal: abortController.signal,
        concurrency: 4,
        onProgress: (progress) => {
          state.sessionRecovery.value = progress;
        },
        onBatch: (batch) => {
          for (const item of batch) {
            state.sessionIndexMap.value.set(item.id, item);
          }
        },
      })
      .then(async (result) => {
        if (result.cancelled) {
          state.sessionRecovery.value = storage.getRecoveryState();
          return;
        }
        const latest = await storage.loadSessionsIndex();
        state.favoriteFolders.value = latest.favoriteFolders;
        if (!newSessionDraft.value) {
          state.currentSessionId.value = latest.currentSessionId;
        }
        await restoreNewSessionDraft(
          new Set(latest.sessions.map((session) => session.id))
        );
      })
      .catch((error) => {
        logger.error("后台恢复会话索引失败", error);
        state.sessionRecovery.value = {
          ...state.sessionRecovery.value,
          status: "corrupt",
        };
      })
      .finally(() => {
        recoveryAbortController = null;
      });
  }

  async function persistInterruptedGenerationRepair(
    index: ChatSessionIndex,
    detail: ChatSessionDetail
  ): Promise<void> {
    const owned = await managers.restoreBackendGenerations?.(detail.id);
    const repair = repairInterruptedGeneratingNodes(detail, undefined, owned);
    if (repair.repairedCount === 0) return;

    index.updatedAt = detail.updatedAt;
    const sessionManager = getSessionManager();
    sessionManager.updateMessageCount(
      detail.id,
      detail.nodes,
      state.sessionIndexMap.value
    );
    sessionManager.persistSession(index, detail, state.currentSessionId.value);
    logger.warn("加载会话时已修复残留生成状态", {
      sessionId: detail.id,
      ...repair,
    });
  }

  function normalizeLoadedDetail(
    sessionId: string,
    fullSession: {
      index: ChatSessionIndex;
      detail?: Partial<ChatSessionDetail>;
    }
  ): ChatSessionDetail | null {
    if (!fullSession.detail) return null;
    const {
      nodes,
      rootNodeId,
      activeLeafId,
      history,
      historyIndex,
      updatedAt,
    } = fullSession.detail;
    if (!nodes || !rootNodeId || !activeLeafId) return null;

    return {
      id: sessionId,
      repositoryRevision: fullSession.detail.repositoryRevision,
      nodes,
      rootNodeId,
      activeLeafId,
      updatedAt: updatedAt || fullSession.index.updatedAt,
      history: history && history.length > 0 ? history : [],
      historyIndex: historyIndex !== undefined ? historyIndex : -1,
      parameterOverrides: fullSession.detail.parameterOverrides,
      agentUsage: fullSession.detail.agentUsage,
    };
  }

  async function ensureSessionDetail(
    sessionId: string
  ): Promise<ChatSessionDetail | null> {
    const existing = state.sessionDetailMap.value.get(sessionId);
    if (existing) return existing;

    const storage = await getStorage();
    const fullSession = await storage.loadSession(sessionId);
    if (!fullSession) return null;

    const detail = normalizeLoadedDetail(sessionId, fullSession);
    if (detail) {
      const index =
        state.sessionIndexMap.value.get(sessionId) || fullSession.index;
      state.sessionIndexMap.value.set(sessionId, index);
      state.sessionDetailMap.value.set(sessionId, detail);
      await persistInterruptedGenerationRepair(index, detail);
      logger.info("会话详情按需加载完成", { sessionId });
    }
    return detail;
  }

  function cleanupSessionMemory(sessionId: string): void {
    managers.cancelSessionApprovals?.(sessionId, "会话已删除或清理");
    managers.runtime.clearSessionRuntime(sessionId);
    managers.history.cleanupSession(sessionId);
  }

  async function cleanupSessionDraft(sessionId: string): Promise<void> {
    const inputManager = await getInputManager();
    inputManager.clearDraft(sessionId);
  }

  function persistSessions(): void {
    const sessionManager = getSessionManager();
    const allSessions = Array.from(state.sessionIndexMap.value.values()).map(
      (idx) => {
        const detail = state.sessionDetailMap.value.get(idx.id);
        return { index: idx, detail: detail || undefined };
      }
    );
    sessionManager.persistSessions(
      allSessions,
      state.currentSessionId.value,
      state.favoriteFolders.value
    );
  }

  async function updateNewSessionAgent(agentId: string | null): Promise<void> {
    return managers.executeOrProxy(
      "update-new-session-agent",
      { agentId },
      async () => {
        const draft = newSessionDraft.value;
        if (!draft) return;

        const sessionManager = getSessionManager();
        if (!agentId) {
          removeLiveGreetings(draft.detail);
          draft.index.displayAgentId = null;
          sessionManager.updateMessageCount(
            draft.index.id,
            draft.detail.nodes,
            state.sessionIndexMap.value
          );
          await saveNewSessionDraft(draft);
          return;
        }

        const { useAgentStore } =
          await import("@/tools/agent-manager/stores/agentStore");
        const { useUserProfileStore } = await import("../userProfileStore");
        const agentStore = useAgentStore();
        const userProfileStore = useUserProfileStore();
        const agent = await agentStore.loadAgentDetails(agentId);

        if (!agent) {
          removeLiveGreetings(draft.detail);
          draft.index.displayAgentId = null;
          sessionManager.updateMessageCount(
            draft.index.id,
            draft.detail.nodes,
            state.sessionIndexMap.value
          );
          await saveNewSessionDraft(draft);
          return;
        }

        const effectiveUserProfile = userProfileStore.getEffectiveProfile(
          agent.userProfileId
        );
        await switchAgentGreetings(
          draft.index,
          draft.detail,
          agent,
          effectiveUserProfile
        );
        draft.index.displayAgentId = agent.id;
        sessionManager.updateMessageCount(
          draft.index.id,
          draft.detail.nodes,
          state.sessionIndexMap.value
        );
        await saveNewSessionDraft(draft);
      }
    );
  }

  async function beginNewSession(
    agentId: string,
    name?: string
  ): Promise<string> {
    // 新会话选择同样使较慢的历史会话切换请求失效。
    ++latestSwitchRequest;
    return managers.executeOrProxy(
      "begin-new-session",
      { agentId, name },
      async () => {
        const sessionManager = getSessionManager();
        const existingDraft = newSessionDraft.value;
        if (existingDraft) {
          state.currentSessionId.value = existingDraft.index.id;
          await sessionManager.updateCurrentSessionId(null);
          await updateNewSessionAgent(agentId);
          return existingDraft.index.id;
        }

        const { index, detail, sessionId } = await sessionManager.createSession(
          agentId,
          name
        );

        markSessionVolatile(sessionId);
        newSessionDraft.value = { index, detail };
        state.sessionIndexMap.value.set(sessionId, index);
        state.sessionDetailMap.value.set(sessionId, detail);
        state.currentSessionId.value = sessionId;
        await managers.history.clearHistory(sessionId);
        // 先保存稳定身份，再提交新会话选择；输入草稿继续绑定同一个 ID。
        await saveNewSessionDraft(newSessionDraft.value);
        await sessionManager.updateCurrentSessionId(null);

        logger.info("进入虚拟新会话", { sessionId, agentId });
        return sessionId;
      }
    );
  }

  async function materializeNewSession(): Promise<string | null> {
    return managers.executeOrProxy("materialize-new-session", {}, async () => {
      const draft = newSessionDraft.value;
      if (!draft) return state.currentSessionId.value;

      const sessionId = draft.index.id;
      const sessionManager = getSessionManager();
      sessionManager.updateMessageCount(
        sessionId,
        draft.detail.nodes,
        state.sessionIndexMap.value
      );

      // 先落盘会话内容并写入索引，再持久化当前选择。这样在首条消息
      // 发送过程中退出应用，也不会留下一个无法加载的当前会话 ID。
      const storage = await getStorage();
      await storage.persistSession(draft.index, draft.detail);
      await sessionManager.updateCurrentSessionId(sessionId);

      markSessionPersistent(sessionId);
      newSessionDraft.value = null;
      state.currentSessionId.value = sessionId;
      // 正式会话已经提交，清理失败由下次加载收敛，保持本次发送可继续。
      await saveNewSessionDraft(null).catch((error) => {
        logger.warn("清理已提升会话的草稿恢复记录失败", error);
      });

      logger.info("虚拟新会话已提升为正式会话", { sessionId });
      return sessionId;
    });
  }

  async function createSession(
    agentId: string,
    name?: string
  ): Promise<string> {
    return managers.executeOrProxy(
      "create-session",
      { agentId, name },
      async () => {
        const sessionManager = getSessionManager();
        const { index, detail, sessionId } = await sessionManager.createSession(
          agentId,
          name
        );

        state.sessionIndexMap.value.set(sessionId, index);
        state.sessionDetailMap.value.set(sessionId, detail);
        state.currentSessionId.value = sessionId;

        sessionManager.updateMessageCount(
          sessionId,
          detail.nodes,
          state.sessionIndexMap.value
        );
        sessionManager.persistSession(
          index,
          detail,
          state.currentSessionId.value
        );
        await managers.history.clearHistory(sessionId);
        await sessionManager.updateCurrentSessionId(sessionId);

        return sessionId;
      }
    );
  }

  async function deleteSession(sessionId: string): Promise<void> {
    return managers.executeOrProxy(
      "delete-session",
      { sessionId },
      async () => {
        const sessionManager = getSessionManager();
        const { newCurrentSessionId } = await sessionManager.deleteSession(
          Array.from(state.sessionIndexMap.value.values()).filter(
            (session) => !isSessionVolatile(session.id)
          ),
          sessionId,
          state.currentSessionId.value
        );

        cleanupSessionMemory(sessionId);
        state.sessionIndexMap.value.delete(sessionId);
        state.sessionDetailMap.value.delete(sessionId);
        await cleanupSessionDraft(sessionId);

        if (state.currentSessionId.value === sessionId) {
          state.currentSessionId.value = newCurrentSessionId;
          if (state.currentSessionId.value) {
            await switchSession(state.currentSessionId.value);
          } else {
            // Batch persistence intentionally does not update the active-session
            // slot, so explicitly clear it when the deleted session was the last one.
            await sessionManager.updateCurrentSessionId(null);
          }
        }

        persistSessions();
      }
    );
  }

  async function batchDeleteSessions(sessionIds: string[]): Promise<void> {
    return managers.executeOrProxy(
      "batch-delete-sessions",
      { sessionIds },
      async () => {
        const idsToDelete = [...new Set(sessionIds)].filter((id) =>
          state.sessionIndexMap.value.has(id)
        );
        if (idsToDelete.length === 0) return;

        const storage = await getStorage();
        const inputManager = await getInputManager();
        const deleteIdSet = new Set(idsToDelete);
        const remainingSessions = Array.from(
          state.sessionIndexMap.value.values()
        )
          .filter((session) => !deleteIdSet.has(session.id))
          .sort(
            (a, b) =>
              new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
          );

        let nextCurrentSessionId = state.currentSessionId.value;
        if (nextCurrentSessionId && deleteIdSet.has(nextCurrentSessionId)) {
          nextCurrentSessionId = remainingSessions[0]?.id || null;
        }

        for (const id of idsToDelete) {
          await storage.deleteSession(id);
          cleanupSessionMemory(id);
          state.sessionIndexMap.value.delete(id);
          state.sessionDetailMap.value.delete(id);
          inputManager.clearDraft(id);
        }

        state.currentSessionId.value = nextCurrentSessionId;
        if (nextCurrentSessionId) {
          await switchSession(nextCurrentSessionId);
        } else {
          const sessionManager = getSessionManager();
          await sessionManager.updateCurrentSessionId(null);
        }

        persistSessions();
        logger.info("已批量删除会话", { count: idsToDelete.length });
      }
    );
  }

  async function importSessions(
    sessionsToImport: ExportableChatSession[],
    strategy: SessionImportConflictStrategy = "keep"
  ): Promise<ResolvedSessionImport> {
    return managers.executeOrProxy(
      "import-sessions",
      { sessions: sessionsToImport, strategy },
      async () => {
        const storage = await getStorage();
        const resolved = resolveConflicts(
          sessionsToImport,
          strategy,
          new Set(state.sessionIndexMap.value.keys())
        );

        for (const session of resolved.sessions) {
          const messageCount = getEffectiveMessageCount(
            session.detail.nodes,
            session.detail.rootNodeId
          );
          const index: ChatSessionIndex = {
            ...session.index,
            messageCount,
            updatedAt: session.detail.updatedAt || session.index.updatedAt,
            favoriteFolderId: session.index.favoriteFolderId ?? null,
          };
          const detail: ChatSessionDetail = {
            ...session.detail,
            id: index.id,
            updatedAt: index.updatedAt,
            history: session.detail.history || [],
            historyIndex: session.detail.historyIndex ?? -1,
          };

          // Explicit overwrite uses the local catalog's version, never a version
          // carried by a foreign backup. Publish the import after acceptance.
          const baseline = state.sessionIndexMap.value.get(
            index.id
          )?.repositoryRevision;
          index.repositoryRevision = baseline;
          detail.repositoryRevision = baseline;
          await storage.importSession(index, detail);
          state.sessionIndexMap.value.set(index.id, index);
          state.sessionDetailMap.value.set(index.id, detail);
        }

        persistSessions();
        logger.info("会话批量导入完成", {
          importedCount: resolved.importedCount,
          skippedCount: resolved.skippedCount,
          renamedCount: resolved.renamedCount,
          overwrittenCount: resolved.overwrittenCount,
        });
        return resolved;
      }
    );
  }

  async function clearEmptySessions(options?: {
    preferredOrderIds?: string[];
  }): Promise<number> {
    return managers.executeOrProxy(
      "clear-empty-sessions",
      { options },
      async () => {
        const storage = await getStorage();
        const inputManager = await getInputManager();
        const sessionIndexes = Array.from(
          state.sessionIndexMap.value.values()
        ).filter((session) => !isSessionVolatile(session.id));
        const emptySessionIds = sessionIndexes
          .filter((session) => (session.messageCount ?? 0) === 0)
          .map((session) => session.id);

        if (emptySessionIds.length === 0) return 0;

        const emptyIdSet = new Set(emptySessionIds);
        const remainingSessions = sessionIndexes.filter(
          (session) => !emptyIdSet.has(session.id)
        );
        const pickNeighborSessionId = (): string | null => {
          const currentId = state.currentSessionId.value;
          const orderedIds = options?.preferredOrderIds || [];
          const currentIndex = currentId ? orderedIds.indexOf(currentId) : -1;
          if (currentIndex !== -1) {
            for (let i = currentIndex + 1; i < orderedIds.length; i++) {
              const id = orderedIds[i];
              if (!emptyIdSet.has(id) && state.sessionIndexMap.value.has(id)) {
                return id;
              }
            }
            for (let i = currentIndex - 1; i >= 0; i--) {
              const id = orderedIds[i];
              if (!emptyIdSet.has(id) && state.sessionIndexMap.value.has(id)) {
                return id;
              }
            }
          }

          return (
            [...remainingSessions].sort(
              (a, b) =>
                new Date(b.updatedAt).getTime() -
                new Date(a.updatedAt).getTime()
            )[0]?.id || null
          );
        };

        let nextCurrentSessionId = state.currentSessionId.value;
        if (nextCurrentSessionId && emptyIdSet.has(nextCurrentSessionId)) {
          nextCurrentSessionId = pickNeighborSessionId();
        }

        for (const id of emptySessionIds) {
          await storage.deleteSession(id);
          cleanupSessionMemory(id);
          state.sessionIndexMap.value.delete(id);
          state.sessionDetailMap.value.delete(id);
          inputManager.clearDraft(id);
        }

        state.currentSessionId.value = nextCurrentSessionId;
        if (nextCurrentSessionId) {
          await switchSession(nextCurrentSessionId);
        } else {
          const sessionManager = getSessionManager();
          await sessionManager.updateCurrentSessionId(null);
        }

        persistSessions();
        logger.info("已清理空会话", { count: emptySessionIds.length });
        return emptySessionIds.length;
      }
    );
  }

  async function refreshSessionsIndex(): Promise<{
    repairedCount: number;
    failedCount: number;
    cancelled: boolean;
  }> {
    return managers.executeOrProxy("refresh-sessions-index", {}, async () => {
      if (recoveryAbortController) {
        throw new Error("会话索引恢复正在进行中");
      }
      const storage = await getStorage();
      const sessionManager = getSessionManager();
      const abortController = new AbortController();
      recoveryAbortController = abortController;
      state.sessionRecovery.value = {
        status: "recovering",
        failedSessionCount: 0,
        scannedSessionCount: 0,
      };

      try {
        const result = await storage.repairIndex({
          signal: abortController.signal,
          concurrency: 4,
          onProgress: (progress) => {
            state.sessionRecovery.value = progress;
          },
          onBatch: (batch) => {
            for (const item of batch) {
              state.sessionIndexMap.value.set(item.id, item);
            }
          },
        });
        state.sessionRecovery.value = storage.getRecoveryState();
        if (result.cancelled) return result;

        const {
          sessions: refreshedSessions,
          favoriteFolders: refreshedFavoriteFolders,
        } = await sessionManager.loadSessionsIndex();

        const nextMap = new Map<string, ChatSessionIndex>();
        refreshedSessions.forEach((session) => {
          nextMap.set(session.id, session);
        });
        if (newSessionDraft.value) {
          nextMap.set(
            newSessionDraft.value.index.id,
            newSessionDraft.value.index
          );
        }
        state.sessionIndexMap.value = nextMap;
        await restoreNewSessionDraft(
          new Set(refreshedSessions.map((session) => session.id))
        );
        state.favoriteFolders.value = refreshedFavoriteFolders;
        if (
          !state.currentSessionId.value ||
          !nextMap.has(state.currentSessionId.value)
        ) {
          state.currentSessionId.value =
            [...nextMap.values()].sort(
              (a, b) =>
                new Date(b.updatedAt).getTime() -
                new Date(a.updatedAt).getTime()
            )[0]?.id || null;
        }

        logger.info("会话列表索引已刷新", {
          sessionCount: refreshedSessions.length,
          repairedCount: result.repairedCount,
          failedCount: result.failedCount,
        });
        return result;
      } catch (error) {
        state.sessionRecovery.value = {
          ...state.sessionRecovery.value,
          status: "corrupt",
        };
        throw error;
      } finally {
        if (recoveryAbortController === abortController) {
          recoveryAbortController = null;
        }
      }
    });
  }

  async function updateSession(
    sessionId: string,
    updates: Partial<ChatSessionIndex & ChatSessionDetail>
  ): Promise<void> {
    return managers.executeOrProxy(
      "update-session",
      { sessionId, updates },
      async () => {
        const sessionManager = getSessionManager();

        // 如果更新了智能体绑定，尝试同步切换开场白
        if (updates.displayAgentId) {
          const index = state.sessionIndexMap.value.get(sessionId);
          const detail = await ensureSessionDetail(sessionId);

          if (
            index &&
            detail &&
            index.displayAgentId !== updates.displayAgentId
          ) {
            const { useAgentStore } =
              await import("@/tools/agent-manager/stores/agentStore");
            const { useUserProfileStore } = await import("../userProfileStore");
            const { switchAgentGreetings } =
              await import("../../services/greetingService");

            const agentStore = useAgentStore();
            const userProfileStore = useUserProfileStore();
            const agent = await agentStore.loadAgentDetails(
              updates.displayAgentId
            );

            if (agent) {
              const effectiveUserProfile = userProfileStore.getEffectiveProfile(
                agent.userProfileId
              );
              const changed = await switchAgentGreetings(
                index,
                detail,
                agent,
                effectiveUserProfile
              );
              if (changed) {
                sessionManager.updateMessageCount(
                  sessionId,
                  detail.nodes,
                  state.sessionIndexMap.value
                );
              }
            }
          }
        }

        sessionManager.updateSession(
          sessionId,
          updates,
          state.sessionIndexMap.value,
          state.sessionDetailMap.value
        );

        const index = state.sessionIndexMap.value.get(sessionId);
        const detail = state.sessionDetailMap.value.get(sessionId);
        if (index && detail && sessionId === newSessionDraft.value?.index.id) {
          await saveNewSessionDraft({ index, detail });
        } else if (index && detail) {
          sessionManager.persistSession(
            index,
            detail,
            state.currentSessionId.value
          );
        }
      }
    );
  }

  async function restoreNewSessionDraft(
    persistentIds: ReadonlySet<string>
  ): Promise<void> {
    if (state.sessionRecovery.value.status !== "ready") return;
    const draft = newSessionDraft.value || (await loadNewSessionDraft());
    if (!draft) return;
    if (persistentIds.has(draft.index.id)) {
      markSessionPersistent(draft.index.id);
      newSessionDraft.value = null;
      // 首次发送可能在正式索引写入后、选择提交前退出，沿用同一 ID 恢复输入。
      if (!state.currentSessionId.value) {
        await ensureSessionDetail(draft.index.id);
        state.currentSessionId.value = draft.index.id;
        await getSessionManager().updateCurrentSessionId(draft.index.id);
      }
      await saveNewSessionDraft(null).catch((error) => {
        logger.warn("清理已提升会话的草稿恢复记录失败", error);
      });
      return;
    }

    // 磁盘草稿仅保存身份和配置，消息树恢复后按当前角色重新生成开场。
    if (!newSessionDraft.value && draft.index.displayAgentId) {
      const { useAgentStore } =
        await import("@/tools/agent-manager/stores/agentStore");
      const { useUserProfileStore } = await import("../userProfileStore");
      const agentStore = useAgentStore();
      const userProfileStore = useUserProfileStore();
      // 会话、角色和用户档案会并行启动加载，开场宏需要完整的角色与档案。
      await Promise.all([
        agentStore.loadAgents(),
        userProfileStore.loadProfiles(),
      ]);
      const agent = await agentStore.loadAgentDetails(
        draft.index.displayAgentId
      );
      if (agent) {
        await switchAgentGreetings(
          draft.index,
          draft.detail,
          agent,
          userProfileStore.getEffectiveProfile(agent.userProfileId)
        );
      }
    }

    markSessionVolatile(draft.index.id);
    newSessionDraft.value = draft;
    state.sessionIndexMap.value.set(draft.index.id, draft.index);
    state.sessionDetailMap.value.set(draft.index.id, draft.detail);
    if (!state.currentSessionId.value)
      state.currentSessionId.value = draft.index.id;
  }

  async function loadSessions(): Promise<void> {
    const sessionManager = getSessionManager();
    const storage = await getStorage();

    const {
      sessions: indexItems,
      currentSessionId: loadedId,
      favoriteFolders: loadedFavoriteFolders,
      recoveryState,
    } = await sessionManager.loadSessionsIndex();

    state.sessionIndexMap.value.clear();
    indexItems.forEach((item) => {
      state.sessionIndexMap.value.set(item.id, item);
    });

    state.currentSessionId.value = loadedId;
    state.favoriteFolders.value = loadedFavoriteFolders;
    state.sessionRecovery.value = recoveryState;

    if (loadedId) {
      const fullSession = await storage.loadSession(loadedId);
      if (fullSession) {
        const detail = normalizeLoadedDetail(loadedId, fullSession);
        if (detail) {
          const index =
            state.sessionIndexMap.value.get(loadedId) || fullSession.index;
          await persistInterruptedGenerationRepair(index, detail);
          state.sessionIndexMap.value.set(loadedId, index);
          state.sessionDetailMap.value.set(loadedId, detail);
          logger.info("当前活跃会话详情加载完成", { sessionId: loadedId });
        }
      }
    }

    const detail = loadedId ? state.sessionDetailMap.value.get(loadedId) : null;
    if (
      detail &&
      !managers.runtime.isSessionGenerating(detail.id) &&
      (detail.history === undefined ||
        detail.historyIndex === undefined ||
        detail.history.length === 0)
    ) {
      await managers.history.clearHistory(detail.id);
      logger.info("为加载的当前会话初始化了历史堆栈", {
        sessionId: detail.id,
      });
    }

    await restoreNewSessionDraft(
      new Set(indexItems.map((session) => session.id))
    );
    await managers.fillMissingTokenMetadata();

    if (recoveryState.status === "corrupt") {
      startBackgroundIndexRecovery(storage);
      return;
    }

    // Normal startup only compares directory names with the index. It does not
    // parse every session file or block first paint.
    void storage
      .reconcileIndexIncrementally({
        concurrency: 4,
        onNewSessions: (sessions) => {
          for (const session of sessions) {
            state.sessionIndexMap.value.set(session.id, session);
          }
        },
      })
      .catch((error) => logger.warn("增量核对会话索引失败", error));
  }

  const reloadingSessionIds = new Set<string>();

  async function reloadSession(sessionId: string): Promise<void> {
    return managers.executeOrProxy(
      "reload-session",
      { sessionId },
      async () => {
        if (reloadingSessionIds.has(sessionId)) {
          throw new Error("会话正在重新加载，请稍候");
        }
        const previousIndex = state.sessionIndexMap.value.get(sessionId);
        if (!previousIndex) throw new Error("会话已被删除");
        if (
          newSessionDraft.value?.index.id === sessionId ||
          isSessionVolatile(sessionId)
        ) {
          throw new Error("新会话尚未保存到文件");
        }
        const assertIdle = () => {
          const detail = state.sessionDetailMap.value.get(sessionId);
          if (
            managers.runtime.isSessionGenerating(sessionId) ||
            Object.values(detail?.nodes ?? {}).some(
              (node) =>
                node.status === "queued" || node.metadata?.isQueued === true
            )
          ) {
            throw new Error("请先停止该会话的生成和排队任务，再重新加载");
          }
        };
        assertIdle();
        managers.runtime.clearSessionRuntime(sessionId);
        const before = JSON.stringify(
          state.sessionDetailMap.value.get(sessionId)
        );
        reloadingSessionIds.add(sessionId);
        try {
          const storage = await getStorage();
          const loaded = await storage.loadSession(sessionId, true);
          if (!loaded)
            throw new Error("读取会话文件失败，请检查文件是否存在且格式正确");
          const detail = normalizeLoadedDetail(sessionId, loaded);
          if (!detail) throw new Error("会话文件缺少有效的消息树");
          assertIdle();
          if (
            !state.sessionIndexMap.value.has(sessionId) ||
            before !==
              JSON.stringify(state.sessionDetailMap.value.get(sessionId))
          ) {
            throw new Error("读取期间会话发生了变化，请重试");
          }
          const currentIndex = state.sessionIndexMap.value.get(sessionId)!;
          const index = {
            ...loaded.index,
            isFavorite: currentIndex.isFavorite,
            favoriteFolderId: currentIndex.favoriteFolderId,
          };
          repairInterruptedGeneratingNodes(detail);
          managers.runtime.clearSessionRuntime(sessionId);
          managers.history.cleanupSession(sessionId);
          state.sessionIndexMap.value.set(sessionId, index);
          state.sessionDetailMap.value.set(sessionId, detail);
          await clearRetrievalCache();
          // 只更新列表索引，文件正文保持外部修改后的内容。
          await storage.saveSessionIndex(index);
          logger.info("已从文件重新加载会话", { sessionId });
        } finally {
          reloadingSessionIds.delete(sessionId);
        }
      }
    );
  }

  async function switchSession(sessionId: string): Promise<void> {
    const switchRequest = ++latestSwitchRequest;
    return managers.executeOrProxy(
      "switch-session",
      { sessionId },
      async () => {
        // Background tasks can create sessions before this window refreshes its catalog.
        const detail = await ensureSessionDetail(sessionId);
        const index = state.sessionIndexMap.value.get(sessionId);
        if (!index || !detail)
          throw new Error("会话已删除或暂时无法读取，请刷新后重试");
        if (
          detail &&
          !managers.runtime.isSessionGenerating(detail.id) &&
          (detail.history === undefined ||
            detail.historyIndex === undefined ||
            detail.history.length === 0)
        ) {
          await managers.history.clearHistory(sessionId);
          logger.info("为会话初始化了历史堆栈", { sessionId });
        }

        if (
          detail &&
          index.displayAgentId &&
          !managers.runtime.isSessionGenerating(detail.id)
        ) {
          const { useAgentStore } =
            await import("@/tools/agent-manager/stores/agentStore");
          const { useUserProfileStore } = await import("../userProfileStore");
          const agentStore = useAgentStore();
          const userProfileStore = useUserProfileStore();
          const agent = await agentStore.loadAgentDetails(index.displayAgentId);
          if (agent) {
            const effectiveUserProfile = userProfileStore.getEffectiveProfile(
              agent.userProfileId
            );
            if (sessionId === newSessionDraft.value?.index.id) {
              await updateNewSessionAgent(agent.id);
            }
            const changed = await refreshLiveGreetingsIfNeeded(
              index,
              detail,
              agent,
              effectiveUserProfile
            );
            if (changed) {
              const sessionManager = getSessionManager();
              sessionManager.updateMessageCount(
                sessionId,
                detail.nodes,
                state.sessionIndexMap.value
              );
              sessionManager.persistSession(index, detail, sessionId);
              logger.info("切换会话时已同步未固化开场白", {
                sessionId,
                agentId: agent.id,
              });
            }
          }
        }

        // A slower earlier click must not overwrite a newer session choice.
        if (switchRequest !== latestSwitchRequest) return;

        state.currentSessionId.value = sessionId;
        const sessionManager = getSessionManager();
        // Await the selection commit. Content saves are intentionally allowed
        // to run independently, but the last selected session must be durable
        // before this operation reports success to the UI.
        await sessionManager.updateCurrentSessionId(
          sessionId === newSessionDraft.value?.index.id ? null : sessionId
        );
        logger.info("切换会话", { sessionId, sessionName: index.name });
      }
    );
  }

  function createFavoriteFolderId(): string {
    if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
      return `folder-${crypto.randomUUID()}`;
    }
    return `folder-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  }

  async function toggleFavorite(sessionId: string): Promise<void> {
    return managers.executeOrProxy("toggle-favorite", { sessionId }, () => {
      const index = state.sessionIndexMap.value.get(sessionId);
      if (!index) return;

      index.isFavorite = !index.isFavorite;
      if (!index.isFavorite) {
        index.favoriteFolderId = null;
      }
      index.updatedAt = new Date().toISOString();
      persistSessions();
    });
  }

  async function createFavoriteFolder(
    name: string,
    icon?: string
  ): Promise<string> {
    return managers.executeOrProxy(
      "create-favorite-folder",
      { name, icon },
      () => {
        const now = new Date().toISOString();
        const folder: FavoriteFolder = {
          id: createFavoriteFolderId(),
          name: name.trim(),
          icon: icon || "📁",
          createdAt: now,
          updatedAt: now,
        };

        state.favoriteFolders.value = [...state.favoriteFolders.value, folder];
        persistSessions();
        return folder.id;
      }
    );
  }

  async function renameFavoriteFolder(
    folderId: string,
    name: string
  ): Promise<void> {
    return managers.executeOrProxy(
      "rename-favorite-folder",
      { folderId, name },
      () => {
        const folder = state.favoriteFolders.value.find(
          (item) => item.id === folderId
        );
        if (!folder) return;

        folder.name = name.trim();
        folder.updatedAt = new Date().toISOString();
        persistSessions();
      }
    );
  }

  async function deleteFavoriteFolder(folderId: string): Promise<void> {
    return managers.executeOrProxy(
      "delete-favorite-folder",
      { folderId },
      () => {
        state.favoriteFolders.value = state.favoriteFolders.value.filter(
          (folder) => folder.id !== folderId
        );
        for (const session of state.sessionIndexMap.value.values()) {
          if (session.favoriteFolderId === folderId) {
            session.favoriteFolderId = null;
          }
        }
        persistSessions();
      }
    );
  }

  async function moveSessionToFolder(
    sessionId: string,
    folderId: string | null
  ): Promise<void> {
    return managers.executeOrProxy(
      "move-session-to-folder",
      { sessionId, folderId },
      () => {
        if (
          folderId !== null &&
          !state.favoriteFolders.value.some((folder) => folder.id === folderId)
        ) {
          return;
        }

        const index = state.sessionIndexMap.value.get(sessionId);
        if (!index) return;

        index.isFavorite = true;
        index.favoriteFolderId = folderId;
        index.updatedAt = new Date().toISOString();
        persistSessions();
      }
    );
  }

  async function batchMoveSessionsToFolder(
    sessionIds: string[],
    folderId: string | null
  ): Promise<void> {
    return managers.executeOrProxy(
      "batch-move-sessions-to-folder",
      { sessionIds, folderId },
      () => {
        if (
          folderId !== null &&
          !state.favoriteFolders.value.some((folder) => folder.id === folderId)
        ) {
          return;
        }

        const now = new Date().toISOString();
        for (const sessionId of new Set(sessionIds)) {
          const index = state.sessionIndexMap.value.get(sessionId);
          if (!index) continue;
          index.isFavorite = true;
          index.favoriteFolderId = folderId;
          index.updatedAt = now;
        }

        persistSessions();
        logger.info("已批量移动会话到收藏夹", {
          count: sessionIds.length,
          folderId,
        });
      }
    );
  }

  async function reorderFavoriteFolders(folderIds: string[]): Promise<void> {
    return managers.executeOrProxy(
      "reorder-favorite-folders",
      { folderIds },
      () => {
        const newFolders: FavoriteFolder[] = [];
        for (const id of folderIds) {
          const folder = state.favoriteFolders.value.find((f) => f.id === id);
          if (folder) newFolders.push(folder);
        }
        const remaining = state.favoriteFolders.value.filter(
          (f) => !folderIds.includes(f.id)
        );
        state.favoriteFolders.value = [...newFolders, ...remaining];
        persistSessions();
      }
    );
  }

  async function generateSessionTopic(
    sessionId?: string,
    force?: boolean
  ): Promise<void> {
    const id = sessionId || state.currentSessionId.value;
    if (!id) {
      logger.warn("generateSessionTopic: 无有效 sessionId，退出");
      return;
    }

    const index = state.sessionIndexMap.value.get(id);
    if (!index) {
      logger.warn("generateSessionTopic: index 不存在，退出", {
        sessionId: id,
        detailMapSize: state.sessionDetailMap.value.size,
      });
      return;
    }

    const detail = await ensureSessionDetail(id);
    if (!detail) {
      logger.warn("generateSessionTopic: detail 不存在，退出", {
        sessionId: id,
        detailMapSize: state.sessionDetailMap.value.size,
      });
      return;
    }

    const { useTopicNamer } =
      await import("../../composables/chat/useTopicNamer");
    const { shouldAutoName, generateTopicName } = useTopicNamer();
    const shouldName =
      force || shouldAutoName(detail, state.sessionIndexMap.value);
    logger.info("generateSessionTopic: 命名检查", {
      sessionId: id,
      shouldName,
      force: !!force,
      sessionName: index.name,
    });

    if (shouldName) {
      try {
        await generateTopicName(
          detail,
          state.sessionIndexMap.value,
          state.sessionDetailMap.value,
          (index, detail, currentId) => {
            const sessionManager = getSessionManager();
            sessionManager.persistSession(index, detail, currentId);
          }
        );
      } catch (err) {
        logger.warn("自动生成标题失败", err);
      }
    }
  }

  function exportSessionAsMarkdown(sessionId?: string): string {
    const id = sessionId || state.currentSessionId.value;
    if (!id) return "";

    const detail = state.sessionDetailMap.value.get(id);
    const activePath = managers.getActivePath(id);
    const sessionManager = getSessionManager();
    return sessionManager.exportSessionAsMarkdown(detail || null, activePath);
  }

  async function clearAllSessions(): Promise<void> {
    return managers.executeOrProxy("clear-all-sessions", {}, async () => {
      const storage = await getStorage();
      const inputManager = await getInputManager();
      const sessionIds = [
        ...new Set([
          ...Array.from(state.sessionIndexMap.value.keys()).filter(
            (sessionId) => !isSessionVolatile(sessionId)
          ),
          ...(await storage.listSessionIds()),
        ]),
      ];

      // Tombstone and move every session before publishing an empty index. This
      // closes the write path first, so late streaming saves cannot resurrect a
      // file after the clear operation.
      await storage.deleteSessionFiles(sessionIds);

      for (const sessionId of sessionIds) {
        cleanupSessionMemory(sessionId);
      }
      state.sessionIndexMap.value.clear();
      state.sessionDetailMap.value.clear();
      newSessionDraft.value = null;
      state.currentSessionId.value = null;
      await saveNewSessionDraft(null);
      inputManager.clearAllDrafts();
      await storage.saveSessions([], null, state.favoriteFolders.value);
      // saveSessions persists session/index contents only; keep the selection
      // slot in sync when all sessions have been removed.
      const sessionManager = getSessionManager();
      await sessionManager.updateCurrentSessionId(null);
      await clearRetrievalCache();
      sessionManager.clearAllSessions();
      logger.info("清空所有会话", { count: sessionIds.length });
    });
  }

  return {
    beginNewSession,
    materializeNewSession,
    updateNewSessionAgent,
    createSession,
    deleteSession,
    batchDeleteSessions,
    importSessions,
    clearEmptySessions,
    refreshSessionsIndex,
    cancelIndexRecovery,
    updateSession,
    loadSessions,
    switchSession,
    reloadSession,
    persistSessions,
    toggleFavorite,
    createFavoriteFolder,
    renameFavoriteFolder,
    deleteFavoriteFolder,
    moveSessionToFolder,
    batchMoveSessionsToFolder,
    reorderFavoriteFolders,
    generateSessionTopic,
    exportSessionAsMarkdown,
    clearAllSessions,
    ensureSessionDetail,
  };
}
