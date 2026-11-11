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

import { defineStore } from "pinia";
import type { UploadedImage, ImageBlock } from "../types";
import type {
  CutLine,
  OcrResult,
  OcrEngineConfig,
  SlicerConfig,
} from "../../../shared/ocr/types";
import type { SmartOcrConfig } from "../config/config";
import {
  defaultSmartOcrConfig,
  getCurrentEngineConfig,
} from "../config/config";
import { createModuleLogger } from "@/utils/logger";

const logger = createModuleLogger("smart-ocr/store");

export const useSmartOcrStore = defineStore("smart-ocr", {
  state: () => ({
    fullConfig: { ...defaultSmartOcrConfig } as SmartOcrConfig,
    uploadedImages: [] as UploadedImage[],
    cutLinesMap: new Map<string, CutLine[]>(),
    imageBlocksMap: new Map<string, ImageBlock[]>(),
    ocrResults: [] as OcrResult[],
    isProcessing: false,
  }),

  getters: {
    engineConfig: (state): OcrEngineConfig =>
      getCurrentEngineConfig(state.fullConfig),
    slicerConfig: (state): SlicerConfig => state.fullConfig.slicerConfig,
  },

  actions: {
    // === 同步状态变更 ===
    setProcessing(status: boolean) {
      this.isProcessing = status;
    },
    setFullConfig(config: SmartOcrConfig) {
      this.fullConfig = config;
    },
    addImages(images: UploadedImage[]) {
      this.uploadedImages.push(...images);
    },
    removeImage(imageId: string) {
      const index = this.uploadedImages.findIndex((img) => img.id === imageId);
      if (index !== -1) {
        this.uploadedImages.splice(index, 1);
        this.cutLinesMap.delete(imageId);
        this.imageBlocksMap.delete(imageId);
        // 级联删除相关的 OCR 结果
        this.ocrResults = this.ocrResults.filter((r) => r.imageId !== imageId);
        logger.info("已从 store 中删除图片及其关联数据", { imageId });
      }
    },
    updateImageBlocks(imageId: string, blocks: ImageBlock[]) {
      this.imageBlocksMap.set(imageId, blocks);
    },
    updateCutLines(imageId: string, lines: CutLine[]) {
      this.cutLinesMap.set(imageId, lines);
    },
    setOcrResults(results: OcrResult[]) {
      this.ocrResults = results;
    },
    // 用于替换或添加单个/多个结果
    updateOcrResults(results: OcrResult[]) {
      const newResults = [...this.ocrResults];
      for (const result of results) {
        // 必须同时匹配 blockId 和 imageId，因为 blockId 只在单张图片内唯一
        // （整图识别模式下所有图片的 blockId 都是 "full"）
        const index = newResults.findIndex(
          (r) => r.blockId === result.blockId && r.imageId === result.imageId
        );
        if (index !== -1) {
          newResults[index] = result;
        } else {
          newResults.push(result);
        }
      }
      this.ocrResults = newResults;
    },
    clearOcrResults(imageIds?: string[]) {
      if (imageIds && imageIds.length > 0) {
        const idSet = new Set(imageIds);
        this.ocrResults = this.ocrResults.filter((r) => !idSet.has(r.imageId));
      } else {
        this.ocrResults = [];
      }
    },
    toggleBlockIgnore(blockId: string) {
      const newResults = this.ocrResults.map((r) => {
        if (r.blockId === blockId) {
          return { ...r, ignored: !r.ignored };
        }
        return r;
      });
      this.ocrResults = newResults;
    },
    updateBlockText(blockId: string, text: string) {
      const newResults = this.ocrResults.map((r) => {
        if (r.blockId === blockId) {
          return { ...r, text };
        }
        return r;
      });
      this.ocrResults = newResults;
    },
    reset() {
      this.uploadedImages = [];
      this.cutLinesMap.clear();
      this.imageBlocksMap.clear();
      this.ocrResults = [];
      this.isProcessing = false;
      logger.info("SmartOcr Store 已重置");
    },
  },
});
