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
 * 云端 OCR 识别引擎
 */

import type { OcrProfile } from "../../../../shared/ocr/cloud";
import type { ImageBlock } from "../../types";
import type { OcrResult } from "../../../../shared/ocr/types";
import { createCloudOcrRecognizer } from "../../../../backend/ocr/cloud";
import { createModuleLogger } from "@utils/logger";
import { createModuleErrorHandler } from "@/utils/errorHandler";

const logger = createModuleLogger("CloudOcrRunner");
const errorHandler = createModuleErrorHandler("CloudOcrRunner");

const cloud = createCloudOcrRecognizer((url, init) => fetch(url, init));

/**
 * 云端 OCR 运行器
 */
export function useCloudOcrRunner() {
  /**
   * 批量识别图片块
   */
  const runCloudOcr = async (
    blocks: ImageBlock[],
    profile: OcrProfile,
    onProgress?: (results: OcrResult[]) => void,
    signal?: AbortSignal
  ): Promise<OcrResult[]> => {
    const results: OcrResult[] = blocks.map((block) => ({
      blockId: block.id,
      imageId: block.imageId,
      text: "",
      status: "pending" as const,
    }));

    // 通知初始状态
    onProgress?.(results);

    const concurrency = profile.concurrency || 3;
    const delay = profile.delay || 0;

    logger.info("开始批量云端 OCR 识别", {
      profileName: profile.name,
      provider: profile.provider,
      totalBlocks: blocks.length,
      concurrency,
      delay: `${delay}ms`,
    });

    // 并发处理函数
    const processBlock = async (index: number, skipDelay: boolean = false) => {
      if (signal?.aborted) {
        results[index].status = "cancelled";
        return;
      }

      const block = blocks[index];

      // 更新状态为处理中
      results[index].status = "processing";
      onProgress?.([...results]);

      try {
        // 添加延迟（初始批次跳过，后续任务在请求前延迟）
        if (!skipDelay && delay > 0) {
          logger.debug("请求前延迟", {
            current: index + 1,
            delay: `${delay}ms`,
          });
          await new Promise((resolve) => setTimeout(resolve, delay));
        }

        if (signal?.aborted) {
          results[index].status = "cancelled";
          return;
        }

        logger.debug("识别图片块", {
          current: index + 1,
          total: blocks.length,
          blockId: block.id,
          imageId: block.imageId,
        });

        // 将 canvas 转换为 base64 (不带前缀)
        const imageBase64 = block.canvas.toDataURL("image/png").split(",")[1];

        // 调用云端 OCR
        const text = await cloud.recognize(imageBase64, profile, signal);

        if (signal?.aborted) {
          results[index].status = "cancelled";
          return;
        }

        // 更新结果
        results[index].text = text.trim();
        results[index].status = "success";

        logger.debug("图片块识别完成", {
          current: index + 1,
          total: blocks.length,
          blockId: block.id,
          textLength: text.trim().length,
        });
      } catch (error) {
        if (signal?.aborted) {
          results[index].status = "cancelled";
          return;
        }
        errorHandler.handle(error, {
          userMessage: "图片块识别失败",
          context: {
            current: index + 1,
            total: blocks.length,
            blockId: block.id,
            imageId: block.imageId,
          },
        });
        results[index].status = "error";
        results[index].error = (error as Error).message;
      }

      // 通知进度更新
      onProgress?.([...results]);
    };

    // 使用队列模式的并发控制：任意任务完成后立即启动下一个
    const queue = Array.from({ length: blocks.length }, (_, i) => i);
    const inProgress = new Set<Promise<void>>();

    // 处理单个块的包装函数
    const processWithQueue = async (
      index: number,
      isInitial: boolean = false
    ) => {
      await processBlock(index, isInitial);

      // 任务完成后，如果队列还有任务，立即启动下一个
      if (!signal?.aborted && queue.length > 0) {
        const nextIndex = queue.shift()!;
        const nextPromise = processWithQueue(nextIndex, false); // 后续任务需要延迟
        inProgress.add(nextPromise);
        nextPromise.finally(() => inProgress.delete(nextPromise));
      }
    };

    // 启动初始的 concurrency 个任务（初始批次不延迟）
    const initialCount = Math.min(concurrency, blocks.length);
    for (let i = 0; i < initialCount; i++) {
      const index = queue.shift()!;
      const promise = processWithQueue(index, true); // 初始任务跳过延迟
      inProgress.add(promise);
      promise.finally(() => inProgress.delete(promise));
    }

    // 等待所有任务完成
    while (inProgress.size > 0) {
      await Promise.race(inProgress);
    }

    if (signal?.aborted) {
      results.forEach((result) => {
        if (result.status === "pending" || result.status === "processing") {
          result.status = "cancelled";
        }
      });
      onProgress?.([...results]);
    }

    const successCount = results.filter((r) => r.status === "success").length;
    const errorCount = results.filter((r) => r.status === "error").length;

    logger.info("批量云端 OCR 识别完成", {
      profileName: profile.name,
      total: blocks.length,
      success: successCount,
      error: errorCount,
    });

    return results;
  };

  return {
    runCloudOcr,
  };
}
