// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { createTwoFilesPatch } from "diff";
import type { PatchOptions, PatchResult } from "../../tools/text-diff/types";
/**
 * 支持的语言类型映射
 */
const LANGUAGE_MAP: Record<string, string> = {
  ".js": "javascript",
  ".jsx": "javascript",
  ".ts": "typescript",
  ".tsx": "typescript",
  ".json": "json",
  ".html": "html",
  ".htm": "html",
  ".css": "css",
  ".scss": "css",
  ".less": "css",
  ".py": "python",
  ".java": "java",
  ".cpp": "cpp",
  ".cc": "cpp",
  ".cxx": "cpp",
  ".c": "cpp",
  ".h": "cpp",
  ".hpp": "cpp",
  ".md": "markdown",
  ".txt": "plaintext",
};
/**
 * 从文件扩展名推断语言类型
 */
export function inferLanguage(filePath: string): string {
  const ext = filePath.substring(filePath.lastIndexOf(".")).toLowerCase();
  return LANGUAGE_MAP[ext] || "plaintext";
}
/**
 * 生成统一 diff 补丁
 * @param oldText 旧文本
 * @param newText 新文本
 * @param options 补丁选项
 * @returns 补丁生成结果
 */
export function generatePatch(
  oldText: string,
  newText: string,
  options: PatchOptions = {}
): PatchResult {
  if (!oldText && !newText) {
    return {
      patch: "",
      success: false,
      error: "两侧内容均为空",
    };
  }
  try {
    const {
      oldFileName = "original",
      newFileName = "modified",
      ignoreWhitespace: ignoreWS = true,
      context = 3,
    } = options;
    // 处理行尾空白（如果需要忽略）
    let processedOld = oldText;
    let processedNew = newText;
    if (ignoreWS) {
      processedOld = oldText
        .split("\n")
        .map((line) => line.trimEnd())
        .join("\n");
      processedNew = newText
        .split("\n")
        .map((line) => line.trimEnd())
        .join("\n");
    }
    if (processedOld === processedNew) {
      return {
        patch: "",
        success: false,
        error: "两侧内容相同，无差异",
      };
    }
    const patch = createTwoFilesPatch(
      oldFileName,
      newFileName,
      processedOld,
      processedNew,
      "",
      "",
      { context }
    );
    if (!patch || patch.trim().length === 0) {
      return {
        patch: "",
        success: false,
        error: "两侧内容相同，无差异",
      };
    }
    return {
      patch,
      success: true,
    };
  } catch (error: any) {
    return {
      patch: "",
      success: false,
      error: `生成补丁失败: ${error.message}`,
    };
  }
}
/**
 * 格式化补丁生成结果为文本（Agent 专用）
 */
export function formatPatchResult(result: PatchResult): string {
  if (!result.success) {
    return `❌ Diff 生成失败：${result.error || "未知错误"}`;
  }
  return result.patch;
}
