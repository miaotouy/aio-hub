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

/**
 * LLM Chat 状态同步 Composable
 *
 * 封装了 LlmChat.vue 与分离窗口之间的所有状态同步和操作代理逻辑
 */
import {
  toRef,
  type Ref,
  watch,
  computed,
  onUnmounted,
  effectScope,
  type EffectScope,
} from "vue";
import { executeSessionTreeCommand } from "../session/sessionTreeCommands";
import { useLlmChatStore } from "../../stores/llmChatStore";
import { useAgentStore } from "@/tools/agent-manager/stores/agentStore";
import { useWorldbookStore } from "@/tools/st-worldbook-manager/stores/worldbookStore";
import { useDetachedManager } from "@/composables/useDetachedManager";
import { useLlmChatUiState } from "../ui/useLlmChatUiState";
import { useWindowSyncBus } from "@/composables/useWindowSyncBus";
import { useStateSyncEngine } from "@/composables/useStateSyncEngine";
import { useToolCallingStore } from "../../stores/toolCallingStore";
import { createModuleLogger } from "@/utils/logger";
import type { ChatSelection, LlmChatStateKey } from "../../types/sync";
import { CHAT_STATE_KEYS, createChatSyncConfig } from "../../types/sync";
import { useChatWorkspace } from "../ui/useChatWorkspace";
import { executeChatParameterAction } from "../ui/useChatParameterActions";

const logger = createModuleLogger("LlmChatSync");

export function useLlmChatSync() {
  const store = useLlmChatStore();
  const agentStore = useAgentStore();
  const worldbookStore = useWorldbookStore();
  const { currentAgentId } = useLlmChatUiState();
  const toolCallingStore = useToolCallingStore();
  const bus = useWindowSyncBus();
  const workspace = useChatWorkspace();

  // 状态同步引擎实例化（延迟初始化）
  let isInitialized = false;
  let syncScope: EffectScope | null = null;
  // 收集所有状态同步引擎实例，用于批量操作
  const stateEngines: ReturnType<typeof useStateSyncEngine>[] = [];

  // 核心引擎引用，用于在 Action 处理中手动触发同步
  let selectionEngine: ReturnType<typeof useStateSyncEngine> | null = null;
  let workspaceEngine: ReturnType<typeof useStateSyncEngine> | null = null;
  let agentsEngine: ReturnType<typeof useStateSyncEngine> | null = null;

  // 在组件卸载时手动清理所有异步创建的引擎
  // 必须在 setup 期间注册，而不是在 initialize (可能异步) 中注册
  onUnmounted(cleanupEngines);

  /**
   * 清理所有同步引擎
   */
  function cleanupEngines() {
    syncScope?.stop();
    syncScope = null;
    if (stateEngines.length > 0) {
      logger.info("清理所有同步引擎", { count: stateEngines.length });
      stateEngines.forEach((engine) => engine.cleanup());
      stateEngines.length = 0;
    }
    selectionEngine = null;
    workspaceEngine = null;
    agentsEngine = null;
    isInitialized = false;
  }

  /**
   * 初始化同步引擎
   * 必须在数据加载完成后调用
   */
  function initialize() {
    if (isInitialized) {
      logger.warn("同步引擎已初始化，跳过重复初始化");
      return;
    }

    // 清理旧引擎，以防万一
    cleanupEngines();

    syncScope = effectScope();
    syncScope.run(initializeEngines);
  }

  function initializeEngines() {
    const allAgents = toRef(agentStore, "agents");
    const selection = computed<ChatSelection>(() => {
      const detail = store.currentSessionDetail;
      if (!detail) return { kind: "empty" };
      const draft = store.newSessionDraft;
      if (draft?.index.id === detail.id) return { kind: "draft", draft };
      return {
        kind: "saved",
        sessionId: detail.id,
        activeLeafId: detail.activeLeafId,
        repositoryRevision: detail.repositoryRevision ?? 0,
      };
    });
    // 同步工具调用请求（排除不可序列化的 resolve 函数）
    const toolPendingRequests = computed(() =>
      toolCallingStore.pendingRequests.map((r) => {
        const { resolve, ...serializable } = r;
        return serializable;
      })
    );

    const createStateEngine = <T>(
      stateSource: Ref<T>,
      stateKey: LlmChatStateKey
    ) => {
      // 创建引擎并收集到数组中
      const engine = useStateSyncEngine(stateSource, {
        ...createChatSyncConfig(stateKey),
        autoReceive: false,
      });
      stateEngines.push(engine);
      return engine;
    };

    // 同步完整的智能体列表
    agentsEngine = createStateEngine(allAgents, CHAT_STATE_KEYS.AGENTS);
    workspaceEngine = createStateEngine(
      workspace.workspaceUi,
      CHAT_STATE_KEYS.WORKSPACE_UI
    );
    // 同步当前选中的智能体ID（全局）
    createStateEngine(currentAgentId, CHAT_STATE_KEYS.CURRENT_AGENT_ID);
    createStateEngine(toRef(store, "sessions"), CHAT_STATE_KEYS.SESSIONS);
    createStateEngine(
      toRef(store, "favoriteFolders"),
      CHAT_STATE_KEYS.FAVORITE_FOLDERS
    );
    selectionEngine = createStateEngine(selection, CHAT_STATE_KEYS.SELECTION);
    // 同步工具调用请求
    createStateEngine(
      toolPendingRequests as Ref<any[]>,
      CHAT_STATE_KEYS.TOOL_PENDING_REQUESTS
    );

    // 同步世界书索引
    worldbookStore.initializeSync();

    // 当组件被重新附加时，强制进行一次全量状态广播
    if (bus.windowType === "main" || bus.windowType === "detached-tool") {
      const detachedManager = useDetachedManager();
      watch(
        () => detachedManager.detachedComponents.value.length,
        (newLength, oldLength) => {
          // 只有当组件数量减少时，才认为是“还原”操作
          if (typeof oldLength === "number" && newLength < oldLength) {
            logger.info("检测到组件重新附着，强制进行全量状态广播", {
              windowType: bus.windowType,
              newLength,
              oldLength,
            });
            for (const engine of stateEngines) {
              // 强制推送全量状态（静默模式）
              engine.manualPush(true, undefined, true);
            }
          }
        }
      );
    }

    logger.info("LLM Chat 同步引擎已初始化", {
      windowType: bus.windowType,
      states: Object.values(CHAT_STATE_KEYS),
    });

    isInitialized = true;
  }
  // 2. 操作代理：监听并处理来自子窗口的请求
  const handleActionRequest = (action: string, params: any): Promise<any> => {
    logger.info("收到操作请求", { action, params });
    switch (action) {
      case "parameters":
        return executeChatParameterAction(params).then((result) => {
          agentsEngine?.manualPush(true);
          return {
            result,
            agent: params.agentId
              ? (agentStore.getAgentById(params.agentId) ?? null)
              : undefined,
            ...(params.kind === "edit-parameters" &&
            params.sessionId &&
            params.clearSessionThinking
              ? {
                  sessionParameters:
                    store.getSessionDetailById(params.sessionId)
                      ?.parameterOverrides ?? {},
                }
              : {}),
          };
        });
      case "workspace-ui":
        return workspace.accept(params).then(() => {
          workspaceEngine?.manualPush(true);
        });
      case "resolve-session-mentions":
        return store.resolveSessionMentions(params.mentions);
      case "send-message": {
        const options = params.options ?? {
          attachments: params.attachments,
          virtualAttachments: params.virtualAttachments,
          temporaryModel: params.temporaryModel,
          parentId: params.parentId,
          disableMacroParsing: params.disableMacroParsing,
          agentId: params.agentId,
          sessionId: params.sessionId,
          sessionMentions: params.sessionMentions,
        };
        return store.sendMessage(params.content, {
          ...options,
          returnOnAcceptance: true,
        });
      }
      case "regenerate-from-node":
        return store.regenerateFromNode(params.nodeId || params.messageId, {
          ...params.options,
          sessionId: params.options?.sessionId || params.sessionId,
        });
      case "continue-generation":
        return store.continueGeneration(params.nodeId, params.options);
      case "reparse-tools":
        return store.reparseNodeToolsInSession(
          params.nodeId,
          params.options?.sessionId || store.currentSessionId!,
          {
            temporaryModel:
              params.options?.profileId && params.options.modelId
                ? {
                    profileId: params.options.profileId,
                    modelId: params.options.modelId,
                  }
                : undefined,
          }
        );
      case "delete-message":
        return (store as any).deleteMessage(params.messageId, params.sessionId);
      case "mutate-tree": {
        const index = store.getSessionIndexById(params.sessionId);
        const detail = store.getSessionDetailById(params.sessionId);
        if (!index || !detail || detail.repositoryRevision !== params.revision)
          return Promise.reject(new Error("会话已更新，请确认消息后重试"));
        return executeSessionTreeCommand(index, detail, params.mutation).then(
          async () => {
            await selectionEngine?.manualPush(true);
            return detail.repositoryRevision ?? 0;
          }
        );
      }
      case "switch-branch":
      case "switch-sibling":
        if (action === "switch-branch")
          store.switchBranch(params.nodeId, params.sessionId);
        else
          store.switchToSiblingBranch(
            params.nodeId,
            params.direction,
            params.sessionId
          );
        return selectionEngine?.manualPush(true) ?? Promise.resolve();
      case "toggle-enabled":
        return (store as any).toggleNodeEnabled(
          params.nodeId,
          params.sessionId
        );
      case "edit-message":
        return (store as any).editMessage(
          params.nodeId,
          params.newContent,
          params.attachments,
          params.sessionId
        );
      case "create-branch":
        return (store as any).createBranch(params.nodeId, params.sessionId);
      case "abort-node":
        return store.abortNodeGeneration(params.nodeId);
      case "update-agent":
        return executeChatParameterAction({
          kind: "update-agent",
          ...params,
        }).then(() => {
          agentsEngine?.manualPush(true);
        });
      case "open-toolbar-customizer":
        return import("../../stores/messageInputStore").then(
          ({ useMessageInputStore }) => {
            useMessageInputStore().toolbarCustomizeVisible = true;
          }
        );
      case "switch-session":
        logger.info("主窗口处理 switch-session 请求", {
          sessionId: params.sessionId,
        });
        return store.switchSession(params.sessionId).then(() => {
          logger.info("主窗口 switchSession 完成，当前 sessionId", {
            id: store.currentSessionId,
            hasDetail: store.sessionDetailMap.has(params.sessionId),
          });
        });
      case "delete-session":
        return store.deleteSession(params.sessionId);
      case "batch-delete-sessions":
        return (store as any).batchDeleteSessions(params.sessionIds);
      case "clear-empty-sessions":
        return (store as any).clearEmptySessions(params.options);
      case "reload-session":
        return store.reloadSession(params.sessionId);
      case "refresh-sessions-index":
        return (store as any).refreshSessionsIndex();
      case "update-session":
        return store.updateSession(params.sessionId, params.updates);
      case "toggle-favorite":
        return store.toggleFavorite(params.sessionId);
      case "create-favorite-folder":
        return store.createFavoriteFolder(params.name, params.icon);
      case "rename-favorite-folder":
        return store.renameFavoriteFolder(params.folderId, params.name);
      case "delete-favorite-folder":
        return store.deleteFavoriteFolder(params.folderId);
      case "move-session-to-folder":
        return store.moveSessionToFolder(params.sessionId, params.folderId);
      case "batch-move-sessions-to-folder":
        return (store as any).batchMoveSessionsToFolder(
          params.sessionIds,
          params.folderId
        );
      case "begin-new-session":
        return store.beginNewSession(params.agentId, params.name);
      case "materialize-new-session":
        return store.materializeNewSession();
      case "update-new-session-agent":
        return store.updateNewSessionAgent(params.agentId ?? null);
      case "create-session":
        return store.createSession(params.agentId, params.name);
      case "select-agent":
        return useLlmChatUiState().selectAgent(params.agentId, params.options);
      case "complete-input":
        return (store as any).completeInput(params.content, {
          ...params.options,
          sessionId: params.options?.sessionId || params.sessionId,
        });
      case "analyze-context":
        store.contextAnalyzerNodeId = params.nodeId;
        store.contextAnalyzerVisible = true;
        return Promise.resolve();
      case "select-continuation-model":
        logger.info("主窗口收到续写模型选择请求，转发至 UI 命名空间");
        return bus.requestAction(
          "llm-chat-ui:select-continuation-model",
          params
        );
      case "select-temporary-model":
        logger.info("主窗口收到临时模型选择请求，转发至 UI 命名空间");
        return bus.requestAction("llm-chat-ui:select-temporary-model", params);
      case "open-quick-action-manager":
        logger.info("主窗口收到打开快捷操作管理请求，转发至 UI 命名空间");
        return bus.requestAction(
          "llm-chat-ui:open-quick-action-manager",
          params
        );
      // 工具调用审批代理
      case "approve-tool-call":
        toolCallingStore.approveRequest(params.requestId);
        return Promise.resolve();
      case "reject-tool-call":
        toolCallingStore.rejectRequest(params.requestId);
        return Promise.resolve();
      case "approve-all-tool-calls":
        toolCallingStore.approveAll(params.sessionId);
        return Promise.resolve();
      case "reject-all-tool-calls":
        toolCallingStore.rejectAll(params.sessionId);
        return Promise.resolve();
      case "approve-tool-calls-by-ids":
        toolCallingStore.approveByIds(params.ids);
        return Promise.resolve();
      case "reject-tool-calls-by-ids":
        toolCallingStore.rejectByIds(params.ids);
        return Promise.resolve();
      default:
        logger.warn("未知的操作请求", { action });
        return Promise.reject(new Error(`Unknown action: ${action}`));
    }
  };

  if (bus.windowType === "main" || bus.windowType === "detached-tool") {
    const stopActions = bus.onActionRequest("llm-chat", handleActionRequest);
    onUnmounted(() => stopActions?.());
    logger.info("已注册操作请求处理器", { windowType: bus.windowType });

    const detachedManager = useDetachedManager();
    watch(
      () => [...detachedManager.detachedWindows.value.keys()],
      (labels, previous) => {
        const closed = previous.filter((label) => !labels.includes(label));
        for (const session of Object.values(
          workspace.workspaceUi.value.sessions
        )) {
          for (const panel of session.panels) {
            if (
              panel.placement === "pip" &&
              panel.windowLabel &&
              closed.includes(panel.windowLabel)
            ) {
              workspace.run({
                kind: "place",
                sessionId: panel.sourceSessionId,
                panelId: panel.id,
                placement: "pip",
                windowLabel: bus.windowLabel,
                scrollTop: panel.scrollTop,
              });
            }
          }
        }
      }
    );

    // 动态初始化和清理同步引擎
    watch(
      bus.hasDownstreamWindows,
      (hasDownstream) => {
        if (hasDownstream) {
          logger.info("检测到下游窗口，初始化同步引擎");
          initialize();
        } else {
          logger.info("所有下游窗口已关闭，清理同步引擎");
          cleanupEngines();
        }
      },
      { immediate: true }
    );
  } else {
    logger.info(
      "detached-component 窗口，不注册处理器（操作将代理至拥有数据的窗口）",
      { windowType: bus.windowType }
    );
  }

  // detached-component 窗口需要主动请求初始状态
  // 【注意】已移除冗余的 requestInitialState 调用，统一由 useLlmChatStateConsumer 负责

  return {};
}
