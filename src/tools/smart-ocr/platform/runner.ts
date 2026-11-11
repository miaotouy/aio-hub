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

import type { ImageBlock } from "../types";
import type { OcrEngineConfig, OcrResult } from "../../../shared/ocr/types";
import { useTesseractEngine } from "./built-in-engines/tesseract";
import { useNativeEngine } from "./built-in-engines/native";
import { useVlmEngine } from "./built-in-engines/vlm";
import { useCloudOcrRunner } from "./cloud/runner";
import { usePluginOcrEngine } from "./plugin-engine";
import { useOcrProfiles } from "./cloud/profiles";
import { createModuleLogger } from "@/utils/logger";
import { createModuleErrorHandler } from "@/utils/errorHandler";

const logger = createModuleLogger("OCR/Runner");
const errorHandler = createModuleErrorHandler("OCR/Runner");

// 引擎实例必须跨调用复用。实时字幕会高频调用 runOcr，不能为每帧重建
// Tesseract worker 池，也不能跳过插件/原生引擎的首次就绪检查。
const tesseractEngine = useTesseractEngine();
const nativeEngine = useNativeEngine();
const pluginEngine = usePluginOcrEngine();

/**
 * OCR 运行器 Composable
 * 作为编排者，根据引擎配置调度具体的识别引擎
 */
export function useOcrRunner() {
  /**
   * 确保当前 OCR 引擎完成配置加载、运行时握手和首次初始化。
   */
  const ensureReady = async (config: OcrEngineConfig): Promise<void> => {
    switch (config.type) {
      case "native":
        await nativeEngine.ensureReady();
        break;
      case "tesseract":
        await tesseractEngine.ensureReady(
          config.language,
          config.concurrency ?? 4
        );
        break;
      case "cloud": {
        const { isLoaded, loadProfiles, getProfileById } = useOcrProfiles();
        if (!isLoaded.value) await loadProfiles();
        const profile = getProfileById(config.activeProfileId);
        if (!profile) throw new Error("请先在设置中配置云端 OCR 服务");
        if (!profile.enabled) {
          throw new Error(`云端 OCR 服务 "${profile.name}" 未启用`);
        }
        break;
      }
      case "plugin":
        await pluginEngine.ensureReady(config);
        break;
      case "vlm":
        break;
    }
  };

  /**
   * 运行 OCR 识别
   * 根据引擎配置分发到对应的引擎实现
   */
  const runOcr = async (
    blocks: ImageBlock[],
    config: OcrEngineConfig,
    onProgress?: (results: OcrResult[]) => void,
    signal?: AbortSignal
  ): Promise<OcrResult[]> => {
    await ensureReady(config);

    const results: OcrResult[] = blocks.map((block) => ({
      blockId: block.id,
      imageId: block.imageId,
      text: "",
      status: "pending" as const,
    }));

    // 通知初始状态
    onProgress?.(results);

    logger.info(`开始 OCR 识别 [${config.type}]`, {
      engineType: config.type,
      blocksCount: blocks.length,
    });

    // 根据引擎类型选择识别方法
    try {
      let finalResults: OcrResult[];

      switch (config.type) {
        case "tesseract":
          finalResults = await runTesseractEngine(
            blocks,
            config,
            onProgress,
            signal
          );
          break;
        case "native":
          finalResults = await runNativeEngine(blocks, onProgress, signal);
          break;
        case "vlm":
          finalResults = await runVlmEngine(blocks, config, onProgress, signal);
          break;
        case "cloud":
          finalResults = await runCloudEngine(
            blocks,
            config,
            onProgress,
            signal
          );
          break;
        case "plugin":
          finalResults = await runPluginEngine(
            blocks,
            config,
            onProgress,
            signal
          );
          break;
        default:
          throw new Error(
            `不支持的引擎类型: ${(config as { type: unknown }).type}`
          );
      }

      const successCount = finalResults.filter(
        (r) => r.status === "success"
      ).length;
      const errorCount = finalResults.filter(
        (r) => r.status === "error"
      ).length;

      logger.info(`OCR 识别完成 [${config.type}]`, {
        totalBlocks: blocks.length,
        successCount,
        errorCount,
      });

      return finalResults;
    } catch (error) {
      errorHandler.handle(error as Error, {
        userMessage: `OCR 识别失败 [${config.type}]`,
        context: {
          engineType: config.type,
          blocksCount: blocks.length,
        },
        showToUser: false,
      });
      throw error;
    }
  };

  /**
   * 使用 Tesseract 引擎
   */
  const runTesseractEngine = async (
    blocks: ImageBlock[],
    config: Extract<OcrEngineConfig, { type: "tesseract" }>,
    onProgress?: (results: OcrResult[]) => void,
    signal?: AbortSignal
  ): Promise<OcrResult[]> => {
    const workerCount = config.concurrency ?? 4; // 默认 4 个并发
    return await tesseractEngine.recognizeBatch(
      blocks,
      config.language,
      onProgress,
      workerCount,
      signal
    );
  };

  /**
   * 使用原生引擎
   */
  const runNativeEngine = async (
    blocks: ImageBlock[],
    onProgress?: (results: OcrResult[]) => void,
    signal?: AbortSignal
  ): Promise<OcrResult[]> => {
    return await nativeEngine.recognizeBatch(blocks, onProgress, signal);
  };

  /**
   * 使用 VLM 引擎
   */
  const runVlmEngine = async (
    blocks: ImageBlock[],
    config: Extract<OcrEngineConfig, { type: "vlm" }>,
    onProgress?: (results: OcrResult[]) => void,
    signal?: AbortSignal
  ): Promise<OcrResult[]> => {
    const { recognizeBatch } = useVlmEngine();
    return await recognizeBatch(blocks, config, onProgress, signal);
  };

  /**
   * 使用云端引擎
   */
  const runCloudEngine = async (
    blocks: ImageBlock[],
    config: Extract<OcrEngineConfig, { type: "cloud" }>,
    onProgress?: (results: OcrResult[]) => void,
    signal?: AbortSignal
  ): Promise<OcrResult[]> => {
    // 获取选中的 OCR Profile
    const { getProfileById } = useOcrProfiles();
    const profile = getProfileById(config.activeProfileId);

    if (!profile) {
      const errorMsg = "请先在设置中配置云端 OCR 服务";
      errorHandler.handle(new Error(errorMsg), {
        userMessage: "云端 OCR 配置缺失",
        context: { activeProfileId: config.activeProfileId },
        showToUser: false,
      });
      throw new Error(errorMsg);
    }
    if (!profile.enabled) {
      const errorMsg = `云端 OCR 服务 "${profile.name}" 未启用`;
      errorHandler.handle(new Error(errorMsg), {
        userMessage: "云端 OCR 服务未启用",
        context: {
          profileId: profile.id,
          profileName: profile.name,
        },
        showToUser: false,
      });
      throw new Error(errorMsg);
    }

    logger.info(
      `使用云端 OCR 引擎识别 [${profile.provider}] (${blocks.length} 块)`,
      {
        profileId: profile.id,
        profileName: profile.name,
        provider: profile.provider,
      }
    );

    // 使用云端 OCR 运行器
    const { runCloudOcr } = useCloudOcrRunner();

    const results: OcrResult[] = blocks.map((block) => ({
      blockId: block.id,
      imageId: block.imageId,
      text: "",
      status: "pending" as const,
    }));

    const cloudResults = await runCloudOcr(
      blocks,
      profile,
      (updatedResults: OcrResult[]) => {
        if (signal?.aborted) {
          return;
        }
        // 更新结果数组
        updatedResults.forEach((result, index) => {
          results[index] = result;
        });
        onProgress?.([...results]);
      },
      signal
    );

    // 最终更新
    cloudResults.forEach((result, index) => {
      results[index] = result;
    });

    return results;
  };

  /**
   * 使用插件引擎
   */
  const runPluginEngine = async (
    blocks: ImageBlock[],
    config: Extract<OcrEngineConfig, { type: "plugin" }>,
    onProgress?: (results: OcrResult[]) => void,
    signal?: AbortSignal
  ): Promise<OcrResult[]> => {
    return await pluginEngine.recognizeBatch(
      blocks,
      config,
      onProgress,
      signal
    );
  };

  /**
   * 清理资源
   */
  const cleanup = async () => {
    await tesseractEngine.cleanup();
  };

  return {
    ensureReady,
    runOcr,
    cleanup,
  };
}
