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

import { invokeAsset } from "@/services/backend-assets-client";
import { useLlmChatUiState } from "@/tools/llm-chat/composables/ui/useLlmChatUiState";
import { watch, computed } from "vue";
import { listen, type UnlistenFn } from "@/platform/native/events";
import { createModuleLogger } from "@/utils/logger";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { assetManagerEngine } from "@/composables/useAssetManager";
import { useLlmProfiles } from "@/composables/useLlmProfiles";
import { useAgentStore } from "@/tools/agent-manager/stores/agentStore";
import { useChatInputManager } from "../input/useChatInputManager";
import { useChatSettings } from "../settings/useChatSettings";
import { transcriptionRegistry } from "@/tools/transcription/transcription.registry";
import { useTranscriptionStore } from "@/tools/transcription/stores/transcriptionStore";
import { saveTranscriptionResult } from "@/tools/transcription/engines/base";
import { parseModelCombo } from "@/utils/modelIdUtils";
import {
  supportsTranscription,
  needsTranscription,
  willUseTranscription,
  persistedTranscriptionStatus,
  transcriptionModelIdentifier,
} from "../../core/transcription-policy";
import type { Asset } from "@/types/asset-management";
import { shouldAutoCreateTranscriptionTask } from "../../utils/transcriptionRetryPolicy";

const logger = createModuleLogger("useTranscriptionManager");
const errorHandler = createModuleErrorHandler("useTranscriptionManager");

// 使用全局状态来追踪已处理的资产，防止在组件生命周期内重复触发
const processedAssetIds = new Set<string>();

// 模块级别的单例状态，防止重复注册监听器
let unlistenAssetImport: UnlistenFn | null = null;

/**
 * 转写管理器 (llm-chat 适配层)
 * 采用单例模式，确保在非组件上下文（如工具函数、异步任务）中调用时不会触发 Vue 生命周期警告，
 * 且不会重复注册监听器。
 */

export function useTranscriptionManager() {
  const { settings } = useChatSettings();
  const { currentAgentId } = useLlmChatUiState();
  const transcriptionStore = useTranscriptionStore();

  /**
   * 内部工具：检查资产是否支持转写
   */
  const isSupportedTranscriptionType = supportsTranscription;
  const getTranscribeModelIdentifier = (
    asset: Asset,
    currentAgent?: { profileId: string; modelId: string } | null
  ) => transcriptionModelIdentifier(asset, settings.value, currentAgent);

  /**
   * 处理资产导入（用于自动触发转写）
   */
  const handleAssetImport = async (asset: Asset) => {
    const chatConfig = settings.value.transcription;
    if (!chatConfig.enabled || !chatConfig.autoStartOnImport) return;

    // 基础过滤
    if (!isSupportedTranscriptionType(asset)) return;

    // 1. 检查是否已经处理过这个 ID (防重)
    if (processedAssetIds.has(asset.id)) {
      const status = getTranscriptionStatus(asset);
      if (status !== "none" && status !== "error") {
        return;
      }
    }

    // 先标记为已处理，防止并发触发
    processedAssetIds.add(asset.id);

    // 2. 检查转写内容是否已经存在
    let currentAsset = asset;
    const hasResultInHand = !!asset.metadata?.derived?.transcription?.path;

    if (!hasResultInHand) {
      const latest = await assetManagerEngine.getAssetById(asset.id);
      if (latest) {
        currentAsset = latest;
      }
    }

    const derived = currentAsset.metadata?.derived?.transcription;
    if (derived?.path) {
      logger.debug("资产后端已有转写结果，跳过自动触发", { assetId: asset.id });
      return;
    }

    // 3. 检查任务列表是否已经有该资产的任务
    const existingTask = transcriptionStore.getTaskByAssetId(asset.id);
    if (existingTask && existingTask.status !== "error") {
      logger.debug("资产已有正在进行的转写任务，跳过自动触发", {
        assetId: asset.id,
        status: existingTask.status,
      });
      return;
    }

    // 4. 获取当前聊天上下文的模型 (用于判断必要性)
    const agentStore = useAgentStore();
    const currentAgent = currentAgentId.value
      ? agentStore.getAgentById(currentAgentId.value)
      : null;

    // 5. 确定执行转写的模型
    const transcribeModelIdentifier = getTranscribeModelIdentifier(
      currentAsset,
      currentAgent
    );

    // 6. 检查必要性 (基于当前聊天模型判断)
    if (
      checkTranscriptionNecessity(
        currentAsset,
        currentAgent?.modelId,
        currentAgent?.profileId
      )
    ) {
      if (transcribeModelIdentifier) {
        logger.info("触发自动转写", {
          assetId: asset.id,
          name: asset.name,
          usingModel: transcribeModelIdentifier,
        });
        addTask(currentAsset, { modelId: transcribeModelIdentifier });
      } else {
        logger.debug("需要转写但未找到任何可用模型执行任务，跳过自动触发", {
          assetId: asset.id,
        });
      }
    }
  };

  /**
   * 标记资产为已处理（防止重复触发自动转写）
   */
  const markAsProcessed = (assetId: string) => {
    processedAssetIds.add(assetId);
  };

  /**
   * 初始化管理器 (llm-chat 适配层)
   */
  const init = async () => {
    logger.info("正在初始化转写管理器 (llm-chat 适配层)...");

    // 1. 监听资产导入事件 (作为事件驱动的补充)
    if (!unlistenAssetImport) {
      logger.debug("注册资产导入监听器");
      listen<Asset | { asset: Asset; tempId?: string }>(
        "asset-imported",
        (event) => {
          const payload = event.payload;
          const asset = "asset" in payload ? payload.asset : payload;
          // 仅处理本模块导入的资产
          if (
            asset.sourceModule === "llm-chat" ||
            asset.sourceModule === "llm-chat-paste"
          ) {
            // 如果已经在 watch 中处理过了，这里就跳过
            if (processedAssetIds.has(asset.id)) return;

            logger.debug("收到资产导入事件，尝试触发转写", {
              assetId: asset.id,
            });
            handleAssetImport(asset);
          }
        }
      ).then((unlisten) => {
        unlistenAssetImport = unlisten;
      });
    }

    // 3. 显式监听输入框附件的状态变化 (显式可控的转写触发)
    const inputManager = useChatInputManager();

    watch(
      () => inputManager.attachments.value,
      (newAssets) => {
        const chatConfig = settings.value.transcription;
        if (!chatConfig.enabled || !chatConfig.autoStartOnImport) return;

        newAssets.forEach((asset: any) => {
          // 核心逻辑：如果资产状态是 'complete' 且我们还没处理过它
          const isReady =
            asset.importStatus === "complete" &&
            !processedAssetIds.has(asset.id);

          if (isReady) {
            logger.debug("检测到资产就绪，触发自动转写", {
              assetId: asset.id,
              name: asset.name,
            });
            handleAssetImport(asset);
          } else if (asset.importStatus === "importing") {
            // 如果资产正在导入，确保它不在已处理列表中（以防 ID 复用或其他异常）
            processedAssetIds.delete(asset.id);
          }
        });

        // 定期清理不再存在于附件列表中的 ID（可选，为了防止内存增长）
        if (newAssets.length === 0 && processedAssetIds.size > 100) {
          processedAssetIds.clear();
        }
      },
      { deep: true, immediate: true }
    );
  };

  /**
   * 添加任务
   *
   * 注意：llm-chat 发起的任务应该携带聊天侧的私有配置，
   * 这样可以避免修改并持久化 transcriptionStore 的全局配置。
   */
  const addTask = (
    asset: Asset,
    options?: {
      modelId?: string;
      additionalPrompt?: string;
      enableRepetitionDetection?: boolean;
    }
  ) => {
    const chatConfig = settings.value.transcription;

    // 构造覆盖配置，优先使用传入的 options，否则使用聊天设置
    const targetModelId = options?.modelId || chatConfig.modelIdentifier;

    const overrideConfig: any = {
      modelIdentifier: targetModelId,
      customPrompt: chatConfig.customPrompt,
      temperature: chatConfig.temperature,
      maxTokens: chatConfig.maxTokens,
      timeout: chatConfig.timeout,
      // 性能与并发控制也使用聊天侧的设置进行覆盖
      maxConcurrentTasks: chatConfig.maxConcurrentTasks,
      executionDelay: chatConfig.executionDelay,
      maxRetries: chatConfig.maxRetries,
      // 复读处理
      enableRepetitionDetection:
        options?.enableRepetitionDetection ??
        chatConfig.enableRepetitionDetection,
      additionalPrompt: options?.additionalPrompt,
      repetitionConfig: {
        consecutiveThreshold: chatConfig.repetitionConfig?.consecutiveThreshold,
        globalThreshold: chatConfig.repetitionConfig?.globalThreshold,
        whitelist: chatConfig.repetitionConfig?.whitelist,
      },
      // 其他配置
      enableImageSlicer: chatConfig.enableImageSlicer,
      imageSlicerConfig: chatConfig.imageSlicerConfig,
      ffmpegPath: chatConfig.ffmpegPath,
      // 关键修复：如果指定了 modelId，则将其应用到所有分类配置中，防止被分类配置中的旧模型 ID 覆盖
      image: {
        ...chatConfig.image,
        modelIdentifier:
          options?.modelId ||
          chatConfig.image?.modelIdentifier ||
          targetModelId,
      },
      audio: {
        ...chatConfig.audio,
        modelIdentifier:
          options?.modelId ||
          chatConfig.audio?.modelIdentifier ||
          targetModelId,
      },
      video: {
        ...chatConfig.video,
        modelIdentifier:
          options?.modelId ||
          chatConfig.video?.modelIdentifier ||
          targetModelId,
      },
      document: {
        ...chatConfig.document,
        modelIdentifier:
          options?.modelId ||
          chatConfig.document?.modelIdentifier ||
          targetModelId,
      },
    };

    return transcriptionRegistry.addTask(asset, overrideConfig);
  };

  /**
   * 获取转写状态
   */
  const getTranscriptionStatus = (asset: Asset) => {
    // 1. 优先检查正在运行的任务（内存状态最实时）
    const task = transcriptionStore.getTaskByAssetId(asset.id);
    if (task) {
      if (task.status === "error") return "error";
      if (task.status === "pending") return "pending";
      if (task.status === "cancelled") return "none";
      if (task.status === "completed" && task.resultPath) {
        // 只要任务已完成，就认为转写成功，避免因前端 asset 对象 metadata 未同步更新而误判
        return "success";
      }
      return "processing";
    }
    // 2. 检查传入资产对象的元数据
    return persistedTranscriptionStatus(asset);
  };
  const retryTranscription = (
    asset: Asset,
    options?: {
      modelId?: string;
      additionalPrompt?: string;
      enableRepetitionDetection?: boolean;
    }
  ) => {
    addTask(asset, options);
  };

  /**
   * 取消
   */
  const cancelTranscription = (assetId: string) => {
    transcriptionRegistry.cancelTask(assetId);
  };

  /**
   * 删除转写（物理删除衍生数据文件和 Catalog 中的记录）
   */
  const deleteTranscription = async (assetId: string) => {
    await invokeAsset("remove_asset_derived_data", {
      assetId,
      key: "transcription",
    });
    // 显式从 store 中移除任务，防止 completed 状态的任务残留导致 UI 误判
    const task = transcriptionStore.getTaskByAssetId(assetId);
    if (task) {
      transcriptionStore.removeTask(task.id);
    }
    cancelTranscription(assetId);
  };

  /**
   * 手动更新
   */
  const updateTranscriptionContent = async (asset: Asset, text: string) => {
    try {
      const derived = asset.metadata?.derived?.transcription;
      const provider = derived?.provider || "manual";
      await saveTranscriptionResult(asset.id, asset.path, text, provider);
    } catch (error) {
      errorHandler.handle(error, { userMessage: "更新转写内容失败" });
      throw error;
    }
  };

  /**
   * 获取转写文本
   */
  const getTranscriptionText = (asset: Asset) => {
    return transcriptionRegistry.getTranscriptionText(asset);
  };

  /**
   * 检查必要性 (业务逻辑：检查模型是否具备原生处理能力)
   */
  const getReferenceModel = (
    asset: Asset,
    modelId?: string,
    profileId?: string
  ) => {
    if (!modelId) {
      const agent = currentAgentId.value
        ? useAgentStore().getAgentById(currentAgentId.value)
        : null;
      const fullId = getTranscribeModelIdentifier(asset, agent);
      if (fullId) [profileId, modelId] = parseModelCombo(fullId);
    }
    return modelId
      ? useLlmProfiles()
          .getProfileById(profileId || "")
          ?.models.find((model) => model.id === modelId)
      : undefined;
  };
  const checkTranscriptionNecessity = (
    asset: Asset,
    modelId?: string,
    profileId?: string
  ) => {
    if (!settings.value.transcription.enabled) return false;
    return needsTranscription(
      asset,
      settings.value.transcription,
      getReferenceModel(asset, modelId, profileId)
    );
  };

  /**
   * 计算是否使用转写
   */
  const computeWillUseTranscription = (
    asset: Asset,
    modelId: string,
    profileId: string,
    messageDepth?: number
  ): boolean => {
    if (!settings.value.transcription.enabled) return false;
    const model = getReferenceModel(asset, modelId, profileId);
    return willUseTranscription(
      asset,
      settings.value.transcription,
      model,
      messageDepth,
      getTranscriptionStatus(asset)
    );
  };

  /**
   * 确保转写完成（发送前等待）
   */
  const ensureTranscriptions = async (
    assets: Asset[],
    modelId: string,
    profileId: string,
    forceAssetIds?: Set<string>
  ): Promise<Map<string, Asset>> => {
    const updatedAssets = new Map<string, Asset>();
    for (const asset of assets) {
      updatedAssets.set(asset.id, asset);
    }

    // 上下文预处理器会在多条路径中调用本方法；在这里防御性短路，
    // 避免关闭总开关后仍创建任务、等待在途任务或触发远程转写请求。
    if (!settings.value.transcription.enabled) return updatedAssets;

    const assetsToTranscribe = assets.filter((asset) => {
      const status = getTranscriptionStatus(asset);
      const hasActiveTask = status === "pending" || status === "processing";

      // 只要资产已经有正在运行的转写任务，就必须等待它结束。
      // 不能先用模型原生能力过滤：Vision/Audio 模型虽然可以直接接收原文件，
      // 但此时转写结果仍可能是当前消息需要注入的内容。
      if (hasActiveTask) return true;

      const isForced = forceAssetIds?.has(asset.id) ?? false;
      if (isForced) {
        return isSupportedTranscriptionType(asset);
      }
      return checkTranscriptionNecessity(asset, modelId, profileId);
    });

    if (assetsToTranscribe.length === 0) return updatedAssets;

    for (const asset of assetsToTranscribe) {
      const latestAsset = await assetManagerEngine.getAssetById(asset.id);
      const assetToCheck = latestAsset || asset;
      updatedAssets.set(asset.id, assetToCheck);

      const status = getTranscriptionStatus(assetToCheck);
      if (shouldAutoCreateTranscriptionTask(status)) {
        // 确定执行转写的模型
        const agentStore = useAgentStore();
        const currentAgent = currentAgentId.value
          ? agentStore.getAgentById(currentAgentId.value)
          : null;
        const transcribeModelId = getTranscribeModelIdentifier(
          assetToCheck,
          currentAgent
        );

        if (transcribeModelId) {
          logger.debug("发送前补齐转写任务", {
            assetId: asset.id,
            usingModel: transcribeModelId,
          });
          addTask(assetToCheck, { modelId: transcribeModelId });
        } else {
          logger.warn("需要转写但未找到可用模型，跳过任务创建", {
            assetId: asset.id,
          });
        }
      }
    }

    const timeoutMs = (settings.value.transcription.timeout || 120) * 1000;

    return new Promise((resolve, reject) => {
      let isSettled = false;
      const timeoutTimer = setTimeout(() => {
        if (isSettled) return;
        isSettled = true;
        clearInterval(checkInterval);
        reject(new Error("等待转写超时"));
      }, timeoutMs);

      const checkInterval = setInterval(async () => {
        if (isSettled) return;
        let allFinished = true;
        for (const asset of assetsToTranscribe) {
          const latestAsset = await assetManagerEngine.getAssetById(asset.id);
          const assetToCheck = latestAsset || asset;
          updatedAssets.set(asset.id, assetToCheck);
          const status = getTranscriptionStatus(assetToCheck);
          if (status === "pending" || status === "processing") {
            allFinished = false;
            break;
          }
        }
        if (allFinished) {
          isSettled = true;
          clearInterval(checkInterval);
          clearTimeout(timeoutTimer);
          resolve(updatedAssets);
        }
      }, 500);
    });
  };

  // 注意：不再在 Composable 顶层直接注册 onUnmounted，
  // 因为这个 Composable 经常在非组件上下文（如 resolveAttachmentContent）中被调用。
  // 监听器的清理应该由显式调用 init 的组件负责，或者采用全局单例模式不清理。

  return {
    tasks: computed(() => transcriptionStore.tasks),
    processingCount: computed(() => transcriptionStore.processingCount),
    init,
    markAsProcessed,
    handleAssetImport,
    addTask,
    retryTranscription,
    cancelTranscription,
    deleteTranscription,
    updateTranscriptionContent,
    getTranscriptionStatus,
    getTranscriptionText,
    checkTranscriptionNecessity,
    computeWillUseTranscription,
    ensureTranscriptions,
  };
}
