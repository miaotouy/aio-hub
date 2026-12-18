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

import {
  imageTransparency,
  applyAlphaFormat,
} from "@/shared/image-transparency";
import type { SheetPlan } from "@/shared/sticker-sheet-plan";
import { snapshot, assembleSheet } from "../utils/sheetPlan";
import { getMessageText } from "../../../shared/chat/content";
import { galleryAssets } from "@/services/backend-assets-client";
import { computed, ref } from "vue";
import { v4 as uuidv4 } from "uuid";
import { findLastIndex } from "lodash-es";
import { fetch as tauriFetch } from "@/platform/native/http";
import { getHostCapability } from "@/platform/core/capabilities";
import { fetchDesktopLlm } from "@/platform/modules/llm-http";
import {
  getMediaTaskRuntimeSettings,
  setMediaTaskRuntimeSettingsListener,
  useMediaTaskManager,
} from "./useMediaTaskManager";
import { useLlmRequest } from "@/composables/useLlmRequest";
import { useAssetManager } from "@/composables/useAssetManager";
import { useLlmProfiles } from "@/composables/useLlmProfiles";
import { useAppSettingsStore } from "@/stores/appSettingsStore";
import { useMediaGenParamRules } from "./useMediaGenParamRules";
import { convertArrayBufferToBase64 } from "@/utils/base64";
import { getImageDimensions, resizeImage } from "@/utils/imageProcessor";
import { DEFAULT_MEDIA_TIMEOUT, fetchWithTimeout } from "@/llm-apis/common";
import { createModuleLogger } from "@/utils/logger";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { useUserProfileStore } from "@/tools/llm-chat/stores/userProfileStore";
import {
  DEFAULT_MEDIA_ASSET_DOWNLOAD_TIMEOUT,
  normalizeMediaAssetDownloadTimeout,
} from "../config";
import {
  inferMediaAttachmentType,
  stripAudioDataUrl,
} from "./mediaAttachmentUtils";
import type {
  MediaMetadataWriteSettings,
  MediaTask,
  MediaTaskType,
  MediaMessage,
} from "../types";
import type {
  MediaGenerationOptions,
  LlmResponse,
  MediaProgressUpdate,
  LlmMessage,
  LlmMessageContent,
} from "@/llm-apis/common";
import type { LlmModelInfo, LlmProfile } from "@/types/llm-profiles";
import type { Asset } from "@/types/asset-management";
import { downloadGeneratedMedia } from "../services/downloadGeneratedMedia";
import { storeGeneratedMedia } from "../services/storeGeneratedMedia";
import {
  isRemoteMediaUrl,
  MediaAssetImportError,
  type MediaAssetOutput,
  type MediaAssetResult,
} from "../../../shared/runtime/media-generation";

const logger = createModuleLogger("media-generator/manager");
const errorHandler = createModuleErrorHandler("media-generator/manager");

type MediaGenerationConfig = {
  timeout?: number;
  maxRetries?: number;
  autoIncludeLastResult?: boolean;
  metadataWrite?: MediaMetadataWriteSettings;
  maxConcurrentTasks?: number;
  autoCleanCompleted?: boolean;
  assetDownloadTimeout?: number;
};

type GenerationJob = {
  task: MediaTask;
  taskManager: ReturnType<typeof useMediaTaskManager>;
  run: () => Promise<void>;
  resolve: () => void;
  reject: (error: unknown) => void;
};

// 浏览器回退使用本地队列。桌面端直接向后台提交，模块状态只用于投影与取消。
const queuedJobs: GenerationJob[] = [];
const runningTaskIds = new Set<string>();
const activeTaskCount = ref(0);
const activeAbortControllers = new Map<string, AbortController>();

const pumpGenerationQueue = () => {
  const { maxConcurrentTasks } = getMediaTaskRuntimeSettings();
  while (runningTaskIds.size < maxConcurrentTasks && queuedJobs.length > 0) {
    const job = queuedJobs.shift()!;
    const currentTask = job.taskManager.getTask(job.task.id);

    if (!currentTask || currentTask.status === "cancelled") {
      job.resolve();
      continue;
    }

    runningTaskIds.add(job.task.id);
    void job
      .run()
      .then(job.resolve, job.reject)
      .finally(() => {
        runningTaskIds.delete(job.task.id);
        pumpGenerationQueue();
      });
  }
};

const cancelQueuedTask = (
  taskId: string,
  taskManager: ReturnType<typeof useMediaTaskManager>,
  shouldPump = true
) => {
  const index = queuedJobs.findIndex((job) => job.task.id === taskId);
  if (index === -1) return false;
  const [job] = queuedJobs.splice(index, 1);
  taskManager.updateTaskStatus(taskId, "cancelled", {
    statusText: "任务已取消",
    error: "用户取消了排队任务",
  });
  job.resolve();
  if (shouldPump) pumpGenerationQueue();
  return true;
};

setMediaTaskRuntimeSettingsListener(pumpGenerationQueue);

export function useMediaGenerationManager() {
  const taskManager = useMediaTaskManager();
  const userProfileStore = useUserProfileStore();
  const { sendRequest } = useLlmRequest();
  const { importAssetFromBytes, getAssetBinary } = useAssetManager();
  const { profiles: allProfiles } = useLlmProfiles();
  const {
    getModelParamRules,
    sanitizeParams,
    usesAspectRatioMode,
    buildXaiSizeParams,
  } = useMediaGenParamRules();
  const isGenerating = computed(() => activeTaskCount.value > 0);

  const buildAssetOutput = (
    task: MediaTask,
    config?: MediaGenerationConfig
  ): MediaAssetOutput => {
    const downloadTimeout = normalizeMediaAssetDownloadTimeout(
      config?.assetDownloadTimeout
    );
    const profile = userProfileStore.globalProfile;
    const writeTags = config?.metadataWrite;
    return {
      taskId: task.id,
      type: task.type,
      ...(task.input.sheetPlan
        ? {
            sheetPlan: task.input.sheetPlan,
            editablePrompt: task.input.editablePrompt,
          }
        : {}),
      downloadTimeout,
      ...(writeTags?.enabled
        ? {
            tags: {
              author: writeTags.includeUserAsAuthor
                ? profile?.displayName?.trim() || profile?.name?.trim()
                : undefined,
              includePromptComment: writeTags.includePromptComment,
              includeModelInfo: writeTags.includeModelInfo,
            },
          }
        : {}),
    };
  };

  const importInWorkbench = (
    task: MediaTask,
    output: MediaAssetOutput,
    response: LlmResponse,
    signal: AbortSignal
  ) => {
    const proxy = getHostCapability("backgroundJsRuntime").available
      ? {
          ...(useAppSettingsStore().settings.proxy ?? {
            mode: "system" as const,
          }),
        }
      : undefined;
    return storeGeneratedMedia(
      { ...task.input, output },
      response,
      {
        download: (url, signal) =>
          proxy
            ? downloadGeneratedMedia(url, signal, proxy, fetchDesktopLlm)
            : fetchAsArrayBuffer(url, signal, output.downloadTimeout),
        importBytes: importAssetFromBytes,
        writeDerived: persistDerivedData,
        logger,
      },
      signal
    );
  };

  const completeTask = (taskId: string, result: MediaAssetResult) =>
    taskManager.updateTaskStatus(taskId, "completed", {
      statusText: "生成完成",
      progress: 100,
      error: undefined,
      mediaAssetRetry: undefined,
      resultAssetIds: result.assetIds,
      resultAssets: result.assets,
      resultAssetId: result.assetIds[0],
      resultAsset: result.assets[0],
    });

  const retryAssetImport = async (
    taskId: string,
    config?: MediaGenerationConfig
  ) => {
    const task = taskManager.getTask(taskId);
    const source = task?.mediaAssetRetry;
    if (
      task?.status !== "error" ||
      !source ||
      activeAbortControllers.has(taskId)
    )
      return;
    const controller = new AbortController();
    activeAbortControllers.set(taskId, controller);
    activeTaskCount.value++;
    taskManager.updateTaskStatus(taskId, "processing", {
      statusText: "正在重试入库…",
      progress: 90,
      error: undefined,
    });
    try {
      const output = buildAssetOutput(task, config);
      const result = await importInWorkbench(
        task,
        output,
        {
          content: "",
          ...source,
          images: source.images.filter((item) => isRemoteMediaUrl(item.url)),
          videos: source.videos.filter((item) => isRemoteMediaUrl(item.url)),
          audios: source.audios.filter((item) => isRemoteMediaUrl(item.url)),
        },
        controller.signal
      );
      controller.signal.throwIfAborted();
      completeTask(taskId, result);
    } catch (error) {
      taskManager.updateTaskStatus(taskId, "error", {
        statusText: "入库失败",
        error: controller.signal.aborted
          ? "已取消入库"
          : error instanceof Error
            ? error.message
            : "媒体入库失败",
      });
    } finally {
      activeAbortControllers.delete(taskId);
      activeTaskCount.value--;
    }
  };

  const resolveModelSelection = (
    profileId: string | undefined,
    modelId: string | undefined
  ): { profile?: LlmProfile; model?: LlmModelInfo } => {
    const profile = allProfiles.value.find((p) => p.id === profileId);
    const model = profile?.models.find((m) => m.id === modelId);
    return { profile, model };
  };

  const supportsConversationalGeneration = (
    profile: LlmProfile | undefined,
    model: LlmModelInfo | undefined
  ): boolean => {
    return (
      profile?.type === "openai-responses" ||
      model?.capabilities?.preferChat === true
    );
  };

  const supportsReferenceInput = (
    task: MediaTask,
    model: LlmModelInfo | undefined
  ): boolean => {
    if (task.type !== "image" && task.type !== "video") return false;
    return (
      model?.capabilities?.vision === true ||
      model?.capabilities?.imageGeneration === true ||
      model?.capabilities?.videoGeneration === true ||
      model?.capabilities?.iterativeRefinement === true
    );
  };

  const getMessageResultAssets = (message: MediaMessage): Asset[] => {
    const taskId =
      message.metadata?.taskId ||
      message.metadata?.taskSnapshot?.id ||
      message.id;
    const liveTask = taskId ? taskManager.getTask(taskId) : undefined;
    const snapshot = message.metadata?.taskSnapshot;

    const assets = liveTask?.resultAssets?.length
      ? liveTask.resultAssets
      : liveTask?.resultAsset
        ? [liveTask.resultAsset]
        : snapshot?.resultAssets?.length
          ? snapshot.resultAssets
          : snapshot?.resultAsset
            ? [snapshot.resultAsset]
            : [];

    return dedupeAssets(assets);
  };

  const dedupeAssets = <T extends { id?: string; path?: string; url?: string }>(
    assets: T[]
  ): T[] => {
    const seen = new Set<string>();
    return assets.filter((asset) => {
      const key =
        asset.id ||
        asset.path ||
        asset.url ||
        JSON.stringify(asset).slice(0, 80);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  };

  const getMessageVisualAssets = (message: MediaMessage): Asset[] => {
    const assets = [...(message.attachments || [])];
    if (message.role === "assistant") {
      assets.push(...getMessageResultAssets(message));
    }
    return dedupeAssets(assets).filter((asset) =>
      asset.mimeType?.startsWith("image/")
    );
  };

  const collectSingleTurnReferenceAssets = (
    contextMessages: MediaMessage[],
    task: MediaTask
  ): Asset[] => {
    const { model } = resolveModelSelection(
      task.input.profileId,
      task.input.modelId
    );
    if (!supportsReferenceInput(task, model)) return [];

    const isManualContext =
      task.input.contextMessageIds && task.input.contextMessageIds.length > 0;

    if (isManualContext) {
      return dedupeAssets(
        contextMessages
          .filter((m) => task.input.contextMessageIds?.includes(m.id))
          .flatMap((m) => getMessageVisualAssets(m))
      );
    }

    // 如果用户关闭了参考上一轮，绝对不自动带入
    if (!task.input.includeContext) return [];

    const lastUserIndex = findLastIndex(
      contextMessages,
      (m: MediaMessage) => m.role === "user"
    );
    if (lastUserIndex <= 0) return [];

    const prevAssistant = contextMessages[lastUserIndex - 1];
    if (prevAssistant?.role !== "assistant") return [];
    return getMessageResultAssets(prevAssistant).filter((asset) =>
      asset.mimeType?.startsWith("image/")
    );
  };

  const assetToInputAttachment = (
    asset: Asset
  ): NonNullable<MediaGenerationOptions["inputAttachments"]>[number] | null => {
    if (
      asset.type !== "image" &&
      asset.type !== "video" &&
      asset.type !== "audio"
    ) {
      return null;
    }
    return {
      id: asset.id,
      name: asset.name,
      path: asset.path,
      mimeType: asset.mimeType,
      size: asset.size,
      type: asset.type,
      role: "reference",
    };
  };

  const mergeInputAttachments = (
    base: MediaGenerationOptions["inputAttachments"] | undefined,
    additions: MediaGenerationOptions["inputAttachments"] | undefined
  ): MediaGenerationOptions["inputAttachments"] | undefined => {
    const merged = [...(base || []), ...(additions || [])];
    if (merged.length === 0) return undefined;
    return dedupeAssets(merged);
  };

  const assetToImageContent = async (
    asset: Asset
  ): Promise<LlmMessageContent | null> => {
    if (!asset.mimeType?.startsWith("image/")) return null;
    if (asset.inlineData?.base64) {
      return {
        type: "image",
        imageBase64: `data:${asset.inlineData.mimeType || asset.mimeType};base64,${
          asset.inlineData.base64
        }`,
      };
    }
    if (!asset.path) return null;

    try {
      const buffer = await getAssetBinary(asset.path);
      const base64 = await convertArrayBufferToBase64(buffer);
      return {
        type: "image",
        imageBase64: `data:${asset.mimeType || "image/png"};base64,${base64}`,
      };
    } catch (error) {
      logger.warn("构造多轮上下文图片失败", {
        assetId: asset.id,
        error: String(error),
      });
      return null;
    }
  };

  const buildLlmMessagesFromContext = async (
    context: MediaMessage[]
  ): Promise<LlmMessage[]> => {
    return Promise.all(
      context.map(async (m) => {
        const contentParts: LlmMessageContent[] = [];
        if (m.content) {
          contentParts.push({ type: "text", text: getMessageText(m) });
        }

        const imageParts = await Promise.all(
          getMessageVisualAssets(m).map((asset) => assetToImageContent(asset))
        );
        contentParts.push(
          ...(imageParts.filter(Boolean) as LlmMessageContent[])
        );

        return {
          role: m.role === "assistant" ? "assistant" : "user",
          content:
            contentParts.length === 1 && contentParts[0].type === "text"
              ? contentParts[0].text
              : contentParts,
        };
      })
    );
  };

  const buildPromptMessage = (
    prompt: string,
    attachments?: MediaGenerationOptions["inputAttachments"]
  ): LlmMessage => {
    const contentParts: LlmMessageContent[] = [];
    if (prompt) {
      contentParts.push({ type: "text", text: prompt });
    }

    attachments?.forEach((attachment) => {
      if (attachment.type !== "image" || !attachment.b64) return;
      contentParts.push({
        type: "image",
        imageBase64: attachment.b64,
      });
    });

    return {
      role: "user",
      content:
        contentParts.length === 1 && contentParts[0].type === "text"
          ? contentParts[0].text
          : contentParts.length > 0
            ? contentParts
            : prompt,
    };
  };

  /**
   * 中止特定任务
   */
  const abortTask = (taskId: string) => {
    if (cancelQueuedTask(taskId, taskManager)) {
      logger.info("取消了排队中的生成任务", { taskId });
      return;
    }

    const controller = activeAbortControllers.get(taskId);
    if (controller) {
      // 不要在这里删除 controller；由 executeGeneration 的 finally 统一回收，
      // 这样 AbortError 一定能把任务状态落为 cancelled 并唤醒队列。
      controller.abort();
      logger.info("中止了生成任务", { taskId });
    }
  };

  /**
   * 中止所有任务（包括尚未启动的排队任务）
   */
  const abortAll = () => {
    const queuedTaskIds = queuedJobs.map((job) => job.task.id);
    queuedTaskIds.forEach((taskId) =>
      cancelQueuedTask(taskId, taskManager, false)
    );
    pumpGenerationQueue();

    for (const [taskId, controller] of activeAbortControllers.entries()) {
      controller.abort();
      logger.info("中止了生成任务(批量)", { taskId });
    }
    if (queuedTaskIds.length > 0 || activeAbortControllers.size > 0) {
      logger.info("用户中止了所有生成任务");
    }
  };

  /**
   * 中止生成 (兼容旧接口，中止最近一个或全部)
   */
  const abort = () => {
    abortAll();
  };

  /**
   * 应用上下文规则（裁剪逻辑）
   */
  const applyContextRules = (
    contextMessages: MediaMessage[],
    task: MediaTask
  ): MediaMessage[] => {
    let finalContext = [...contextMessages];
    const shouldIncludeContext = task.input.includeContext;
    const isManualContext =
      task.input.contextMessageIds && task.input.contextMessageIds.length > 0;

    if (isManualContext) {
      finalContext = finalContext.filter((m) =>
        task.input.contextMessageIds?.includes(m.id)
      );
    } else if (!shouldIncludeContext) {
      const lastUserIndex = findLastIndex(
        finalContext,
        (m: MediaMessage) => m.role === "user"
      );
      if (lastUserIndex !== -1) {
        finalContext = [finalContext[lastUserIndex]];
      }
    }
    return finalContext;
  };

  /**
   * 执行媒体生成任务 (核心逻辑)
   * @param task 要执行的任务
   * @param contextMessages 可选的上下文消息列表 (会话模式传入)
   * @param config 可选的请求配置 (超时、重试等)
   */
  const runGeneration = async (
    task: MediaTask,
    contextMessages?: MediaMessage[],
    config?: MediaGenerationConfig
  ) => {
    const taskId = task.id;
    const options = task.input.params as any;

    const controller = new AbortController();
    activeAbortControllers.set(taskId, controller);
    activeTaskCount.value++;

    try {
      if (
        task.input.params.inputAttachments &&
        (task.input.params.inputAttachments as any[]).length > 0
      ) {
        taskManager.updateTaskStatus(taskId, "processing", {
          statusText: "正在处理附件...",
        });
      } else {
        taskManager.updateTaskStatus(taskId, "processing", {
          statusText: "正在准备生成...",
        });
      }

      // 构造多轮会话上下文
      const requestTimeout = config?.timeout ?? DEFAULT_MEDIA_TIMEOUT;
      const maxRetries = config?.maxRetries ?? 0;
      const { profile: selectedProfile, model: selectedModel } =
        resolveModelSelection(task.input.profileId, task.input.modelId);
      validateMiniMaxTwoStepCover(selectedProfile, task.input.params);
      const canUseConversationContext = supportsConversationalGeneration(
        selectedProfile,
        selectedModel
      );

      let filteredContext: MediaMessage[] = [];
      let finalContext: MediaMessage[] = [];
      if (contextMessages && contextMessages.length > 0) {
        filteredContext = contextMessages.filter(
          (m: MediaMessage) => m.id !== taskId && m.role !== "system"
        );

        if (canUseConversationContext) {
          finalContext = applyContextRules(filteredContext, task);
        } else if (task.input.includeContext) {
          logger.debug("当前生成端点不支持多轮上下文，已降级为单轮请求", {
            profileType: selectedProfile?.type,
            modelId: selectedModel?.id,
          });
        }
      }

      const singleTurnReferenceAttachments = canUseConversationContext
        ? undefined
        : (collectSingleTurnReferenceAssets(filteredContext, task)
            .map((asset) => assetToInputAttachment(asset))
            .filter(Boolean) as MediaGenerationOptions["inputAttachments"]);

      // 处理参考图：将本地 Asset (含 path) 转换为 Base64
      let processedAttachments = mergeInputAttachments(
        task.input.params.inputAttachments,
        singleTurnReferenceAttachments
      );
      if (processedAttachments && (processedAttachments as any[]).length > 0) {
        const maxDim = selectedModel?.capabilities?.maxImageDimension;

        processedAttachments = await Promise.all(
          (processedAttachments as any[]).map(async (att: any) => {
            if (att.path && !att.b64) {
              try {
                let buffer = await getAssetBinary(att.path);
                const attachmentType = inferMediaAttachmentType(att);

                if (attachmentType === "audio") {
                  const base64 = await convertArrayBufferToBase64(buffer);
                  return {
                    ...att,
                    path: undefined,
                    b64: base64,
                  };
                }

                // 模型安全约束缩放
                if (maxDim && maxDim > 0) {
                  try {
                    const dims = await getImageDimensions(buffer);
                    if (dims.width > maxDim || dims.height > maxDim) {
                      buffer = await resizeImage(buffer, {
                        maxWidth: maxDim,
                        maxHeight: maxDim,
                      });
                      logger.debug("媒体生成参考图已缩放", {
                        assetId: att.id,
                        maxDim,
                      });
                    }
                  } catch (e) {
                    logger.warn("参考图缩放失败", e);
                  }
                }

                const base64 = await convertArrayBufferToBase64(buffer);
                const mimeType = att.mimeType || "image/png";
                return {
                  ...att,
                  path: undefined,
                  type: attachmentType,
                  b64: `data:${mimeType};base64,${base64}`,
                };
              } catch (e) {
                logger.error("读取参考附件失败", e, { path: att.path });
                return att;
              }
            }
            return att;
          })
        );
      }

      const minimaxAudioBase64 = extractMinimaxCoverAudioBase64(
        selectedProfile,
        finalMusicMode(task.input.params),
        task.input.params,
        processedAttachments
      );

      let finalOptions = {
        timeout: requestTimeout,
        maxRetries: maxRetries,
        ...options,
        inputAttachments: processedAttachments,
        ...(minimaxAudioBase64 ? { audio_base64: minimaxAudioBase64 } : {}),
        prompt: task.input.params.prompt, // 使用 task 中的 prompt
      };

      if (
        (finalOptions as any).duration !== undefined &&
        (finalOptions as any).durationSeconds === undefined
      ) {
        (finalOptions as any).durationSeconds = Number(
          (finalOptions as any).duration
        );
      }
      if (
        (finalOptions as any).cfgScale !== undefined &&
        (finalOptions as any).guidanceScale === undefined
      ) {
        (finalOptions as any).guidanceScale = Number(
          (finalOptions as any).cfgScale
        );
      }
      if (
        (finalOptions as any).steps !== undefined &&
        (finalOptions as any).numInferenceSteps === undefined
      ) {
        (finalOptions as any).numInferenceSteps = Number(
          (finalOptions as any).steps
        );
      }

      // 应用参数规则清洁
      const rules = getModelParamRules(selectedModel);
      if (rules) {
        if (usesAspectRatioMode(rules)) {
          const ext = finalOptions as any;
          const xaiParams = buildXaiSizeParams(
            ext.aspectRatio || rules.aspectRatioMode?.defaultRatio || "1:1",
            ext.resolution || rules.aspectRatioMode?.defaultResolution
          );
          finalOptions = { ...finalOptions, ...xaiParams };
          delete (finalOptions as any).size;
        }
        finalOptions = sanitizeParams(finalOptions, rules) as any;
      }

      if (canUseConversationContext) {
        const messages =
          finalContext.length > 0
            ? await buildLlmMessagesFromContext(finalContext)
            : [
                buildPromptMessage(
                  task.input.params.prompt,
                  processedAttachments
                ),
              ];

        finalOptions = {
          ...finalOptions,
          messages: messages as any,
        };
      }

      if (selectedProfile?.type === "openai-responses") {
        (finalOptions as any).onPartialImage = (
          base64: string,
          index: number
        ) => {
          const currentTask = taskManager.getTask(taskId);
          const previews = [...(currentTask?.previewUrls || [])];
          previews[index] = base64;
          taskManager.updateTaskStatus(taskId, "processing", {
            statusText: `正在生成预览图 ${index + 1}...`,
            previewUrls: previews,
          });
        };
      }

      // 投影后台排队和供应商轮询进度。
      let lastReportedProgress = 30;
      (finalOptions as any).onMediaProgress = (update: MediaProgressUpdate) => {
        if (controller.signal.aborted) return;
        if (update.status === "queued") {
          taskManager.updateTaskStatus(taskId, "pending", {
            statusText: update.statusText || "等待生成…",
            progress: 0,
          });
          return;
        }
        const progress =
          typeof update.progress === "number"
            ? Math.max(lastReportedProgress, Math.min(89, update.progress))
            : Math.min(88, lastReportedProgress + 1);
        lastReportedProgress = progress;
        taskManager.updateTaskStatus(taskId, "processing", {
          statusText: update.statusText || "上游生成中...",
          progress,
        });
      };

      if (getHostCapability("backgroundJsRuntime").available) {
        taskManager.updateTaskStatus(taskId, "pending", {
          statusText: "等待生成…",
          progress: 0,
        });
      } else {
        taskManager.updateTaskStatus(taskId, "processing", {
          statusText: "正在生成中...",
          progress: 30,
        });
      }

      const output = buildAssetOutput(task, config);
      const response = await sendRequest(
        {
          ...finalOptions,
          inspectorContext: {
            toolName: "media-generator",
            sessionId: taskId,
            purpose: `media-gen:${task.type}`,
          },
          signal: controller.signal,
        },
        output
      );

      if (!response.generatedAssets) {
        taskManager.updateTaskStatus(taskId, "processing", {
          statusText: "正在入库资产...",
          progress: 90,
        });
      }
      const result =
        response.generatedAssets ??
        (await importInWorkbench(task, output, response, controller.signal));
      controller.signal.throwIfAborted();
      completeTask(taskId, result);
    } catch (error: any) {
      if (error.name === "AbortError") {
        taskManager.updateTaskStatus(taskId, "cancelled", {
          error: "已中止",
          statusText: "任务已取消",
        });
        return;
      }
      taskManager.updateTaskStatus(taskId, "error", {
        error: error.message || String(error),
        statusText:
          error instanceof MediaAssetImportError ? "入库失败" : "生成失败",
        mediaAssetRetry:
          error instanceof MediaAssetImportError
            ? error.mediaAssetRetry
            : undefined,
      });
      errorHandler.handle(error, {
        userMessage: "媒体生成失败",
        showToUser: false,
      });
    } finally {
      activeAbortControllers.delete(taskId);
      activeTaskCount.value--;
    }
  };

  /**
   * 桌面端立即准备并提交任务；浏览器在本地槽位空闲时启动。
   */
  const executeGeneration = (
    task: MediaTask,
    contextMessages?: MediaMessage[],
    config?: MediaGenerationConfig
  ): Promise<void> => {
    if (
      config?.maxConcurrentTasks !== undefined ||
      config?.autoCleanCompleted !== undefined
    ) {
      taskManager.configureRuntimeSettings({
        maxConcurrentTasks: config.maxConcurrentTasks,
        autoCleanCompleted: config.autoCleanCompleted,
      });
    }

    if (
      activeAbortControllers.has(task.id) ||
      runningTaskIds.has(task.id) ||
      queuedJobs.some((job) => job.task.id === task.id)
    ) {
      return Promise.resolve();
    }

    if (getHostCapability("backgroundJsRuntime").available)
      return runGeneration(task, contextMessages, config);

    return new Promise<void>((resolve, reject) => {
      queuedJobs.push({
        task,
        taskManager,
        run: () => runGeneration(task, contextMessages, config),
        resolve,
        reject,
      });
      taskManager.updateTaskStatus(task.id, "pending", {
        statusText: "等待并发槽位...",
      });
      pumpGenerationQueue();
    });
  };

  /**
   * 构造任务对象 (纯函数，无副作用)
   */
  const buildTask = (
    options: MediaGenerationOptions & {
      sheetPlan?: SheetPlan;
      contextMessageIds?: string[];
      includeContext?: boolean;
    },
    type: MediaTaskType
  ): MediaTask => {
    const taskId = uuidv4();
    const { profile, model } = resolveModelSelection(
      options.profileId,
      options.modelId
    );
    const shouldIncludeContext =
      options.includeContext ??
      model?.capabilities?.iterativeRefinement ??
      supportsConversationalGeneration(profile, model);

    const { sheetPlan, ...request } = options;
    const plan =
      type === "image" && sheetPlan ? snapshot(sheetPlan) : undefined;
    const rules = plan ? getModelParamRules(model) : undefined;
    const transparency = imageTransparency(rules);
    if (plan && transparency === "native") plan.background = "transparent";
    const editablePrompt = options.prompt ?? "";
    const finalPrompt = plan
      ? assembleSheet(editablePrompt, plan)
      : editablePrompt;
    const params: Record<string, any> = {
      ...request,
      ...options.params,
      prompt: finalPrompt,
    };
    if (plan?.background === "transparent") {
      if (
        !rules ||
        transparency === "unknown" ||
        transparency === "unsupported"
      )
        throw Error("当前模型不支持透明背景，请改选纯色底");
      if (transparency === "parameter") params.background = "transparent";
      else if (
        transparency === "prompt" &&
        rules.background?.supported &&
        rules.background.options?.some((o) => o.value === "auto")
      )
        params.background = "auto";
      else delete params.background;
      applyAlphaFormat(params, rules);
    } else if (plan && params.background === "transparent")
      delete params.background;

    return {
      id: taskId,
      type,
      status: "pending",
      input: {
        prompt: finalPrompt,
        ...(plan ? { sheetPlan: plan, editablePrompt } : {}),
        negativePrompt: options.negativePrompt,
        modelId: options.modelId,
        profileId: options.profileId,
        params,
        referenceAssetIds: (options.inputAttachments as any[])
          ?.map((a) => a.path || a.url)
          .filter(Boolean) as string[],
        contextMessageIds: options.contextMessageIds,
        includeContext: shouldIncludeContext,
      },
      progress: 0,
      createdAt: Date.now(),
    };
  };

  /**
   * 直接通过 Task 启动生成 (重试/外部调用专用)
   */
  const startGenerationWithTask = async (
    task: MediaTask,
    contextMessages?: MediaMessage[],
    config?: MediaGenerationConfig
  ) => {
    await executeGeneration(task, contextMessages, config);
  };

  // 回退路径也交由资产目录在覆盖前合并历次提示词。
  async function persistDerivedData(asset: Asset, metadata: object) {
    try {
      await galleryAssets.saveGeneration(asset.id, metadata);
    } catch (e) {
      logger.warn("持久化衍生数据失败", e);
    }
  }

  function finalMusicMode(params: Record<string, any>): string {
    const modelId = String(params.modelId || "");
    if (modelId.startsWith("music-cover")) return "cover";
    if (params.minimax_music_mode === "instrumental") return "instrumental";
    if (params.minimax_music_mode === "song") return "song";
    if (params.is_instrumental) return "instrumental";
    return "song";
  }

  function extractMinimaxCoverAudioBase64(
    profile: LlmProfile | undefined,
    musicMode: string,
    params: Record<string, any>,
    attachments: any[] | undefined
  ): string | undefined {
    if (profile?.type !== "minimax-music" || musicMode !== "cover") {
      return undefined;
    }
    if (params.cover_reference_mode === "feature") {
      return undefined;
    }

    const audioAttachments = (attachments || []).filter(
      (att) => inferMediaAttachmentType(att) === "audio"
    );
    if (audioAttachments.length > 1) {
      throw new Error("MiniMax 翻唱一次只支持一个参考音频附件");
    }

    const audio = audioAttachments[0];
    if (!audio?.b64) return undefined;
    return stripAudioDataUrl(String(audio.b64));
  }

  function validateMiniMaxTwoStepCover(
    profile: LlmProfile | undefined,
    params: Record<string, any>
  ): void {
    if (
      profile?.type !== "minimax-music" ||
      finalMusicMode(params) !== "cover" ||
      params.cover_workflow !== "two_step"
    ) {
      return;
    }

    if (!params.cover_feature_id) {
      throw new Error("两步翻唱需要先预处理参考音频");
    }
    if (!String(params.lyrics || "").trim()) {
      throw new Error("两步翻唱需要保留或填写歌词");
    }
    if (isMinimaxCoverPreprocessExpired(params.cover_preprocess_result)) {
      throw new Error("预处理结果已过期，请重新预处理参考音频");
    }
    params.cover_reference_mode = "feature";
  }

  function isMinimaxCoverPreprocessExpired(result: any): boolean {
    if (!result?.expiresAt) return true;
    return Date.now() > new Date(result.expiresAt).getTime();
  }

  /**
   * 将 URL 转换为 ArrayBuffer
   */
  async function fetchAsArrayBuffer(
    url: string,
    signal?: AbortSignal,
    downloadTimeout = DEFAULT_MEDIA_ASSET_DOWNLOAD_TIMEOUT
  ): Promise<ArrayBuffer> {
    // 处理内嵌的 Data URL（兜底，避免 CSP 拦截）
    // 处理 tauri 协议或本地路径
    if (
      url.startsWith("appdata://") ||
      url.startsWith("file://") ||
      url.startsWith("/")
    ) {
      const { convertFileSrc } = await import("@/platform/native/core");
      const response = await fetch(convertFileSrc(url), { signal });
      if (!response.ok) {
        throw new Error(
          `读取本地媒体失败：${response.status} ${response.statusText}`
        );
      }
      return await readBodyWithWatchdog(
        response.arrayBuffer(),
        downloadTimeout,
        url
      );
    }

    const remoteUrl = normalizeRemoteMediaUrl(url);
    const timeoutController = new AbortController();
    const timeoutId = setTimeout(
      () => timeoutController.abort(),
      downloadTimeout
    );
    const forwardAbort = () => {
      timeoutController.abort(signal?.reason);
    };
    signal?.addEventListener("abort", forwardAbort, { once: true });

    try {
      let response: Response;
      try {
        // 处理远程 URL。走 Tauri HTTP 插件，绕开 WebView CORS 限制。
        response = await tauriFetch(remoteUrl, {
          method: "GET",
          connectTimeout: 30000,
          signal: timeoutController.signal,
        });
      } catch (error) {
        if (signal?.aborted) {
          throw signal.reason || new DOMException("Aborted", "AbortError");
        }
        if (timeoutController.signal.aborted) {
          throw createMediaDownloadTimeoutError(remoteUrl, downloadTimeout);
        }

        logger.warn("Tauri HTTP 下载远程媒体失败，改用代理下载", {
          error: String(error),
          url: summarizeUrlForLog(remoteUrl),
        });
        response = await fetchWithTimeout(
          remoteUrl,
          {
            method: "GET",
            headers: { Accept: "*/*" },
            forceProxy: true,
            http1Only: true,
          },
          downloadTimeout,
          timeoutController.signal
        );
      }

      if (!response.ok) {
        throw new Error(
          `下载远程媒体失败：${response.status} ${response.statusText}`
        );
      }
      // connectTimeout 只覆盖连接阶段，body 读取需要独立的 watchdog 保护，
      // 防止底层插件协议异常导致 arrayBuffer() 永久挂起、任务卡在入库状态。
      return await readBodyWithWatchdog(
        response.arrayBuffer(),
        downloadTimeout,
        remoteUrl
      );
    } catch (error) {
      if (signal?.aborted) {
        throw signal.reason || new DOMException("Aborted", "AbortError");
      }
      if (timeoutController.signal.aborted) {
        throw createMediaDownloadTimeoutError(remoteUrl, downloadTimeout);
      }
      throw error;
    } finally {
      clearTimeout(timeoutId);
      signal?.removeEventListener("abort", forwardAbort);
    }
  }

  return {
    isGenerating,
    activeTaskCount: computed(() => activeTaskCount.value),
    buildTask,
    executeGeneration,
    retryAssetImport,
    startGenerationWithTask,
    abort,
    abortTask,
    abortAll,
  };
}

function normalizeRemoteMediaUrl(url: string): string {
  try {
    return new URL(url).toString();
  } catch {
    return encodeURI(url);
  }
}

function createMediaDownloadTimeoutError(
  url: string,
  downloadTimeout: number
): Error {
  const error = new Error(
    `下载远程媒体超时（${downloadTimeout / 1000} 秒）：${summarizeUrlForLog(url)}`
  );
  error.name = "MediaDownloadTimeoutError";
  return error;
}

/**
 * 通用 watchdog：为可能永不 settle 的 promise 强制附加超时 reject。
 */
async function raceWithTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  createTimeoutError: () => Error
): Promise<T> {
  let watchdogId: ReturnType<typeof setTimeout> | undefined;
  const watchdog = new Promise<never>((_, reject) => {
    watchdogId = setTimeout(() => reject(createTimeoutError()), timeoutMs);
  });
  // 超时后原 promise 的 rejection 无人接收，挂影子 catch 避免 unhandledrejection
  promise.catch(() => {});
  try {
    return await Promise.race([promise, watchdog]);
  } finally {
    if (watchdogId !== undefined) {
      clearTimeout(watchdogId);
    }
  }
}

/**
 * 为响应 body 读取增加独立 watchdog：
 * 底层 HTTP 插件的 connectTimeout 只覆盖连接阶段，若 body 阶段
 * 因插件版本协议错配或流异常而永久挂起，这里强制 reject，
 * 让任务状态机落到 error 而不是卡在「正在入库资产」。
 */
async function readBodyWithWatchdog<T>(
  bodyPromise: Promise<T>,
  downloadTimeout: number,
  url: string
): Promise<T> {
  return raceWithTimeout(bodyPromise, downloadTimeout, () =>
    createMediaDownloadTimeoutError(url, downloadTimeout)
  );
}

function summarizeUrlForLog(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return url.slice(0, 120);
  }
}
