// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { JsonValue } from "./tools";
import type { OcrImageInput } from "../ocr/platform";
import type { OcrResult } from "../ocr/types";
export type { OcrImageInput } from "../ocr/platform";
export type { OcrResult } from "../ocr/types";
export type { PluginOcrEngineConfig } from "../ocr/types";
export const PLUGIN_OCR_TOOL_ID = "aio-plugin-ocr";
export function jsonData<T>(value: T): JsonValue {
  return JSON.parse(JSON.stringify(value));
}
export interface PluginOcrBatchResult {
  results?: Array<{
    id?: string;
    groupId?: string;
    blockId?: string;
    imageId?: string;
    text?: string;
    confidence?: number;
    boxes?: Array<{
      text?: string;
      confidence?: number;
      x: number;
      y: number;
      width: number;
      height: number;
    }>;
    lines?: Array<{
      text: string;
      score: number;
      bbox: number[][];
    }>;
    status?: "success" | "error";
    error?: string;
  }>;
}

export function createPendingResults(images: OcrImageInput[]): OcrResult[] {
  return images.map((image) => ({
    blockId: image.id,
    imageId: image.groupId ?? image.id,
    text: "",
    status: "pending" as const,
  }));
}

function getPluginResultKey(
  result: NonNullable<PluginOcrBatchResult["results"]>[number]
) {
  const imageId = result.groupId ?? result.imageId ?? result.id;
  const blockId = result.id ?? result.blockId ?? result.imageId;
  return JSON.stringify([imageId, blockId]);
}

function getImageKey(image: OcrImageInput) {
  return JSON.stringify([image.groupId ?? image.id, image.id]);
}

export function mapPluginResults(
  images: OcrImageInput[],
  pluginResults: NonNullable<PluginOcrBatchResult["results"]>
): OcrResult[] {
  const resultByKey = new Map(
    pluginResults.map((result) => [getPluginResultKey(result), result])
  );

  return images.map((image) => {
    const pluginResult = resultByKey.get(getImageKey(image));

    if (!pluginResult) {
      return {
        blockId: image.id,
        imageId: image.groupId ?? image.id,
        text: "",
        status: "error" as const,
        error: "OCR 插件未返回该图片块的识别结果",
      };
    }

    if (pluginResult.status === "error") {
      return {
        blockId: image.id,
        imageId: image.groupId ?? image.id,
        text: pluginResult.text?.trim() ?? "",
        confidence: pluginResult.confidence,
        boxes: pluginResult.boxes,
        lines: pluginResult.lines,
        status: "error" as const,
        error: pluginResult.error || "OCR 插件识别失败",
      };
    }

    return {
      blockId: image.id,
      imageId: image.groupId ?? image.id,
      text: pluginResult.text?.trim() ?? "",
      confidence: pluginResult.confidence,
      boxes: pluginResult.boxes,
      lines: pluginResult.lines,
      status: "success" as const,
    };
  });
}

export function mergePluginResults(
  currentResults: OcrResult[],
  images: OcrImageInput[],
  pluginResults: NonNullable<PluginOcrBatchResult["results"]>
): OcrResult[] {
  const resultByKey = new Map(
    pluginResults.map((result) => [getPluginResultKey(result), result])
  );
  const nextResults = [...currentResults];

  images.forEach((image, index) => {
    const pluginResult = resultByKey.get(getImageKey(image));
    if (!pluginResult) return;
    nextResults[index] = mapPluginResults([image], [pluginResult])[0];
  });

  return nextResults;
}

export function replaceUnfinishedResults(
  results: OcrResult[],
  status: "cancelled" | "error",
  error?: string
): OcrResult[] {
  return results.map((result) => {
    if (result.status === "success" || result.status === "error") {
      return result;
    }

    return {
      ...result,
      status,
      error: status === "error" ? error : undefined,
    };
  });
}
