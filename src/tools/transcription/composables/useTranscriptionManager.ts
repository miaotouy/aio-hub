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
import { assetManagerEngine } from "@/composables/useAssetManager";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import type { Asset } from "@/types/asset-management";
import { getPureModelId } from "@/utils/modelIdUtils";
import { createModuleLogger } from "@/utils/logger";
import { smartDecode } from "@/utils/encoding";
import { remove } from "@/platform/native/fs";
import { invoke } from "@/platform/native/core";
import { merge } from "lodash-es";

import type {
  TranscriptionTask,
  ITranscriptionEngine,
  TranscriptionConfig,
} from "../types";
import { saveTranscriptionResult, updateDerivedStatus } from "../engines/base";
import { useTranscriptionStore } from "../stores/transcriptionStore";
import { VideoTranscriptionEngine } from "../engines/video.engine";
import { ImageTranscriptionEngine } from "../engines/image.engine";
import { AudioTranscriptionEngine } from "../engines/audio.engine";
import { DocxTranscriptionEngine } from "../engines/docx.engine";
import { PdfTranscriptionEngine } from "../engines/pdf.engine";
import { sanitizeErrorMessage } from "../utils/text";

const logger = createModuleLogger("transcription/manager");
const errorHandler = createModuleErrorHandler("transcription/manager");

// 引擎单例，避免重复创建
const engines: ITranscriptionEngine[] = [
  new ImageTranscriptionEngine(),
  new AudioTranscriptionEngine(),
  new VideoTranscriptionEngine(),
  new PdfTranscriptionEngine(),
  new DocxTranscriptionEngine(),
];

export function useTranscriptionManager() {
  const store = useTranscriptionStore();

  /**
   * 处理队列
   */
  const processQueue = async () => {
    if (store.processingCount >= store.config.maxConcurrentTasks) return;

    const pendingTask = store.tasks.find((t) => t.status === "pending");
    if (!pendingTask) return;

    // 等待速率限制
    await waitForRateLimit();

    if (store.processingCount >= store.config.maxConcurrentTasks) return;
    if (pendingTask.status !== "pending") return;

    pendingTask.status = "processing";
    pendingTask.startedAt = Date.now();
    pendingTask.completedAt = undefined;
    pendingTask.abortController = new AbortController();
    store.processingCount++;

    processQueue(); // 调度下一个

    try {
      const engine = engines.find((e) =>
        e.canHandle({
          type: pendingTask.assetType,
          mimeType: pendingTask.mimeType,
          name: pendingTask.filename,
        } as any)
      );
      if (!engine)
        throw new Error(`未找到支持 ${pendingTask.assetType} 的引擎`);

      logger.info(`开始执行转写任务: ${pendingTask.id}`, {
        assetId: pendingTask.assetId,
        retry: pendingTask.retryCount,
      });

      // 合并覆盖配置
      const finalConfig = merge(
        {},
        store.config,
        pendingTask.overrideConfig || {}
      );

      // 处理提示词合并逻辑：如果存在附加提示词，则追加到主提示词后面
      if (finalConfig.additionalPrompt) {
        finalConfig.customPrompt = finalConfig.customPrompt
          ? `${finalConfig.customPrompt}\n\n${finalConfig.additionalPrompt}`
          : finalConfig.additionalPrompt;
      }

      const result = await engine.execute({
        task: pendingTask,
        config: finalConfig,
        signal: pendingTask.abortController.signal,
      });

      if ((pendingTask.status as string) === "cancelled") {
        logger.info(`任务已被取消: ${pendingTask.id}`);
        return;
      }

      const modelIdentifier =
        pendingTask.overrideConfig?.modelIdentifier ||
        store.config.modelIdentifier;
      const modelId = getPureModelId(modelIdentifier);

      const resultPath = await saveTranscriptionResult(
        pendingTask.assetId,
        pendingTask.path,
        result.text,
        modelId,
        result.isEmpty,
        result.warning
      );

      pendingTask.resultPath = resultPath;
      pendingTask.resultText = result.text;
      pendingTask.warning = result.warning;
      pendingTask.status = "completed";
      pendingTask.completedAt = Date.now();

      if (pendingTask.tempFilePath) {
        cleanupTempFile(pendingTask.tempFilePath);
        pendingTask.tempFilePath = undefined;
      }
    } catch (e) {
      const rawErrorMessage = e instanceof Error ? e.message : String(e);
      const errorMessage = sanitizeErrorMessage(rawErrorMessage);
      const isRepetitionError =
        store.config.enableRepetitionDetection && errorMessage.includes("复读");

      logger.error(`转写任务失败: ${pendingTask.id}`, e, {
        assetId: pendingTask.assetId,
        retry: pendingTask.retryCount,
        isRepetitionError,
      });

      // 如果是复读错误，重试时依然允许重试，但在 execute 中我们会自动放宽阈值
      // 这里的策略是：复读错误依然允许重试，但如果重试一次还不行，就直接失败，避免无限循环
      const canRetry =
        pendingTask.retryCount < store.config.maxRetries &&
        (!isRepetitionError || pendingTask.retryCount < 1);

      // 如果任务已被标记为取消，则不再处理错误逻辑
      if ((pendingTask.status as string) === "cancelled") {
        logger.info(`任务在执行中被取消: ${pendingTask.id}`);
        return;
      }

      if (canRetry) {
        pendingTask.retryCount++;
        pendingTask.status = "pending";
        pendingTask.startedAt = undefined;
        pendingTask.completedAt = undefined;
        // 延迟重试，避免瞬间刷爆
        await new Promise((resolve) => setTimeout(resolve, 1000));
      } else {
        pendingTask.status = "error";
        pendingTask.error = errorMessage;
        pendingTask.completedAt = Date.now();

        // 最终失败时，向用户显示提示
        errorHandler.handle(e, {
          userMessage: `资产 "${pendingTask.filename}" 转写失败: ${errorMessage}`,
          context: { taskId: pendingTask.id, assetId: pendingTask.assetId },
          showToUser: true,
        });

        await updateDerivedStatus(pendingTask.assetId, {
          updatedAt: new Date().toISOString(),
          error: pendingTask.error,
        });
        if (pendingTask.tempFilePath) {
          cleanupTempFile(pendingTask.tempFilePath);
          pendingTask.tempFilePath = undefined;
        }
      }
    } finally {
      store.processingCount--;
      processQueue();
    }
  };

  const waitForRateLimit = async () => {
    const executionDelay = store.config.executionDelay || 0;
    if (executionDelay <= 0) return;

    while (true) {
      const now = Date.now();
      const timeSinceLastStart = now - store.lastTaskStartTime;
      if (timeSinceLastStart >= executionDelay) {
        store.lastTaskStartTime = now;
        return;
      }
      await new Promise((resolve) =>
        setTimeout(resolve, executionDelay - timeSinceLastStart)
      );
    }
  };

  const cleanupTempFile = async (path: string) => {
    try {
      const basePath = await assetManagerEngine.getAssetBasePath();
      const fullPath = `${basePath}/${path}`.replace(/\\/g, "/");
      await remove(fullPath);
    } catch (e) {}
  };

  /**
   * 添加任务
   */
  const addTask = (
    asset: Asset,
    overrideConfig?: Partial<TranscriptionConfig>
  ) => {
    if (
      asset.path.startsWith("blob:") ||
      (asset as any).importStatus === "importing"
    ) {
      logger.debug("拒绝为尚未上传完成的资产添加转写任务", {
        assetId: asset.id,
      });
      return null;
    }

    // 检查是否支持该类型
    const isText =
      asset.mimeType?.startsWith("text/") ||
      asset.name.endsWith(".txt") ||
      asset.name.endsWith(".md");
    const isSupported = engines.some((e) => e.canHandle(asset)) || isText;

    if (!isSupported) {
      logger.warn("不支持的资产类型，无法添加转写任务", {
        type: asset.type,
        mime: asset.mimeType,
      });
      return null;
    }

    const task: TranscriptionTask = {
      id: crypto.randomUUID(),
      assetId: asset.id,
      assetType: asset.type as any,
      path: asset.path,
      status: "pending",
      progress: 0,
      retryCount: 0,
      createdAt: Date.now(),
      mimeType: asset.mimeType,
      filename: asset.name,
      overrideConfig,
    };

    store.addTask(task);
    processQueue();
    return task;
  };

  /**
   * 获取转写文本
   */
  const getTranscriptionText = async (asset: Asset): Promise<string | null> => {
    // 查找该资产的任务，只要有 resultPath 就可以尝试读取（可能是继承自旧任务的）
    const task = store.tasks.find(
      (t) => t.assetId === asset.id && t.resultPath
    );
    let path = task?.resultPath || asset.metadata?.derived?.transcription?.path;

    if (!path) return null;

    try {
      const buffer = await assetManagerEngine.getAssetBinary(path);
      return smartDecode(buffer);
    } catch (e) {
      return null;
    }
  };

  /**
   * 取消任务
   */
  const cancelTask = (assetId: string) => {
    const task = store.tasks.find((t) => t.assetId === assetId);
    if (!task) return;

    if (task.status === "pending") {
      store.removeTask(task.id);
    } else if (task.status === "processing") {
      task.status = "cancelled";
      task.completedAt = Date.now();
      // 触发真正的人为中断
      task.abortController?.abort();
      if (task.assetType === "audio" || task.assetType === "video") {
        void invoke("kill_ffmpeg_process", { taskId: task.id }).catch(
          (error) => {
            logger.warn("停止转写预处理失败", { error, taskId: task.id });
          }
        );
      }
    }
  };

  /**
   * 删除转写（物理删除衍生数据文件和 Catalog 中的记录）
   */
  const deleteTranscription = async (assetId: string) => {
    await invokeAsset("remove_asset_derived_data", {
      assetId,
      key: "transcription",
    });
    // 如果队列里有该资产的任务，直接移除
    const task = store.tasks.find((t) => t.assetId === assetId);
    if (task) {
      store.removeTask(task.id);
    }
  };

  return {
    addTask,
    cancelTask,
    getTranscriptionText,
    retryTask: addTask,
    processQueue,
    deleteTranscription,
  };
}
