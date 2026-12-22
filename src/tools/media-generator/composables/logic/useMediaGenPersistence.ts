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

import type { SheetDraft } from "../../sheetPresets";
import { nextTick, ref, watch } from "vue";
import { debounce } from "lodash-es";
import type { Asset } from "@/types/asset-management";
import type {
  GenerationSession,
  GenerationSessionDetail,
  MediaSessionIndexItem,
  MediaMessage,
  MediaGeneratorSettings,
  MediaTaskType,
} from "../../types";
import {
  DEFAULT_MEDIA_GENERATOR_SETTINGS,
  normalizeMediaAssetDownloadTimeout,
  normalizePromptOptimizationConfig,
  normalizeTopicNamingConfig,
} from "../../config";
import { createModuleLogger } from "@/utils/logger";
import { customMessage } from "@/utils/customMessage";
import { useMediaStorage } from "../useMediaStorage";
import { useSessionManager } from "../useSessionManager";
import type { useMediaTaskManager } from "../useMediaTaskManager";
import { useNodeManager } from "../useNodeManager";

const logger = createModuleLogger("media-generator/persistence");

export function useMediaGenPersistence(options: {
  sessionIndexMap: { value: Map<string, MediaSessionIndexItem> };
  sessionDetailMap: { value: Map<string, GenerationSessionDetail> };
  nodes: { value: Record<string, MediaMessage> };
  rootNodeId: { value: string };
  activeLeafId: { value: string };
  currentSessionId: { value: string | null };
  sheetDraft: { value: SheetDraft | undefined };
  inputPrompt: { value: string };
  inputAttachments: { value: Asset[] };
  currentConfig: {
    value: { activeType: MediaTaskType; includeContext: boolean; types: any };
  };
  settings: { value: MediaGeneratorSettings };
  taskManager: Pick<ReturnType<typeof useMediaTaskManager>, "init" | "tasks">;
}) {
  const {
    sessionIndexMap,
    sessionDetailMap,
    nodes,
    rootNodeId,
    activeLeafId,
    currentSessionId,
    sheetDraft,
    inputPrompt,
    inputAttachments,
    currentConfig,
    settings,
    taskManager,
  } = options;

  const storage = useMediaStorage();
  const sessionManager = useSessionManager();
  const nodeManager = useNodeManager();

  const isInitialized = ref(false);

  /**
   * 初始化 Store
   */
  const init = async () => {
    if (isInitialized.value) return;

    try {
      // 加载全局设置
      const loadedSettings = await storage.loadSettings();
      settings.value = {
        ...DEFAULT_MEDIA_GENERATOR_SETTINGS,
        ...loadedSettings,
        topicNaming: normalizeTopicNamingConfig(loadedSettings?.topicNaming),
        agentConfig: {
          ...DEFAULT_MEDIA_GENERATOR_SETTINGS.agentConfig,
          ...(loadedSettings as Partial<MediaGeneratorSettings> | null)
            ?.agentConfig,
          modelParamNotes: {
            ...DEFAULT_MEDIA_GENERATOR_SETTINGS.agentConfig.modelParamNotes,
            ...(loadedSettings as Partial<MediaGeneratorSettings> | null)
              ?.agentConfig?.modelParamNotes,
          },
        },
        requestSettings: {
          ...DEFAULT_MEDIA_GENERATOR_SETTINGS.requestSettings,
          ...(loadedSettings as Partial<MediaGeneratorSettings> | null)
            ?.requestSettings,
          assetDownloadTimeout: normalizeMediaAssetDownloadTimeout(
            (loadedSettings as Partial<MediaGeneratorSettings> | null)
              ?.requestSettings?.assetDownloadTimeout
          ),
        },
        metadataWrite: {
          ...DEFAULT_MEDIA_GENERATOR_SETTINGS.metadataWrite,
          ...(loadedSettings as Partial<MediaGeneratorSettings> | null)
            ?.metadataWrite,
        },
        translation: {
          ...DEFAULT_MEDIA_GENERATOR_SETTINGS.translation,
          ...(loadedSettings as Partial<MediaGeneratorSettings> | null)
            ?.translation,
        },
        promptOptimization: normalizePromptOptimizationConfig(
          (loadedSettings as Partial<MediaGeneratorSettings> | null)
            ?.promptOptimization,
          (loadedSettings as Partial<MediaGeneratorSettings> | null)
            ?.translation
        ),
      };

      const { sessions: loadedIndexItems, currentSessionId: savedSessionId } =
        await sessionManager.loadSessionsIndex();

      // 填充索引 Map
      sessionIndexMap.value.clear();
      loadedIndexItems.forEach((item) => {
        sessionIndexMap.value.set(item.id, item);
      });

      let session =
        savedSessionId && sessionIndexMap.value.has(savedSessionId)
          ? await storage.loadSession(savedSessionId)
          : null;
      if (!session) {
        for (const id of sessionIndexMap.value.keys()) {
          if (id === savedSessionId) continue;
          session = await storage.loadSession(id);
          if (session) break;
        }
      }

      if (!session) {
        const { index, detail } =
          sessionManager.createSessionObject("默认生成会话");
        sessionIndexMap.value.set(index.id, index);
        session = { ...index, ...detail };
        await sessionManager.persistSession(session, session.id);
        if (loadedIndexItems.length > 0)
          customMessage.warning("历史会话读取失败，已创建新会话");
      } else if (session.id !== savedSessionId) {
        await storage.updateCurrentSessionId(session.id);
      }

      // 应用加载的数据
      currentSessionId.value = session.id;

      // 存入详情 Map
      const generationConfig = sessionManager.normalizeGenerationConfig(
        session.generationConfig
      );
      sessionDetailMap.value.set(session.id, {
        id: session.id,
        type: session.type,
        generationConfig,
        nodes: session.nodes,
        rootNodeId: session.rootNodeId,
        activeLeafId: session.activeLeafId,
        updatedAt: session.updatedAt,
        inputPrompt: session.inputPrompt,
        sheetDraft: session.sheetDraft,
        inputAttachments: session.inputAttachments,
        history: session.history,
        historyIndex: session.historyIndex,
      });

      // 初始化全局任务管理器
      await taskManager.init();

      // 初始化节点树
      nodes.value = session.nodes || {};

      rootNodeId.value = session.rootNodeId || "";
      activeLeafId.value = session.activeLeafId || "";

      // 自愈逻辑：确保 activeLeafId 指向最深叶子节点，且节点存在
      if (activeLeafId.value && nodes.value[activeLeafId.value]) {
        const activeNode = nodes.value[activeLeafId.value];
        if (activeNode.childrenIds.length > 0) {
          const tempSession = {
            id: session.id,
            nodes: nodes.value,
            rootNodeId: rootNodeId.value,
            activeLeafId: activeLeafId.value,
          } as GenerationSession;
          activeLeafId.value = nodeManager.findDeepestLeaf(
            tempSession,
            activeLeafId.value
          );
          logger.warn("检测到 activeLeafId 指向中间节点，已自动修复", {
            sessionId: session.id,
            fixedId: activeLeafId.value,
          });
        }
      } else if (rootNodeId.value) {
        activeLeafId.value = rootNodeId.value;
      }

      // 如果没有根节点，创建一个
      if (!rootNodeId.value) {
        const rootNode = nodeManager.createNode({
          role: "system",
          content: "Media Generation Root",
          parentId: null,
          name: "Root",
        }) as MediaMessage;
        nodes.value[rootNode.id] = rootNode;
        rootNodeId.value = rootNode.id;
        activeLeafId.value = rootNode.id;
      }

      sheetDraft.value = session.sheetDraft;
      inputPrompt.value = session.inputPrompt || "";

      // 还原输入框附件快照
      inputAttachments.value = session.inputAttachments
        ? [...session.inputAttachments]
        : [];

      // 加载全局媒体生成配置，不再跟随会话
      const globalGenConfig = await storage.loadGenerationConfig();
      currentConfig.value =
        sessionManager.normalizeGenerationConfig(globalGenConfig);

      isInitialized.value = true;
      logger.info("Store 初始化完成", {
        sessionId: session.id,
        taskCount: taskManager.tasks.value.length,
      });
    } catch (error) {
      logger.error("Store 初始化失败", error);
    }
  };

  const syncDraft = (detail: GenerationSessionDetail) => {
    detail.inputPrompt = inputPrompt.value;
    detail.sheetDraft = sheetDraft.value;
    detail.inputAttachments = inputAttachments.value.length
      ? JSON.parse(JSON.stringify(inputAttachments.value))
      : undefined;
    detail.generationConfig = {
      activeType: currentConfig.value.activeType,
      includeContext: currentConfig.value.includeContext,
      types: JSON.parse(JSON.stringify(currentConfig.value.types)),
    };
  };

  const persistById = async (sessionId: string, updateTime = false) => {
    const index = sessionIndexMap.value.get(sessionId);
    const detail = sessionDetailMap.value.get(sessionId);
    if (!index || !detail) return;

    if (updateTime) {
      const now = new Date().toISOString();
      index.updatedAt = now;
      detail.updatedAt = now;
    }

    if (sessionId === currentSessionId.value) {
      syncDraft(detail);
      detail.nodes = nodes.value;
      detail.rootNodeId = rootNodeId.value;
      detail.activeLeafId = activeLeafId.value;
      sessionManager.updateTaskCount(
        sessionId,
        nodes.value,
        sessionIndexMap.value
      );
    }

    await storage.persistSession({ ...index, ...detail });
  };

  /**
   * 持久化当前状态，业务操作可同时更新最后修改时间。
   */
  const persist = async (updateTime = false) => {
    const sessionId = currentSessionId.value;
    if (sessionId) await persistById(sessionId, updateTime);
  };

  const pendingDrafts = new Set<string>();
  let draftWrite: Promise<void> | undefined;

  async function writeDrafts(): Promise<void> {
    // Include edits made in the same tick as a switch or delete.
    await nextTick();
    debouncedFlush.cancel();
    for (const sessionId of pendingDrafts) {
      pendingDrafts.delete(sessionId);
      try {
        await persistById(sessionId);
      } catch (error) {
        pendingDrafts.add(sessionId);
        throw error;
      }
    }
  }

  function flushDraft(): Promise<void> {
    draftWrite ??= writeDrafts().finally(() => {
      draftWrite = undefined;
    });
    return draftWrite;
  }

  const debouncedFlush = debounce(() => {
    void flushDraft().catch((error) => {
      logger.error("自动保存草稿失败", error);
    });
  }, 1000);

  // 仅监听输入和配置的防抖保存（不更新 updatedAt）
  watch(
    [inputPrompt, sheetDraft, inputAttachments, currentConfig],
    () => {
      const sessionId = currentSessionId.value;
      if (!isInitialized.value || !sessionId) return;

      const detail = sessionDetailMap.value.get(sessionId);
      if (!detail) return;

      syncDraft(detail);
      pendingDrafts.add(sessionId);
      debouncedFlush();
    },
    { deep: true }
  );

  // 监听全局设置变化自动保存
  watch(
    () => settings.value,
    (newSettings) => {
      if (!isInitialized.value) return;
      storage.saveSettingsDebounced(newSettings);
    },
    { deep: true }
  );

  // 监听全局媒体生成配置变化自动保存
  watch(
    () => currentConfig.value,
    (newConfig) => {
      if (!isInitialized.value) return;
      storage.saveGenerationConfigDebounced(newConfig);
    },
    { deep: true }
  );

  /**
   * 更新当前活跃会话 ID（不触发全量保存）
   */
  const updateCurrentSessionIdInStorage = async (sessionId: string | null) => {
    await storage.updateCurrentSessionId(sessionId);
  };

  return {
    isInitialized,
    init,
    persist,
    flushDraft,
    updateCurrentSessionIdInStorage,
  };
}
