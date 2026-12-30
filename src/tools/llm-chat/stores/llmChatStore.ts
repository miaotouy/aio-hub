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

import { getMessageText, textMessageParts } from "../../../shared/chat/content";
import { createSessionImportProjection } from "./session/importProjection";
import { listen } from "@/platform/native/events";
import { SESSION_IMPORTS_CHANGED_EVENT } from "@/shared/runtime/session-transfers";
/**
 * LLM Chat 状态管理（树形历史结构）
 * 重构后的版本：专注于状态管理，复杂逻辑委托给 composables 和 services
 */

import { DEFAULT_MAX_OUTPUT_TOKENS } from "@aiohub/llm-core";
import { defineStore } from "pinia";
import { computed, ref, watch, onScopeDispose } from "vue";
import { createBackendGenerationManager } from "./session/backendGenerationManager";
import { createDetachedSessionReader } from "./session/detachedSessionReader";
import { createObservedSessionReader } from "./session/observedSessionReader";
import { useChatStorageSeparated } from "../composables/storage/useChatStorageSeparated";
import { backendSessionsClient } from "@/services/backend-sessions-client";
import {
  isSessionVolatile,
  markSessionPersistent,
  markSessionVolatile,
  useSessionManager,
} from "../composables/session/useSessionManager";
import { BranchNavigator } from "../utils/BranchNavigator";
import { useAgentStore } from "@/tools/agent-manager/stores/agentStore";
import { useLlmChatUiState } from "../composables/ui/useLlmChatUiState";
import { executeSessionTreeCommand } from "../composables/session/sessionTreeCommands";
import { useGraphActions } from "../composables/visualization/useGraphActions";
import { useChatInputManager } from "../composables/input/useChatInputManager";
import { resolveSessionMentions as resolveWorkspaceSessionMentions } from "../composables/input/resolveSessionMentions";
import { chatWorkspaceWindowLabel } from "../composables/ui/chatWorkspaceWindowLabel";
import type { SessionMentions } from "@/shared/chat/session-mentions";
import { useChatContextStats } from "../composables/features/useChatContextStats";
import { useWindowSyncBus } from "@/composables/useWindowSyncBus";
import { useLlmProfiles } from "@/composables/useLlmProfiles";
import { getActivePathWithPresets } from "../utils/chatPathUtils";
import { getEffectiveMessageCount } from "../../../shared/chat/session-message-count";
import type { ModelMatchContext } from "../utils/modelMatchUtils";
import {
  recalculateNodeTokens as recalculateNodeTokensService,
  fillMissingTokenMetadata as fillMissingTokenMetadataService,
} from "../services/tokenMetadata";
import type {
  ChatSessionIndex,
  ChatSessionDetail,
  ChatSessionDraft,
} from "../../../shared/chat/session";
import type { ChatMessageNode } from "../../../shared/chat/types/message";
import type { LlmParameters, ModelIdentifier } from "../../../shared/chat/llm";
import type { FavoriteFolder } from "../composables/storage/useChatStorageSeparated";
import type { RecoveryState } from "../../../shared/chat/types/persistence";
import type { PendingInputData } from "../../../shared/chat/context";
import type { LlmMessageContent } from "@/llm-apis/common";
import { createModuleLogger } from "@utils/logger";
import { createSessionAccessManager } from "./session/sessionAccessManager";
import { createBackendCompressionManager } from "./session/backendCompressionManager";
import { createSessionRuntimeManager } from "./session/sessionRuntimeManager";
import { createSessionHistoryManager } from "./session/sessionHistoryManager";
import { createSessionGenerationManager, type SendMessageOptions } from "./session/sessionGenerationManager";
import { createSessionLifecycleManager } from "./session/sessionLifecycleManager";
import { useToolCallingStore } from "./toolCallingStore";
import { setupApprovalArbiter } from "../composables/chat/setupApprovalArbiter";

const logger = createModuleLogger("llm-chat/store");

export const useLlmChatStore = defineStore("llmChat", () => {
  // ==================== 状态 ====================
  const sessionIndexMap = ref<Map<string, ChatSessionIndex>>(new Map());
  const sessionDetailMap = ref<Map<string, ChatSessionDetail>>(new Map());
  const newSessionDraft = ref<ChatSessionDraft | null>(null);
  const favoriteFolders = ref<FavoriteFolder[]>([]);
  const currentSessionId = ref<string | null>(null);
  const sessionRecovery = ref<RecoveryState>({
    status: "ready",
    failedSessionCount: 0,
    scannedSessionCount: 0,
  });
  const parameters = ref<LlmParameters>({
    maxTokens: DEFAULT_MAX_OUTPUT_TOKENS,
  });
  // 只记录同一会话连续发送产生的队列，避免跨会话生成被误判成全局队列锁
  const queuedSessionIds = ref(new Set<string>());
  const queuedSessionAgentIds = ref(new Map<string, string>());

  // 上下文分析器状态
  const contextAnalyzerVisible = ref(false);
  const contextAnalyzerNodeId = ref<string | null>(null);
  const contextAnalyzerPendingInput = ref<PendingInputData | undefined>(
    undefined
  );
  // The input snapshot belongs to one opening of the analyzer, not the next
  // message selected from the conversation or the branch tree.
  watch(
    contextAnalyzerVisible,
    (visible) => {
      if (!visible) contextAnalyzerPendingInput.value = undefined;
    },
    { flush: "sync" }
  );
  const abortControllers = ref(new Map<string, AbortController>());
  const generatingNodes = ref(new Set<string>());
  const isSending = computed(() => generatingNodes.value.size > 0);

  const sessionAccess = createSessionAccessManager({
    sessionIndexMap,
    sessionDetailMap,
    currentSessionId,
  });
  const bus = useWindowSyncBus();
  const isDetachedComponent = bus.windowType === "detached-component";
  const waitingGenerationSessions = ref(new Map<string, string>());
  const currentSessionWaitingApproval = computed(() =>
    [...waitingGenerationSessions.value.values()].some(
      (id) => id === currentSessionId.value
    )
  );
  const backendGenerations = createBackendGenerationManager({
    waitingGenerationSessions,
    sessionIndexMap,
    sessionDetailMap,
    generatingNodes,
  });
  const detached = isDetachedComponent
    ? createDetachedSessionReader(
        { sessionIndexMap, sessionDetailMap, currentSessionId, newSessionDraft },
        backendSessionsClient,
        backendGenerations.openDetachedView,
        () => void bus.requestInitialState(),
        (error) => logger.warn("分离窗口会话同步失败，将自动重试", error)
      )
    : undefined;
  const backendCompressions = createBackendCompressionManager(
    { sessionIndexMap, sessionDetailMap },
    {
      refreshDetached: detached?.refresh,
      refreshStats: () => {
        void refreshContextStats();
      },
    }
  );
  onScopeDispose(() => {
    detached?.clear();
    backendGenerations.stop();
    backendCompressions.stop();
  });
  watch(
    () => [...sessionDetailMap.value],
    (entries, previous) => {
      const old = new Map(previous);
      for (const id of old.keys())
        if (!sessionDetailMap.value.has(id)) backendCompressions.forget(id);
      for (const [id, detail] of entries)
        if (old.get(id) !== detail && detail.repositoryRevision !== undefined)
          void backendCompressions
            .attach(id)
            .catch((error) => logger.warn("恢复压缩观察失败", error));
    }
  );
  backendCompressions.start();
  const observedStorage = useChatStorageSeparated();
  const refreshObservedSession = createObservedSessionReader(
    { sessionIndexMap, sessionDetailMap },
    {
      attach: (id) => backendGenerations.attach(id),
      load: (id) => observedStorage.loadSession(id),
      get: (id) => backendSessionsClient.get(id),
      apply: (index, detail, incoming) =>
        observedStorage.applyRuntimeSession(index, detail, incoming),
    }
  );
  const refreshImportedSessions = createSessionImportProjection(
    { sessionIndexMap, sessionDetailMap },
    {
      list: () => backendSessionsClient.list(),
      refresh: (id, revision) => detached?.refresh(id, revision)
        ?? refreshObservedSession(id),
    }
  );
  const stopCatalogEvents: (() => void)[] = [];
  let catalogEventsDisposed = false;
  for (const event of [
    SESSION_IMPORTS_CHANGED_EVENT,
    "sub-agent-navigation://changed",
  ])
    void listen(event, () => {
      void refreshImportedSessions().catch((error) =>
        logger.warn("会话目录刷新失败，请重新加载列表", error)
      );
    })
      .then((stop) => {
        if (catalogEventsDisposed) stop();
        else stopCatalogEvents.push(stop);
      })
      .catch((error) => logger.warn("会话目录同步连接失败", error));
  onScopeDispose(() => {
    catalogEventsDisposed = true;
    stopCatalogEvents.forEach((stop) => stop());
  });
  const sessionRuntime = createSessionRuntimeManager({
    backend: {
      ownsNode: (id) => backendGenerations.ownsNode(id),
      cancelNode: (id) => backendGenerations.cancelNode(id),
      cancelSession: (id) => backendGenerations.cancelSession(id),
    },
    sessionDetailMap,
    currentSessionId,
    abortControllers,
    generatingNodes,
    queuedSessionIds,
    queuedSessionAgentIds,
    findSessionIdByNodeId: sessionAccess.findSessionIdByNodeId,
  });
  // MessageList and history controls call the store directly, bypassing component emits.
  const submitTree: typeof executeSessionTreeCommand = detached
    ? async (index, detail, mutation) => {
        const revision = await bus.requestAction<unknown, number>(
          "llm-chat:mutate-tree",
          { sessionId: index.id, revision: detail.repositoryRevision, mutation }
        );
        await detached.refresh(index.id, revision);
      }
    : executeSessionTreeCommand;
  const sessionHistory = createSessionHistoryManager(
    { sessionIndexMap, sessionDetailMap, currentSessionId },
    submitTree
  );
  const inputManager = useChatInputManager();
  const toolCallingStore = useToolCallingStore();
  // 装配 JEV 审批仲裁器（幂等；渠道设置异步加载）
  setupApprovalArbiter();

  watch(
    newSessionDraft,
    (draft, previousDraft) => {
      if (draft) {
        markSessionVolatile(draft.index.id);
        sessionIndexMap.value.set(draft.index.id, draft.index);
        sessionDetailMap.value.set(draft.detail.id, draft.detail);
        return;
      }

      if (previousDraft) {
        markSessionPersistent(previousDraft.index.id);
      }
    },
    { deep: false }
  );

  watch(
    currentSessionId,
    (sessionId) => {
      inputManager.setActiveSessionId(sessionId);
    },
    { immediate: true }
  );

  const sessions = computed(() => {
    const visible = Array.from(sessionIndexMap.value.values()).filter(
      (session) => !isSessionVolatile(session.id)
    );
    // Busy branches hold submitted messages outside the tree until handoff.
    if (!backendGenerations.queued.size) return visible;
    const pending = new Map<string, string>();
    for (const run of backendGenerations.queued.values()) {
      for (const { user } of run.pendingBranch?.entries ?? []) {
        const previous = pending.get(run.sessionId);
        if (
          user.timestamp &&
          (!previous || Date.parse(user.timestamp) > Date.parse(previous))
        )
          pending.set(run.sessionId, user.timestamp);
      }
    }
    return visible.map((session) => {
      const sent = pending.get(session.id);
      return sent &&
        (!session.lastUserMessageAt ||
          Date.parse(sent) > Date.parse(session.lastUserMessageAt))
        ? { ...session, lastUserMessageAt: sent }
        : session;
    });
  });

  const favoriteSessions = computed(() =>
    sessions.value.filter((session) => session.isFavorite)
  );

  const getSessionsByFolderId = computed(() => {
    return (folderId: string | null) =>
      sessions.value.filter(
        (session) =>
          session.isFavorite && (session.favoriteFolderId ?? null) === folderId
      );
  });

  const currentSession = computed((): ChatSessionIndex | null => {
    if (!currentSessionId.value) return null;
    return sessionIndexMap.value.get(currentSessionId.value) || null;
  });

  const currentSessionDetail = computed((): ChatSessionDetail | null => {
    if (!currentSessionId.value) return null;
    return sessionDetailMap.value.get(currentSessionId.value) || null;
  });

  /**
   * 当前完整会话（索引 + 详情）
   * 用于需要完整上下文的组件或逻辑
   */
  const currentFullSession = computed(
    (): { index: ChatSessionIndex; detail: ChatSessionDetail } | null => {
      const index = currentSession.value;
      const detail = currentSessionDetail.value;
      if (!index || !detail) return null;
      return { index, detail };
    }
  );

  /**
   * 当前会话是否正在生成
   * 后台任务覆盖 Loop 交接与节点同步期间，兼容本地生成节点。
   */
  const isCurrentSessionGenerating = computed(() => {
    return currentSessionId.value
      ? backendGenerations.isSessionActive(currentSessionId.value) ||
          isSessionGenerating(currentSessionId.value)
      : false;
  });

  const currentActivePath = computed((): ChatMessageNode[] => {
    return sessionAccess.getActivePath(currentSessionId.value);
  });
  const currentBranchGenerationNodeId = computed(() => {
    const detail = currentSessionDetail.value;
    return (
      detail &&
      sessionRuntime.getPathGenerationNodeId(detail.id, detail.activeLeafId)
    );
  });

  const currentGenerationPreparations = computed(() => {
    const detail = currentSessionDetail.value;
    if (!detail) return [];
    return [...backendGenerations.snapshots.values()].flatMap((run) => {
      if (
        run.sessionId !== detail.id ||
        run.pendingBranch ||
        run.awaitingStart ||
        !["queued", "running"].includes(run.status)
      )
        return [];
      const anchor =
        run.inputNodeIds?.[run.inputNodeIds.length - 1] ??
        run.preparationSourceId ??
        run.branchAnchorId;
      const message = backendGenerations.preparation.get(run.id);
      if (!message && (run.nodeIds.length || !run.deferredAssistant)) return [];
      if (!anchor || !currentActivePath.value.some((node) => node.id === anchor))
        return [];
      return [
        {
          id: run.id,
          nodeId: anchor,
          message:
            message ?? (run.status === "queued" ? "等待发送…" : "正在准备消息…"),
        },
      ];
    });
  });

  const requestUsage = computed(() => {
    const detail = currentSessionDetail.value;
    if (!detail) return;
    if (isCurrentSessionGenerating.value) {
      for (const [id, { nodeId, usage }] of backendGenerations.contextUsage) {
        if (
          backendGenerations.snapshots.get(id)?.sessionId === detail.id &&
          currentActivePath.value.some((n) => n.id === nodeId)
        )
          return { ...usage, live: true };
      }
      return;
    }
    const leaf = detail.activeLeafId
      ? detail.nodes[detail.activeLeafId]
      : undefined;
    const meta = leaf?.metadata;
    if (
      leaf?.role !== "assistant" ||
      leaf.status !== "complete" ||
      leaf.isEnabled === false ||
      !meta?.contextUsage
    )
      return;
    const agentId = useLlmChatUiState().currentAgentId.value;
    const model =
      inputManager.temporaryModel.value ??
      (agentId ? useAgentStore().getAgentById(agentId) : undefined);
    if (
      (meta.agentId && meta.agentId !== agentId) ||
      meta.profileId !== model?.profileId ||
      meta.modelId !== model?.modelId
    )
      return;
    return { ...meta.contextUsage, live: false };
  });

  const currentActivePathWithPresets = computed((): ChatMessageNode[] => {
    const agentStore = useAgentStore();
    const { currentAgentId } = useLlmChatUiState();
    const agent = currentAgentId.value
      ? agentStore.getAgentById(currentAgentId.value)
      : null;
    const fullSession = currentFullSession.value;
    if (!fullSession) return [];

    // 构建 modelMatch 上下文，用于 displayPresetCount 的类型感知过滤
    let modelMatchContext: ModelMatchContext | undefined;
    if (agent) {
      const { getProfileById } = useLlmProfiles();
      const profile = getProfileById(agent.profileId);
      const model = profile?.models.find((m) => m.id === agent.modelId);
      modelMatchContext = {
        modelId: agent.modelId,
        modelName: model?.name || agent.modelId,
        profileName: profile?.name,
      };
    }

    return getActivePathWithPresets(
      currentActivePath.value,
      fullSession.index,
      fullSession.detail,
      agent || null,
      modelMatchContext
    );
  });

  const llmContext = computed(
    (): Array<{
      role: "user" | "assistant";
      content: string | LlmMessageContent[];
    }> => {
      return currentActivePath.value
        .filter((node) => node.isEnabled !== false)
        .filter((node) => node.role !== "system")
        .filter((node) => node.role === "user" || node.role === "assistant")
        .map((node) => ({
          role: node.role as "user" | "assistant",
          content: getMessageText(node),
        }));
    }
  );
  const getSiblings = (nodeId: string): ChatMessageNode[] => {
    const detail = currentSessionDetail.value;
    if (!detail) return [];

    if (nodeId.startsWith("preset-")) {
      logger.warn("尝试获取预设消息的兄弟节点", { nodeId });
      return [];
    }

    return BranchNavigator.getSiblings(detail, nodeId);
  };

  const isNodeInActivePath = (nodeId: string): boolean => {
    const detail = currentSessionDetail.value;
    if (!detail) return false;

    return BranchNavigator.isNodeInActivePath(detail, nodeId);
  };

  const getSiblingsInSession = (
    nodeId: string,
    sessionId: string
  ): ChatMessageNode[] => {
    const detail = sessionAccess.getSessionDetail(sessionId);
    if (!detail) return [];

    if (nodeId.startsWith("preset-")) {
      logger.warn("尝试获取预设消息的兄弟节点", { nodeId });
      return [];
    }

    return BranchNavigator.getSiblings(detail, nodeId);
  };

  const isNodeInActivePathInSession = (
    nodeId: string,
    sessionId: string
  ): boolean => {
    const detail = sessionAccess.getSessionDetail(sessionId);
    if (!detail) return false;

    return BranchNavigator.isNodeInActivePath(detail, nodeId);
  };

  const isNodeGenerating = (nodeId: string): boolean => {
    return sessionRuntime.isNodeGenerating(nodeId);
  };

  const getSessionGeneratingNodeIds = (sessionId: string): string[] => {
    return sessionRuntime.getSessionGeneratingNodeIds(sessionId);
  };

  const isSessionGenerating = (sessionId: string): boolean => {
    return sessionRuntime.isSessionGenerating(sessionId);
  };

  const currentMessageCount = computed((): number => {
    const index = currentSession.value;
    const detail = currentSessionDetail.value;
    if (!index) return 0;
    // 如果详情已加载，使用实时节点数；否则使用索引中缓存的数量
    if (detail && detail.nodes) {
      return getEffectiveMessageCount(detail.nodes, detail.rootNodeId);
    }
    // 增加对 -1 的容错：如果 messageCount 是负数，说明索引已损坏，回退到 0
    const cachedCount =
      index.messageCount !== undefined && index.messageCount >= 0
        ? index.messageCount
        : 0;
    return cachedCount;
  });

  // ==================== 历史记录管理 ====================
  function isSubAgentSession(id = currentSessionId.value) {
    return !!(id && sessionIndexMap.value.get(id)?.subAgent);
  }
  const historyManager = {
    undo: () => undo(),
    redo: () => redo(),
    clearHistory: () => sessionHistory.clearHistory(),
    jumpToState: (index: number) => jumpToHistory(index),
    canUndo: sessionHistory.canUndo,
    canRedo: sessionHistory.canRedo,
    historyStack: computed(
      () => sessionHistory.getHistoryManager()?.historyStack.value ?? []
    ),
  };

  // ==================== 代理辅助函数 ====================

  /**
   * 执行本地逻辑或代理到主窗口
   * 确保 detached-component 窗口的操作始终转发给 Data Owner
   */
  async function executeOrProxy<T>(
    action: string,
    params: any,
    localFn: () => T | Promise<T>
  ): Promise<T> {
    if (isDetachedComponent) {
      logger.info(`代理操作到主窗口: ${action}`, { params });
      return bus.requestAction<any, T>(`llm-chat:${action}`, params);
    }
    return localFn();
  }

  const sessionGeneration = createSessionGenerationManager(
    { sessionIndexMap, sessionDetailMap, currentSessionId },
    { access: sessionAccess, observer: backendGenerations, executeOrProxy }
  );
  const sessionLifecycle = createSessionLifecycleManager(
    {
      sessionIndexMap,
      sessionDetailMap,
      newSessionDraft,
      currentSessionId,
      favoriteFolders,
      sessionRecovery,
    },
    {
      runtime: sessionRuntime,
      history: sessionHistory,
      executeOrProxy,
      fillMissingTokenMetadata,
      getActivePath: sessionAccess.getActivePath,
      restoreBackendGenerations: (id) => backendGenerations.attach(id),
      hasSessionWork: (id) =>
        sessionGeneration.hasSessionWork(id) ||
        backendCompressions.isRunning(id),
      cancelSessionApprovals: (sessionId, reason) => {
        toolCallingStore.cancelBySession(sessionId, reason);
      },
    }
  );
  const {
    beginNewSession,
    materializeNewSession,
    updateNewSessionAgent,
    createSession,
    switchSession,
    reloadSession,
    deleteSession,
    batchDeleteSessions,
    clearEmptySessions,
    refreshSessionsIndex,
    cancelIndexRecovery,
    updateSession,
    loadSessions,
    persistSessions,
    toggleFavorite,
    createFavoriteFolder,
    renameFavoriteFolder,
    deleteFavoriteFolder,
    moveSessionToFolder,
    batchMoveSessionsToFolder,
    reorderFavoriteFolders,
    generateSessionTopic,
    clearAllSessions,
    ensureSessionDetail,
  } = sessionLifecycle;

  // Detached components attach their explicitly observed sessions on demand.
  if (!isDetachedComponent) {
    backendGenerations.start();
    void sessionGeneration
      .recoverSubmissions()
      .catch((error) =>
        logger.warn("待确认的发送将在下一次操作时继续恢复", error)
      );
  }

  let autoMaterializingDraftId: string | null = null;
  watch(
    () => {
      const draft = newSessionDraft.value;
      if (isDetachedComponent || !draft) return null;

      return {
        id: draft.index.id,
        messageCount: getEffectiveMessageCount(
          draft.detail.nodes,
          draft.detail.rootNodeId
        ),
      };
    },
    async (draft) => {
      // 正常发送会在首条消息前提升草稿。此处兜底处理旧发送路径已经
      // 写入消息、却仍停留在虚拟会话的情况，避免历史会话列表卡住。
      if (!draft || draft.messageCount === 0 || autoMaterializingDraftId) {
        return;
      }

      autoMaterializingDraftId = draft.id;
      try {
        await materializeNewSession();
        logger.info("检测到带消息的虚拟会话，已自动提升为历史会话", {
          sessionId: draft.id,
          messageCount: draft.messageCount,
        });
      } catch (error) {
        logger.warn("自动提升带消息的虚拟会话失败", {
          sessionId: draft.id,
          error: error instanceof Error ? error.message : String(error),
        });
      } finally {
        autoMaterializingDraftId = null;
      }
    },
    { flush: "post" }
  );

  // ==================== 按会话 id 的只读访问 ====================
  // 显式绑定到任意会话（如后台子会话），不改变 currentSessionId。

  function getSessionIndexById(sessionId: string): ChatSessionIndex | null {
    return sessionAccess.getSessionIndex(sessionId);
  }

  function getSessionDetailById(sessionId: string): ChatSessionDetail | null {
    return sessionAccess.getSessionDetail(sessionId);
  }

  function getActivePathBySessionId(sessionId: string): ChatMessageNode[] {
    return sessionAccess.getActivePath(sessionId);
  }

  async function ensureSessionDetailLoaded(
    sessionId: string
  ): Promise<ChatSessionDetail | null> {
    if (detached) {
      return detached.refresh(sessionId, sessionIndexMap.value.get(sessionId)?.repositoryRevision ?? 0)
        ?? sessionAccess.getSessionDetail(sessionId)
        ?? (await backendSessionsClient.get(sessionId))?.detail
        ?? null;
    }
    const existing = sessionAccess.getSessionDetail(sessionId);
    if (existing) return existing;

    try {
      return await ensureSessionDetail(sessionId);
    } catch (error) {
      logger.warn("按需加载会话详情失败", {
        sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  function undo(sessionId?: string) {
    if (isSubAgentSession(sessionId)) return Promise.resolve();
    return sessionHistory.undo(sessionId).catch(() => {});
  }

  function redo(sessionId?: string) {
    if (isSubAgentSession(sessionId)) return Promise.resolve();
    return sessionHistory.redo(sessionId).catch(() => {});
  }

  function jumpToHistory(index: number, sessionId?: string) {
    if (isSubAgentSession(sessionId)) return Promise.resolve();
    return sessionHistory.jumpToHistory(index, sessionId).catch(() => {});
  }

  function getHistoryManager(sessionId?: string | null) {
    return sessionHistory.getHistoryManager(sessionId);
  }

  // ==================== 图操作 (委托给 useGraphActions) ====================
  const graphActions = useGraphActions(
    currentSessionDetail,
    sessionIndexMap,
    sessionDetailMap,
    submitTree
  );
  function requestBranch(nodeId: string, sessionId?: string | null, direction?: "prev" | "next") {
    return bus.requestAction<unknown, void>(
      direction ? "llm-chat:switch-sibling" : "llm-chat:switch-branch",
      { nodeId, direction, sessionId: sessionId ?? currentSessionId.value }
    );
  }

  // ==================== Token 操作 (委托给 Service) ====================

  /**
   * 重新计算单个节点的 token
   */
  async function recalculateNodeTokens(
    index: ChatSessionIndex,
    detail: ChatSessionDetail,
    nodeId: string
  ): Promise<void> {
    await recalculateNodeTokensService(index, detail, nodeId);
  }

  /**
   * 补充会话中缺失的 token 元数据
   */
  async function fillMissingTokenMetadata(): Promise<void> {
    const allSessions = Array.from(sessionIndexMap.value.values())
      .map((idx) => {
        const detail = sessionDetailMap.value.get(idx.id);
        return { index: idx, detail: detail! };
      })
      .filter(
        (s) => !!s.detail && !sessionRuntime.isSessionGenerating(s.index.id)
      );

    await fillMissingTokenMetadataService(allSessions);
  }

  // ==================== 发送/生成操作 ====================
  function requireMainSessionInput(sessionId = currentSessionId.value) {
    if (isSubAgentSession(sessionId))
      throw new Error("完整子会话为只读，请在右栏子会话标签中继续对话");
  }

  function resolveSessionMentions(mentions: SessionMentions) {
    if (isDetachedComponent)
      return bus.requestAction<{ mentions: SessionMentions }, SessionMentions>(
        "llm-chat:resolve-session-mentions",
        { mentions },
        { target: chatWorkspaceWindowLabel(bus.windowType, bus.windowLabel) }
      );
    return resolveWorkspaceSessionMentions(mentions);
  }

  /**
   * 发送消息（历史断点）
   */
  async function sendMessage(
    content: string,
    options?: SendMessageOptions
  ): Promise<void> {
    requireMainSessionInput(options?.sessionId);
    let targetOptions = options;
    const draftSessionId = newSessionDraft.value?.index.id;
    // ChatArea 会把当前会话 ID 一并传入发送参数。虚拟新会话此时仍然
    // 使用草稿 ID，不能因为参数里已有 sessionId 就跳过提升，否则消息
    // 会一直留在 volatile 会话中，生成结束后的持久化也会被忽略。
    if (
      newSessionDraft.value &&
      (!options?.sessionId || options.sessionId === draftSessionId)
    ) {
      const sessionId = await materializeNewSession();
      if (sessionId) {
        targetOptions = { ...options, sessionId };
      }
    }
    return sessionGeneration.sendMessage(content, targetOptions);
  }

  /**
   * 续写消息
   */
  async function continueGeneration(
    nodeId: string,
    options?: {
      modelId?: string;
      profileId?: string;
      agentId?: string;
      sessionId?: string;
    }
  ): Promise<void> {
    await sessionGeneration.continueGeneration(nodeId, options);
  }

  /**
   * 输入框补全
   */
  async function completeInput(
    content: string,
    options?: { modelId?: string; profileId?: string; sessionId?: string }
  ): Promise<void> {
    requireMainSessionInput(options?.sessionId);
    return sessionGeneration.completeInput(content, options);
  }

  /**
   * 从指定节点重新生成（历史断点）
   */
  async function regenerateFromNode(
    nodeId: string,
    options?: {
      modelId?: string;
      profileId?: string;
      agentId?: string;
      sessionId?: string;
    }
  ): Promise<void> {
    await sessionGeneration.regenerateFromNode(nodeId, options);
  }

  /**
   * 重新生成最后一条助手消息（向后兼容）
   */
  async function regenerateLastMessage(): Promise<void> {
    return sessionGeneration.regenerateLastMessage();
  }

  /**
   * 中止当前发送
   */
  function abortSending(sessionId?: string): void {
    const targetSessionId = sessionId || currentSessionId.value;
    if (targetSessionId) {
      toolCallingStore.cancelBySession(targetSessionId, "生成已中止");
    }
    sessionRuntime.abortSessionGeneration(sessionId);
  }

  /**
   * 中止指定节点的生成
   */
  function abortNodeGeneration(nodeId: string) {
    return executeOrProxy("abort-node", { nodeId }, () =>
      sessionRuntime.abortNodeGeneration(nodeId)
    );
  }

  /**
   * 增量更新指定消息节点的 metadata（后台任务观察埋点用）。
   *
   * - 只做浅合并，保留既有 metadata 字段，不改变消息持久化格式；
   * - 用于 Phase 1 后台任务把 taskId / childSessionId / parentSessionId 等
   *   关系字段增量写入子会话消息，旧会话缺少这些字段仍可正常读取；
   * - 找不到节点时返回 false，不抛错。
   */
  function updateMessageMetadata(
    sessionId: string,
    nodeId: string,
    patch: Record<string, unknown>
  ): boolean {
    const detail = sessionDetailMap.value.get(sessionId);
    const node = detail?.nodes?.[nodeId];
    if (!detail || !node) {
      logger.warn("更新消息 metadata 失败：目标节点不存在", {
        sessionId,
        nodeId,
      });
      return false;
    }

    node.metadata = {
      ...(node.metadata ?? {}),
      ...patch,
    } as ChatMessageNode["metadata"];
    node.updatedAt = new Date().toISOString();

    const index = sessionIndexMap.value.get(sessionId);
    if (index) {
      const sessionManager = useSessionManager();
      sessionManager.persistSession(index, detail, currentSessionId.value);
    }
    return true;
  }

  /**
   * 创建一个不切换当前选中会话的独立子会话（后端子智能体任务用）。
   *
   * 复用 useSessionManager 的建会话逻辑，只写入内存 maps 与持久化，
   * 不修改 currentSessionId，避免后台任务干扰发起方会话正在进行的生成。
   * 创建失败时返回 null，不抛错。
   */
  async function createDetachedSession(
    agentId: string,
    name?: string
  ): Promise<string | null> {
    try {
      const sessionManager = useSessionManager();
      const { index, detail, sessionId } = await sessionManager.createSession(
        agentId,
        name
      );
      sessionIndexMap.value.set(sessionId, index);
      sessionDetailMap.value.set(sessionId, detail);
      sessionManager.updateMessageCount(
        sessionId,
        detail.nodes,
        sessionIndexMap.value
      );
      sessionManager.persistSession(index, detail, currentSessionId.value);
      await sessionHistory.clearHistory(sessionId);
      logger.info("已创建独立子会话（不切换当前会话）", {
        sessionId,
        agentId,
      });
      return sessionId;
    } catch (error) {
      logger.warn("创建独立子会话失败", {
        agentId,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  /**
   * 向指定会话追加一条消息节点（后台任务合成结果 / 用户介入用）。
   *
   * - 挂到当前 activeLeafId 之后，并把它设为新的 activeLeafId；
   * - 只做内存树与持久化写入，不改变既有消息持久化格式；
   * - 目标会话详情未加载时返回 null，不抛错。
   */
  function appendMessageNode(
    sessionId: string,
    message: {
      role: ChatMessageNode["role"];
      content: string;
      metadata?: ChatMessageNode["metadata"];
    }
  ): string | null {
    const detail = sessionDetailMap.value.get(sessionId);
    if (!detail) {
      logger.warn("追加消息失败：目标会话详情未加载", { sessionId });
      return null;
    }

    const now = new Date().toISOString();
    const nodeId = `node-${Date.now()}-${Math.random()
      .toString(36)
      .slice(2, 11)}`;
    const parentId = detail.activeLeafId ?? detail.rootNodeId;
    const node: ChatMessageNode = {
      id: nodeId,
      parentId,
      childrenIds: [],
      content: textMessageParts(message.content),
      role: message.role,
      status: "complete",
      isEnabled: true,
      timestamp: now,
      updatedAt: now,
      metadata: message.metadata,
    };

    detail.nodes[nodeId] = node;
    const parent = detail.nodes[parentId];
    if (parent && !parent.childrenIds.includes(nodeId)) {
      parent.childrenIds.push(nodeId);
    }
    detail.activeLeafId = nodeId;
    detail.updatedAt = now;

    const index = sessionIndexMap.value.get(sessionId);
    if (index) {
      const sessionManager = useSessionManager();
      sessionManager.updateMessageCount(
        sessionId,
        detail.nodes,
        sessionIndexMap.value
      );
      sessionManager.persistSession(index, detail, currentSessionId.value);
    }
    return nodeId;
  }

  // ==================== 参数管理 ====================
  function updateParameters(newParameters: Partial<LlmParameters>): void {
    Object.assign(parameters.value, newParameters);
    logger.info("更新参数配置", { parameters: newParameters });
  }

  // 上下文统计管理 (委托给 Composable)
  const {
    contextStats,
    contextStatsError,
    isLoadingContextStats,
    refreshContextStats,
  } = useChatContextStats(
    currentSession,
    currentSessionDetail,
    currentSessionId,
    isCurrentSessionGenerating
  );

  // ==================== 返回 ====================
  return {
    // 状态
    sessions,
    sessionIndexMap,
    sessionDetailMap,
    newSessionDraft,
    favoriteFolders,
    currentSessionId,
    sessionRecovery,
    parameters,
    selectDetachedSession: detached?.select,
    checkDetachedSession: detached?.check,
    releaseDetachedSession: detached?.clear,
    isSending,
    abortControllers,
    generatingNodes,

    branchQueue: backendGenerations.queued,
    generationSnapshots: backendGenerations.snapshots,
    nativeToolPreviews: backendGenerations.nativeToolPreviews,
    generationPreparation: backendGenerations.preparation,
    currentGenerationPreparations,
    queueBranchOf: backendGenerations.branchOf,
    // Getters
    currentSession,
    currentSessionDetail,
    favoriteSessions,
    getSessionsByFolderId,
    setSessions: (sessions: ChatSessionIndex[]) => {
      // 性能优化：创建一个新的 Map 并一次性替换，避免逐个 set 触发响应式风暴
      const newMap = new Map<string, ChatSessionIndex>();
      for (const incoming of sessions) {
        const current = sessionIndexMap.value.get(incoming.id);
        if (current && sessionDetailMap.value.has(incoming.id)) {
          if ((incoming.repositoryRevision ?? 0) >= (current.repositoryRevision ?? 0))
            Object.assign(current, incoming);
          newMap.set(incoming.id, current);
        } else newMap.set(incoming.id, incoming);
      }
      // Selection and catalog travel independently during creation and deletion.
      const selected = currentSession.value;
      if (selected && !newMap.has(selected.id)) newMap.set(selected.id, selected);
      if (newSessionDraft.value) {
        newMap.set(newSessionDraft.value.index.id, newSessionDraft.value.index);
      }
      sessionIndexMap.value = newMap;

      logger.debug("已批量同步会话列表索引", { count: sessions.length });
    },
    isCurrentSessionGenerating,
    isSessionRunning: backendGenerations.isSessionActive,
    currentSessionWaitingApproval,
    currentActivePath,
    currentBranchGenerationNodeId,
    requestUsage,
    currentActivePathWithPresets,
    llmContext,
    getSiblings,
    getSiblingsInSession,
    isNodeInActivePath,
    isNodeInActivePathInSession,
    isNodeGenerating,
    getSessionGeneratingNodeIds,
    isSessionGenerating,
    getContextCompressionTask: backendCompressions.getTask,
    isSessionCompressing: backendCompressions.isRunning,
    cancelContextCompression: backendCompressions.cancel,
    manualCompressContext: backendCompressions.manualCompress,
    currentMessageCount,

    // 按会话 id 的只读访问（不改变 currentSessionId）
    getSessionIndexById,
    getSessionDetailById,
    getActivePathBySessionId,
    ensureSessionDetailLoaded,
    refreshObservedSession,
    refreshImportedSessions,

    // 历史记录
    undo,
    redo,
    jumpToHistory,
    getHistoryManager,
    canUndo: historyManager.canUndo,
    canRedo: historyManager.canRedo,

    // 会话操作
    beginNewSession,
    materializeNewSession,
    updateNewSessionAgent,
    createSession,
    switchSession,
    reloadSession,
    deleteSession,
    batchDeleteSessions,
    clearEmptySessions,
    refreshSessionsIndex,
    cancelIndexRecovery,
    updateSession,
    loadSessions,
    persistSessions,
    toggleFavorite,
    createFavoriteFolder,
    renameFavoriteFolder,
    deleteFavoriteFolder,
    moveSessionToFolder,
    batchMoveSessionsToFolder,
    reorderFavoriteFolders,
    generateSessionTopic,
    clearAllSessions,

    // Token 操作
    recalculateNodeTokens,
    fillMissingTokenMetadata,

    // 发送/生成操作
    sendMessage,
    resolveSessionMentions,
    regenerateFromNode,
    regenerateLastMessage,
    reparseNodeTools: (
      nodeId: string,
      options?: { temporaryModel?: ModelIdentifier | null }
    ) =>
      sessionGeneration.reparseNodeTools(
        nodeId,
        options?.temporaryModel ?? undefined
      ),
    reparseNodeToolsInSession: (
      nodeId: string,
      sessionId: string,
      options?: { temporaryModel?: ModelIdentifier | null }
    ) =>
      sessionGeneration.reparseNodeTools(nodeId, {
        ...options?.temporaryModel,
        sessionId,
      }),
    continueGeneration,
    completeInput,
    abortSending,
    abortNodeGeneration,

    // 图操作 (从 useGraphActions 展开)
    ...graphActions,
    switchBranch: detached ? requestBranch : graphActions.switchBranch,
    switchToSiblingBranch: detached
      ? (nodeId: string, direction: "prev" | "next", sessionId?: string | null) =>
          requestBranch(nodeId, sessionId, direction)
      : graphActions.switchToSiblingBranch,

    currentFullSession,

    // 兼容旧接口
    updateParameters,
    updateMessageTranslation: (graphActions as any).updateMessageTranslation,
    updateNodeData: (graphActions as any).updateNodeData,
    updateMessageMetadata,
    createDetachedSession,
    appendMessageNode,

    // 上下文统计
    contextStats,
    contextStatsError,
    isLoadingContextStats,
    refreshContextStats,

    // 上下文分析器
    contextAnalyzerVisible,
    contextAnalyzerNodeId,
    contextAnalyzerPendingInput,
  };
});
