// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

/**
 * JSON 格式化选项
 */
export interface FormatOptions {
  /** 展开层级深度（1-10） */
  expandDepth?: number;
  /** 每层缩进空格数 */
  indentSize?: number;
}
/**
 * JSON 格式化结果
 */
export interface FormatResult {
  /** 格式化后的 JSON 字符串 */
  formatted: string;
  /** 解析后的 JSON 对象 */
  parsed: any;
  /** 是否成功 */
  success: boolean;
  /** 错误信息（如果有） */
  error?: string;
}
/**
 * JSON 解析结果
 */
export interface ParseResult {
  /** 解析后的对象 */
  data: any;
  /** 是否成功 */
  success: boolean;
  /** 错误信息（如果有） */
  error?: string;
}
/**
 * 解析 JSON 字符串
 * @param text JSON 字符串
 * @returns 解析结果
 */
export function parseJson(text: string): ParseResult {
  if (!text.trim()) {
    return {
      data: null,
      success: false,
      error: "JSON 字符串为空",
    };
  }
  try {
    const parsed = JSON.parse(text);
    return {
      data: parsed,
      success: true,
    };
  } catch (error: any) {
    const errorMessage = `JSON 解析错误: ${error.message}`;
    return {
      data: null,
      success: false,
      error: errorMessage,
    };
  }
}
/**
 * 自定义 JSON 序列化器，根据展开层级控制格式
 */
export function customJsonStringify(
  obj: any,
  expandDepth: number,
  indentSize: number = 2,
  currentDepth: number = 0
): string {
  if (obj === null) return "null";
  if (typeof obj === "undefined") return "undefined";
  if (typeof obj === "string") return JSON.stringify(obj);
  if (typeof obj === "number" || typeof obj === "boolean") return String(obj);
  const indent = " ".repeat(indentSize).repeat(currentDepth);
  const nextIndent = " ".repeat(indentSize).repeat(currentDepth + 1);
  if (Array.isArray(obj)) {
    if (obj.length === 0) return "[]";
    if (currentDepth >= expandDepth) {
      const compactItems = obj.map((item) => {
        if (typeof item === "object" && item !== null) {
          return JSON.stringify(item);
        }
        return customJsonStringify(
          item,
          expandDepth,
          indentSize,
          currentDepth + 1
        );
      });
      return `[${compactItems.join(", ")}]`;
    }
    const items = obj.map(
      (item) =>
        nextIndent +
        customJsonStringify(item, expandDepth, indentSize, currentDepth + 1)
    );
    return `[\n${items.join(",\n")}\n${indent}]`;
  }
  if (typeof obj === "object") {
    const keys = Object.keys(obj);
    if (keys.length === 0) return "{}";
    if (currentDepth >= expandDepth) {
      return JSON.stringify(obj);
    }
    const items = keys.map((key) => {
      const value = customJsonStringify(
        obj[key],
        expandDepth,
        indentSize,
        currentDepth + 1
      );
      return `${nextIndent}${JSON.stringify(key)}: ${value}`;
    });
    return `{\n${items.join(",\n")}\n${indent}}`;
  }
  return String(obj);
}
/**
 * 格式化 JSON 字符串
 * @param text JSON 字符串
 * @param options 格式化选项
 * @returns 格式化结果
 */
export function formatJson(
  text: string,
  options: FormatOptions = {}
): FormatResult {
  const { expandDepth = 3, indentSize = 2 } = options;
  const parseResult = parseJson(text);
  if (!parseResult.success) {
    return {
      formatted: "",
      parsed: null,
      success: false,
      error: parseResult.error,
    };
  }
  try {
    const formatted = customJsonStringify(
      parseResult.data,
      expandDepth,
      indentSize,
      0
    );
    return {
      formatted,
      parsed: parseResult.data,
      success: true,
    };
  } catch (error: any) {
    const errorMessage = `格式化失败: ${error.message}`;
    return {
      formatted: "",
      parsed: parseResult.data,
      success: false,
      error: errorMessage,
    };
  }
}
/**
 * 格式化格式化结果为文本（Agent 专用）
 */
export function formatForAgent(result: FormatResult): string {
  if (!result.success) {
    return `❌ JSON 格式化失败：${result.error || "未知错误"}`;
  }
  return result.formatted;
}
