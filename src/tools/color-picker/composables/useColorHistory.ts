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

import { callToolHistory } from "@/services/backend-tool-history-client";
import type { HistoryIndex } from "@/shared/runtime/tool-history";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { nanoid } from "nanoid";
import type { ColorAnalysisResult, ManualColor } from "../colorPicker.store";
const errorHandler = createModuleErrorHandler("color-picker/history");
const module = "color-picker" as const;

/**
 * 历史记录索引项（用于列表展示的轻量数据）
 */
export interface ColorHistoryIndexItem {
  id: string;
  assetId: string; // 图片资产 ID
  assetPath: string; // 图片路径（用于缩略图）
  assetMimeType: string; // 图片 MIME 类型
  sourceImageName: string; // 原始文件名
  createdAt: number; // Unix 时间戳 (ms)
  colorPreview: string[]; // 预览颜色（最多取前 6 个主色调）
}

/**
 * 完整的历史记录数据
 */
export interface ColorHistoryRecord {
  id: string;
  assetId: string;
  assetPath: string; // 图片的相对路径
  sourceImageName: string;
  createdAt: number;
  analysisResult: ColorAnalysisResult; // 完整的分析结果
  manualPalette?: ManualColor[]; // 手动取色记录
}

/** 索引、详情与图片来源释放共用后台写入队列。 */
export function useColorHistory() {
  const loadHistoryIndex = () =>
    callToolHistory<HistoryIndex<ColorHistoryIndexItem>>({
      module,
      action: "list",
    });
  async function loadFullRecord(
    id: string
  ): Promise<ColorHistoryRecord | null> {
    try {
      return await callToolHistory({ module, action: "read", id });
    } catch (error) {
      errorHandler.error(error, "加载历史记录失败", {
        context: { recordId: id },
      });
      return null;
    }
  }
  function extractPreviewColors(result: ColorAnalysisResult): string[] {
    const colors: string[] = [];

    // 优先从 quantize 提取
    if (result.quantize?.colors) {
      colors.push(...result.quantize.colors.slice(0, 6));
    }

    // 如果不足 6 个，从 vibrant 补充
    if (colors.length < 6 && result.vibrant) {
      const vibrantColors = Object.values(result.vibrant).filter(
        (c): c is string => c !== null
      );
      colors.push(...vibrantColors.slice(0, 6 - colors.length));
    }

    // 如果还不足，从 average 补充
    if (colors.length < 6 && result.average?.color) {
      colors.push(result.average.color);
    }

    return colors.slice(0, 6); // 最多 6 个
  }

  async function addRecord(
    recordData: Omit<ColorHistoryRecord, "id" | "assetPath">,
    asset: import("@/types/asset-management").Asset
  ): Promise<ColorHistoryRecord> {
    const record: ColorHistoryRecord = {
      ...recordData,
      id: nanoid(),
      assetPath: asset.path,
    };
    const item: ColorHistoryIndexItem = {
      id: record.id,
      assetId: record.assetId,
      assetPath: asset.path,
      assetMimeType: asset.mimeType,
      sourceImageName: record.sourceImageName,
      createdAt: record.createdAt,
      colorPreview: extractPreviewColors(record.analysisResult),
    };
    await callToolHistory({ module, action: "add", record, item });
    return record;
  }
  async function updateRecord(
    id: string,
    updates: Partial<Omit<ColorHistoryRecord, "id" | "createdAt">>
  ): Promise<void> {
    await callToolHistory({
      module,
      action: "update",
      id,
      updates,
      itemUpdates: updates.analysisResult
        ? { colorPreview: extractPreviewColors(updates.analysisResult) }
        : undefined,
    });
  }
  const deleteRecord = (id: string) =>
    callToolHistory<void>({ module, action: "delete", id });
  const clearAllRecords = () =>
    callToolHistory<void>({ module, action: "clear" });
  return {
    loadHistoryIndex,
    loadFullRecord,
    addRecord,
    updateRecord,
    deleteRecord,
    clearAllRecords,
  };
}
