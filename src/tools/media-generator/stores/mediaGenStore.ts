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

import { customMessage } from "@/utils/customMessage";
import type { SheetDraft } from "../sheetPresets";
import { defineStore } from "pinia";
import { ref, computed, watch } from "vue";
import type {
  MediaTask,
  MediaTaskType,
  MediaMessage,
  GenerationSession,
  GenerationSessionDetail,
  MediaSessionIndexItem,
  MediaGeneratorSettings,
} from "../types";
import { isAudioOutputTaskType, normalizeMediaTaskType } from "../types";
import { DEFAULT_MEDIA_GENERATOR_SETTINGS } from "../config";
import { createModuleLogger } from "@/utils/logger";
import type { Asset } from "@/types/asset-management";
import { assetManagerEngine } from "@/composables/useAssetManager";
import { useGalleryPreview } from "../composables/useGalleryPreview";
import { useNodeManager } from "../composables/useNodeManager";
import { useBranchManager } from "../composables/useBranchManager";
import { useSessionManager } from "../composables/useSessionManager";
import { useAttachmentManager } from "../composables/useAttachmentManager";
import { useTaskActionManager } from "../composables/useTaskActionManager";
import { useMediaGenerationManager } from "../composables/useMediaGenerationManager";
import { useMediaStorage } from "../composables/useMediaStorage";
import { useMediaTaskHistory } from "../composables/useMediaTaskHistory";
import { useMediaTaskManager } from "../composables/useMediaTaskManager";

// 逻辑拆分导入
import { useMediaGenAILogic } from "../composables/logic/useMediaGenAILogic";
import { useMediaGenBatchMode } from "../composables/logic/useMediaGenBatchMode";
import { useMediaGenPersistence } from "../composables/logic/useMediaGenPersistence";

const logger = createModuleLogger("media-generator/store");

export const useMediaGenStore = defineStore("media-generator", () => {
  const nodeManager = useNodeManager();
  const branchManager = useBranchManager();
  const sessionManager = useSessionManager();
  const attachmentManager = useAttachmentManager();
  const taskManager = useMediaTaskManager();
  const generation = useMediaGenerationManager();
  const storage = useMediaStorage();
  const { showResults, showMedia } = useGalleryPreview();

  // --- 核心状态 ---
  const sessionIndexMap = ref<Map<string, MediaSessionIndexItem>>(new Map());
  const sessionDetailMap = ref<Map<string, GenerationSessionDetail>>(new Map());
  const nodes = ref<Record<string, MediaMessage>>({});
  const rootNodeId = ref("");
  const activeLeafId = ref("");
  const { tasks } = taskManager; // 使用全局任务池
  const retryingSourceMessageIds = ref(new Set<string>());
  const currentSessionId = ref<string | null>(null);
  const inputPrompt = ref("");
  const sheetDraft = ref<SheetDraft>();
  const settings = ref<MediaGeneratorSettings>({
    ...DEFAULT_MEDIA_GENERATOR_SETTINGS,
  });
  const currentConfig = ref({
    activeType: "image" as MediaTaskType,
    includeContext: false,
    types: {
      image: sessionManager.createDefaultTypeConfig("image"),
      video: sessionManager.createDefaultTypeConfig("video"),
      speech: sessionManager.createDefaultTypeConfig("speech"),
      music: sessionManager.createDefaultTypeConfig("music"),
    },
  });

  // 任务池和生成管理器可能由多个组件实例使用，设置变化时同步到全局
  // 运行时调度器，确保修改后无需重新打开工作区才生效。
  watch(
    () => ({
      maxConcurrentTasks: settings.value.maxConcurrentTasks,
      autoCleanCompleted: settings.value.autoCleanCompleted,
    }),
    (runtimeSettings) => {
      taskManager.configureRuntimeSettings(runtimeSettings);
    },
    { immediate: true }
  );

  // --- 计算属性 ---
  const sessions = computed(() => Array.from(sessionIndexMap.value.values()));

  const currentSession = computed((): MediaSessionIndexItem | null => {
    if (!currentSessionId.value) return null;
    return sessionIndexMap.value.get(currentSessionId.value) || null;
  });

  const currentSessionDetail = computed((): GenerationSessionDetail | null => {
    if (!currentSessionId.value) return null;
    return sessionDetailMap.value.get(currentSessionId.value) || null;
  });

  const currentFullSession = computed(() =>
    currentSessionId.value ? loadedSession(currentSessionId.value) : null
  );

  const messages = computed(() => {
    if (!currentSessionId.value || !activeLeafId.value) return [];
    const tempSession = {
      id: currentSessionId.value,
      nodes: nodes.value,
      rootNodeId: rootNodeId.value,
      activeLeafId: activeLeafId.value,
    } as any;
    return nodeManager.getNodePath(
      tempSession,
      activeLeafId.value
    ) as MediaMessage[];
  });

  // --- 业务逻辑管理封装 ---
  const taskActionManager = useTaskActionManager({
    nodes,
    activeLeafId,
    rootNodeId,
    currentConfig,
  });

  // --- 拆分逻辑集成 ---

  // 1. 持久化逻辑
  const persistence = useMediaGenPersistence({
    sessionIndexMap,
    sessionDetailMap,
    nodes,
    rootNodeId,
    activeLeafId,
    currentSessionId,
    inputPrompt,
    sheetDraft,
    inputAttachments: attachmentManager.attachments,
    currentConfig,
    settings,
    taskManager,
  });

  // 2. 批量模式逻辑
  const batchMode = useMediaGenBatchMode({ nodes, messages });

  function loadedSession(id: string): GenerationSession | null {
    const index = sessionIndexMap.value.get(id);
    const detail = sessionDetailMap.value.get(id);
    return index && detail ? { ...index, ...detail } : null;
  }

  const history = useMediaTaskHistory(taskManager, loadedSession);
  async function init() {
    if (persistence.isInitialized.value) return;
    await persistence.init();
    if (currentFullSession.value)
      await history.restore(currentFullSession.value);
  }

  async function getSession(id: string) {
    if (!sessionIndexMap.value.has(id)) return null;
    if (!sessionDetailMap.value.has(id)) {
      const detail = await storage.loadSessionDetail(id);
      if (!detail || !sessionIndexMap.value.has(id)) return null;
      if (!sessionDetailMap.value.has(id))
        sessionDetailMap.value.set(id, detail);
    }
    return loadedSession(id);
  }

  async function updateSessionName(
    id: string,
    name: string,
    expectedName?: string
  ) {
    await getSession(id);
    const index = sessionIndexMap.value.get(id);
    const detail = sessionDetailMap.value.get(id);
    if (
      !index ||
      !detail ||
      (expectedName !== undefined && index.name !== expectedName)
    )
      return false;
    const previous = { name: index.name, updatedAt: index.updatedAt };
    index.name = name;
    detail.updatedAt = index.updatedAt = new Date().toISOString();
    try {
      await sessionManager.persistSession({ ...index, ...detail });
      return true;
    } catch (error) {
      if (index.name === name) {
        Object.assign(index, previous);
        detail.updatedAt = previous.updatedAt;
      }
      throw error;
    }
  }

  const aiLogic = useMediaGenAILogic({
    settings,
    getSession,
    updateSessionName,
  });

  const openTaskResult = async (taskId: string) => {
    const task = taskManager.getTask(taskId);
    const assets = task?.resultAssets?.length
      ? task.resultAssets
      : task?.resultAsset
        ? [task.resultAsset]
        : [];
    if (!task || assets.length === 0) return;

    if (task.type === "image") {
      const items = await Promise.all(
        assets.map(async (asset) => ({
          asset,
          url: await assetManagerEngine.getAssetUrl(asset),
        }))
      );
      showResults(
        items.filter((item) => item.url),
        0
      );
    } else if (task.type === "video" || isAudioOutputTaskType(task.type)) {
      showMedia(assets[0], "media-generator");
    }
  };

  async function runSessionTask(task: MediaTask) {
    taskManager.addTask(task);
    const context = messages.value;
    // 提交时先记录分支；生成期间用户可切换到其他会话。
    void persistence
      .persist(true)
      .catch((error) => logger.error("保存生成请求失败", error));
    const {
      requestSettings,
      metadataWrite,
      maxConcurrentTasks,
      autoCleanCompleted,
    } = settings.value;
    await generation.executeGeneration(task, context, {
      timeout: requestSettings?.timeout,
      maxRetries: requestSettings?.maxRetries,
      assetDownloadTimeout: requestSettings?.assetDownloadTimeout,
      metadataWrite,
      maxConcurrentTasks,
      autoCleanCompleted,
    });
    await history.finish(task.id);
  }

  const submitTaskInSession = async (
    options: Parameters<typeof generation.buildTask>[0],
    type: MediaTaskType
  ) => {
    const session = currentSession.value;
    if (!session) return;
    const task = generation.buildTask(options, type);
    task.sessionId = session.id;
    taskActionManager.addTaskNode(task, attachmentManager.attachments.value);
    aiLogic.scheduleAutoNaming(
      session.id,
      session.name,
      messages.value.filter((m) => m.role === "user").length
    );
    attachmentManager.clearAttachments();
    await runSessionTask(task);
    if (settings.value.autoOpenAsset) await openTaskResult(task.id);
  };

  const retryTaskAssetImport = async (taskId: string) => {
    // 历史消息仍提供“重试入库”，按原任务恢复下载，避免重新请求生成。
    if (!taskManager.getTask(taskId)) {
      const snapshot = nodes.value[taskId]?.metadata?.taskSnapshot;
      if (
        !currentSessionId.value ||
        snapshot?.status !== "error" ||
        !snapshot.mediaAssetRetry
      )
        return;
      taskManager.addTask({ ...snapshot, sessionId: currentSessionId.value });
    }
    await generation.retryAssetImport(taskId, {
      assetDownloadTimeout:
        settings.value.requestSettings?.assetDownloadTimeout,
      metadataWrite: settings.value.metadataWrite,
    });
    await history.finish(taskId);
  };

  async function updateTaskAsset(id: string, asset: Asset) {
    const task = taskManager.getTask(id);
    if (!task) return;
    const assets = task.resultAssets?.length
      ? task.resultAssets
      : task.resultAsset
        ? [task.resultAsset]
        : [];
    const resultAssets = assets.map((item) =>
      item.id === asset.id ? asset : item
    );
    taskManager.updateTaskStatus(id, task.status, {
      resultAssets,
      resultAsset: resultAssets[0],
    });
    await history.finish(id);
  }

  const removeTask = async (id: string) => {
    if (!(await taskManager.removeTask(id)))
      customMessage.warning("任务仍在执行或结果尚未保存，已保留任务");
  };

  async function clearFinishedTasks() {
    const finished = tasks.value.filter(taskManager.isFinished);
    const removed = await Promise.all(
      finished.map((task) => taskManager.removeTask(task.id))
    );
    const count = removed.filter(Boolean).length;
    if (count < finished.length)
      customMessage.warning(
        `有 ${finished.length - count} 个任务尚未保存，已保留`
      );
    return count;
  }

  const deleteMessage = (id: string) => {
    const session = currentFullSession.value;
    if (!session) return;
    const { success, deletedNodes } = branchManager.deleteMessage(session, id);
    if (success) {
      for (const node of deletedNodes) {
        const task = taskManager.getTask(node.metadata?.taskId ?? node.id);
        if (task?.sessionId === session.id) task.sessionId = null;
      }
      taskManager.saveTasks();
      activeLeafId.value = session.activeLeafId || "";
      persistence.persist(true);
    }
  };

  /**
   * 编辑消息
   */
  const editMessage = (
    messageId: string,
    content: string,
    attachments?: Asset[]
  ) => {
    const fullSession = currentFullSession.value;
    if (!fullSession) return;
    const success = branchManager.editMessage(
      fullSession,
      messageId,
      content,
      attachments
    );
    if (success) {
      persistence.persist(true);
    }
  };

  const flushDraft = async () => {
    try {
      await persistence.flushDraft();
      return true;
    } catch (error) {
      logger.error("保存媒体草稿失败", error);
      customMessage.error("草稿保存失败，请检查存储空间后重试");
      return false;
    }
  };

  let selectionRequest = 0;

  function applySession(detail: GenerationSessionDetail | null) {
    currentSessionId.value = detail?.id ?? null;
    nodes.value = detail?.nodes || {};
    rootNodeId.value = detail?.rootNodeId || "";
    activeLeafId.value = detail?.activeLeafId || "";
    sheetDraft.value = detail?.sheetDraft;
    inputPrompt.value = detail?.inputPrompt || "";
    attachmentManager.attachments.value = detail?.inputAttachments
      ? [...detail.inputAttachments]
      : [];
  }

  async function selectSession(detail: GenerationSession, request: number) {
    const sessionId = detail.id;
    await history.restore(detail);
    if (request !== selectionRequest || !(await flushDraft())) return;
    if (request !== selectionRequest || !sessionIndexMap.value.has(sessionId))
      return;
    applySession(detail);

    // 仅更新当前活跃 ID，不触发全量持久化，也不更新时间戳
    await persistence.updateCurrentSessionIdInStorage(sessionId);
    logger.info("已切换会话", { sessionId });
  }

  const switchSession = async (sessionId: string) => {
    const request = ++selectionRequest;
    if (sessionId === currentSessionId.value) return;
    const detail = await getSession(sessionId);
    if (detail && request === selectionRequest)
      await selectSession(detail, request);
  };

  /**
   * 创建新会话
   */
  const createNewSession = async () => {
    const request = ++selectionRequest;
    if (!(await flushDraft()) || request !== selectionRequest) return;
    const { index, detail } = sessionManager.createSessionObject(
      `新生成会话 ${sessionIndexMap.value.size + 1}`
    );

    sessionIndexMap.value.set(index.id, index);
    sessionDetailMap.value.set(detail.id, detail);

    applySession(detail);
    try {
      await sessionManager.persistSession({ ...index, ...detail }, index.id);
    } catch (error) {
      logger.error("新会话保存失败", error);
      customMessage.error("新会话尚未保存，请检查存储空间");
    }
  };

  /**
   * 删除会话
   */
  const deleteSession = async (sessionId: string) => {
    if (!(await flushDraft())) return false;
    const success = await sessionManager.deleteSession(sessionId);
    if (!success) return false;
    for (const task of tasks.value) {
      if (task.sessionId === sessionId) task.sessionId = null;
    }
    taskManager.saveTasks();
    sessionIndexMap.value.delete(sessionId);
    sessionDetailMap.value.delete(sessionId);

    if (currentSessionId.value === sessionId) {
      applySession(null);
      const request = ++selectionRequest;
      for (const id of sessionIndexMap.value.keys()) {
        const detail = await getSession(id);
        if (request !== selectionRequest) return true;
        if (!detail) continue;
        await selectSession(detail, request);
        // 候补可能在恢复任务结果期间被另一条删除操作移除。
        if (request !== selectionRequest || sessionIndexMap.value.has(id))
          return true;
      }
      if (sessionIndexMap.value.size > 0)
        customMessage.warning("剩余会话读取失败，正在创建新会话");
      await createNewSession();
    }
    return true;
  };
  /**
   * 切换分支
   */
  const switchToBranch = (nodeId: string) => {
    const fullSession = currentFullSession.value;
    if (!fullSession) return;

    // 寻找目标分支的最深叶子节点，确保 activeLeafId 不落在中间节点（如 User 节点）上
    const deepestLeafId = nodeManager.findDeepestLeaf(fullSession, nodeId);

    const success = branchManager.switchBranch(fullSession, deepestLeafId);
    if (success) {
      activeLeafId.value = deepestLeafId;
      // 切换分支属于明确的 UI 状态变更，需要持久化（但不一定更新时间，Chat 默认也不更新切换分支的时间）
      persistence.persist(false);
    }
  };

  /**
   * 从指定节点重新生成 (重试/分支)
   */
  const regenerateFromNode = async (
    messageId: string,
    temporaryModel?: { profileId: string; modelId: string }
  ) => {
    const fullSession = currentFullSession.value;
    if (!fullSession) return;

    if (retryingSourceMessageIds.value.has(messageId)) {
      logger.warn("重复重试请求已忽略", { messageId });
      return;
    }

    retryingSourceMessageIds.value.add(messageId);

    try {
      // 1. 先获取重试参数，避免参数解析失败后留下空的 generating 分支。
      const params = taskActionManager.getRetryParams(messageId);
      if (!params || !params.isMediaTask) {
        logger.warn("无法获取重试参数");
        return;
      }

      // 先验证模型与清单的兼容性，再创建生成分支。
      const generationOptions = { ...params.options } as any;
      if (temporaryModel) {
        generationOptions.profileId = temporaryModel.profileId;
        generationOptions.modelId = temporaryModel.modelId;
      }

      logger.info("准备重生成媒体任务", {
        sourceMessageId: messageId,
        requestedType: params.type,
        temporaryModel,
        generationProfileId: generationOptions.profileId,
        generationModelId: generationOptions.modelId,
        optionKeys: Object.keys(generationOptions),
      });

      const type = normalizeMediaTaskType(
        params.type || currentConfig.value.activeType,
        currentConfig.value.activeType
      );

      let task: MediaTask;
      try {
        task = generation.buildTask(generationOptions, type);
        task.sessionId = fullSession.id;
      } catch (error) {
        customMessage.warning(
          error instanceof Error ? error.message : "请检查模型和生成参数"
        );
        return;
      }
      const branch = nodeManager.createRegenerateBranch(fullSession, messageId);
      if (!branch) {
        logger.warn("创建重试分支失败");
        return;
      }
      const { assistantNode } = branch;
      task.id = assistantNode.id; // 强制关联到节点 ID

      // 4. 写入节点元数据
      assistantNode.metadata = {
        ...assistantNode.metadata,
        taskId: task.id,
        isMediaTask: true,
        includeContext: task.input.includeContext,
        taskSnapshot: JSON.parse(JSON.stringify(task)),
      };

      activeLeafId.value = task.id;
      await runSessionTask(task);
    } finally {
      retryingSourceMessageIds.value.delete(messageId);
    }
  };

  return {
    // 状态
    sessions,
    sessionIndexMap,
    sessionDetailMap,
    messages,
    nodes,
    rootNodeId,
    activeLeafId,
    tasks,
    settings,
    currentConfig,
    currentSessionId,
    isInitialized: persistence.isInitialized,
    inputPrompt,
    sheetDraft,

    // 附件状态委托
    attachments: attachmentManager.attachments,
    isProcessingAttachments: attachmentManager.isProcessingAttachments,
    maxAttachmentCount: attachmentManager.maxAttachmentCount,
    attachmentCount: attachmentManager.attachmentCount,
    hasAttachments: attachmentManager.hasAttachments,
    isAttachmentsFull: attachmentManager.isAttachmentsFull,

    // 核心 Actions
    init,
    persist: persistence.persist,
    submitTaskInSession,
    openTaskResult,
    updateTaskAsset,
    clearFinishedTasks,
    retryTaskAssetImport,
    getTask: taskManager.getTask,
    removeTask,
    deleteMessage,
    editMessage,
    saveToBranch: (
      messageId: string,
      content: string,
      attachments?: Asset[]
    ) => {
      const fullSession = currentFullSession.value;
      if (!fullSession) return;

      const node = nodes.value[messageId];
      if (!node) return;

      // 对齐 Chat 逻辑：创建新分支并应用新内容
      const newNodeId = branchManager.createBranch(fullSession, messageId);
      if (newNodeId) {
        // 如果是 User 节点，应用新内容
        if (node.role === "user") {
          branchManager.editMessage(
            fullSession,
            newNodeId,
            content,
            attachments
          );
        }
        // Assistant 节点的 createBranch 已经复制了内容，无需额外操作
        activeLeafId.value = newNodeId;
        persistence.persist(true);
      }
    },

    // 批量模式 Actions
    isBatchMode: batchMode.isBatchMode,
    enterBatchMode: batchMode.enterBatchMode,
    exitBatchMode: batchMode.exitBatchMode,
    toggleMessageSelection: batchMode.toggleMessageSelection,
    selectedMessages: batchMode.selectedMessages,
    getSelectedContext: batchMode.selectedMessages,

    // 会话管理 Actions
    switchSession,
    createNewSession,
    deleteSession,
    updateSessionName,
    generateSessionName: aiLogic.generateSessionName,
    isNaming: aiLogic.isNaming,

    // 分支管理 Actions
    switchToBranch,
    getSiblings: (id: string) =>
      currentFullSession.value
        ? branchManager.getSiblings(currentFullSession.value, id)
        : [],
    isNodeInActivePath: (id: string) =>
      currentFullSession.value
        ? branchManager.isNodeInActivePath(currentFullSession.value, id)
        : false,

    // 节点操作
    toggleMessageEnabled: (id: string) => {
      if (!currentSessionId.value) return;
      const node = nodes.value[id];
      if (node) {
        node.isEnabled = !node.isEnabled;
        persistence.persist(true);
      }
    },
    updateNodeData: async (id: string, newData: Partial<MediaMessage>) => {
      if (!currentSessionId.value) return;
      const node = nodes.value[id];
      if (!node) return;
      const sanitizedData = { ...newData };
      delete (sanitizedData as any).id;
      delete (sanitizedData as any).parentId;
      delete (sanitizedData as any).childrenIds;
      const now = new Date().toISOString();
      nodes.value[id] = { ...node, ...sanitizedData, updatedAt: now };

      if (
        sanitizedData.metadata?.taskSnapshot &&
        sanitizedData.metadata.taskId
      ) {
        taskManager.updateTaskStatus(
          sanitizedData.metadata.taskId,
          sanitizedData.metadata.taskSnapshot.status,
          {
            ...sanitizedData.metadata.taskSnapshot,
            sessionId: currentSessionId.value,
          }
        );
      }
      persistence.persist(true);
    },

    // 附件方法委托
    addAsset: attachmentManager.addAsset,
    removeAttachment: attachmentManager.removeAttachment,
    clearAttachments: attachmentManager.clearAttachments,
    currentSession,
    currentSessionDetail,
    currentFullSession,
    allTasks: tasks,

    // 重试逻辑
    regenerateFromNode,
    getRetryParams: taskActionManager.getRetryParams,
  };
});
