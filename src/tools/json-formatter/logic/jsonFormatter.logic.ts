// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { formatJson } from "../../../shared/tools/json-formatter";
export {
  parseJson,
  customJsonStringify,
  formatJson,
  formatForAgent,
} from "../../../shared/tools/json-formatter";
import type { FormatResult } from "../../../shared/tools/json-formatter";
export type {
  FormatOptions,
  FormatResult,
  ParseResult,
} from "../../../shared/tools/json-formatter";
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
import { createModuleLogger } from "@/utils/logger";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { readTextFile } from "@/platform/native/fs";
const logger = createModuleLogger("tools/json-formatter/logic");
const errorHandler = createModuleErrorHandler("tools/json-formatter/logic");
/**
 * 文件读取结果
 */
export interface FileReadResult {
  /** 文件内容 */
  content: string;
  /** 文件名 */
  fileName: string;
  /** 是否成功 */
  success: boolean;
  /** 错误信息（如果有） */
  error?: string;
}
/**
 * 读取文件内容
 * @param file 文件对象
 * @returns 文件读取结果的 Promise
 */
export async function readFile(file: File): Promise<FileReadResult> {
  logger.debug("开始读取文件", {
    fileName: file.name,
    fileType: file.type,
    fileSize: file.size,
  });
  if (
    file.type !== "application/json" &&
    !file.name.endsWith(".json") &&
    !file.name.endsWith(".txt")
  ) {
    const error = "仅支持 JSON 或文本文件";
    logger.warn("文件类型不支持", { fileName: file.name, fileType: file.type });
    return {
      content: "",
      fileName: file.name,
      success: false,
      error,
    };
  }
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      const content = e.target?.result as string;
      logger.info("文件读取成功", {
        fileName: file.name,
        contentLength: content.length,
      });
      resolve({
        content,
        fileName: file.name,
        success: true,
      });
    };
    reader.onerror = (e) => {
      const error = `读取文件失败: ${e.target?.error?.message || "未知错误"}`;
      errorHandler.error(
        e.target?.error || new Error("Unknown error"),
        "文件读取失败",
        {
          context: { fileName: file.name },
        }
      );
      resolve({
        content: "",
        fileName: file.name,
        success: false,
        error,
      });
    };
    reader.readAsText(file);
  });
}
/**
 * Agent 专用：从文件或文本格式化 JSON
 *
 * 支持通过 text 直接传入 JSON 文本，或通过 filePath 指定文件路径自动读取。
 * 两者至少提供一个，优先使用 filePath。
 *
 * @param args 扁平化参数对象
 * @returns 格式化结果
 */
export async function formatJsonAgent(
  args: Record<string, string>
): Promise<FormatResult> {
  const { text, filePath } = args;
  const expandDepth = args.expandDepth ? Number(args.expandDepth) : 3;
  const indentSize = args.indentSize ? Number(args.indentSize) : 2;
  let jsonText = text;
  // 如果提供了文件路径，优先从文件读取
  if (filePath) {
    logger.info("从文件路径读取 JSON", { filePath });
    const content = await errorHandler.wrapAsync(() => readTextFile(filePath), {
      userMessage: `读取文件失败: ${filePath}`,
      showToUser: false,
    });
    if (content === null) {
      return {
        formatted: "",
        parsed: null,
        success: false,
        error: `无法读取文件: ${filePath}`,
      };
    }
    jsonText = content;
  }
  if (!jsonText) {
    return {
      formatted: "",
      parsed: null,
      success: false,
      error: "必须提供 text 或 filePath 参数",
    };
  }
  return formatJson(jsonText, { expandDepth, indentSize });
}
