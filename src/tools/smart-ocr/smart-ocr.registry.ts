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

import type { ToolRegistry } from "@/services/types";
import type {
  SlicerConfig,
  OcrEngineConfig,
  OcrResult,
} from "../../shared/ocr/types";
import type { ImageBlock } from "./types";
import { loadSmartOcrConfig } from "./config/config";
import { useImageSlicer } from "./composables/useImageSlicer";
import { useOcrRunner, useOcrExtensions } from "./platform";
import type { OcrRunOptions, OcrExtension } from "../../shared/ocr/platform";

/**
 * SmartOcr 服务
 *
 * 目前仅提供智能切图核心功能，由 transcription 引擎调用。
 * 完整的 OCR 业务流程已转移到 useSmartOcrRunner 和相关 composables 中。
 */
export default class SmartOcrRegistry implements ToolRegistry {
  public readonly id = "smart-ocr";
  public readonly runMode = "main-only";
  public readonly name = "智能 OCR";
  public readonly description = "智能图片文字识别工具，支持智能切图";

  /**
   * [基础功能] 智能切图。
   * 将长图按照空白区域切割成多个块。
   */
  public async sliceImage(
    image: HTMLImageElement,
    config?: Partial<SlicerConfig>,
    imageId: string = "default"
  ): Promise<{ blocks: ImageBlock[]; lines: any[] }> {
    const { sliceImage } = useImageSlicer();

    // 加载默认配置并应用覆盖
    const fullConfig = await loadSmartOcrConfig();
    const mergedSlicerConfig = {
      ...fullConfig.slicerConfig,
      ...config,
    };

    return await sliceImage(image, mergedSlicerConfig, imageId);
  }

  /**
   * 运行 OCR 识别
   */
  public async runOcr(
    blocks: ImageBlock[],
    config: OcrEngineConfig,
    options?: OcrRunOptions
  ): Promise<OcrResult[]> {
    const { runOcr } = useOcrRunner();
    return await runOcr(blocks, config, options?.onProgress, options?.signal);
  }

  /**
   * 获取所有 OCR 扩展插件
   */
  public listOcrExtensions(): OcrExtension[] {
    const { ocrExtensions } = useOcrExtensions();
    return ocrExtensions.value;
  }

  // ==================== 元数据 ====================

  /**
   * 获取服务元数据
   */
  public getMetadata() {
    return {
      methods: [],
    };
  }
}
