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

import { findVcpBlockBoundary } from "../../utils/vcpBlockBoundary";
import { maskVcpToolBatches } from "../../utils/vcpToolBatch";
import { restoreVcpEscapedLiterals } from "../../utils/vcpEscapedLiterals";
import {
  buildArgBlock,
  generateVcpToolDefinitions,
  generateVcpUsageInstructions,
} from "./vcp-definitions";
export {
  buildMethodDescription,
  TOOL_DEFINITION_START,
  TOOL_DEFINITION_END,
} from "./vcp-definitions";
import type {
  ParsedToolRequest,
  ToolExecutionResult,
} from "../../tools/tool-calling/types";
import type { ToolCallingProtocol } from "../../tools/tool-calling/core/protocols/base";

const TOOL_REQUEST_START = "<<<[TOOL_REQUEST]>>>";
const TOOL_REQUEST_END = "<<<[END_TOOL_REQUEST]>>>";

// 复用 Tokenizer 中 VCP 模式的语义，但在此创建非 sticky 的专用实例。
// 允许冒号后有可选空格
// 变体优先级: ESCAPE > exp > 标准
const RE_VCP_ARG_ESCAPE =
  /([a-zA-Z0-9_-]+):\s*「始ESCAPE」([\s\S]*?)「末ESCAPE」/g;
const RE_VCP_ARG_EXP = /([a-zA-Z0-9_-]+):\s*「始exp」([\s\S]*?)「末exp」/g;
const VCP_STANDARD_ARG_PATTERN =
  /([a-zA-Z0-9_-]+):\s*「始」([\s\S]*?)「末」(?=\s*(?:,\s*(?:[a-zA-Z0-9_-]+\s*:\s*「始(?:ESCAPE|exp)?」|$)|[a-zA-Z0-9_-]+\s*:\s*「始(?:ESCAPE|exp)?」|$))/;
const RE_VCP_ARG = new RegExp(VCP_STANDARD_ARG_PATTERN.source, "g");
const RE_VCP_ARG_SINGLE = new RegExp(VCP_STANDARD_ARG_PATTERN.source);
const RE_VCP_PENDING = /([a-zA-Z0-9_-]+):\s*「始(?:ESCAPE|exp)?」([\s\S]*)$/;
const RE_LINE_BREAKS = /\r\n/g;

function normalizeLineBreaks(text: string): string {
  return text.replace(RE_LINE_BREAKS, "\n");
}

function sanitizeValue(value: string): string {
  let val = normalizeLineBreaks(value ?? "");
  // 如果值看起来像是被 JSON 转义过的（例如包含 \\），尝试处理它
  // 常见于 LLM 习惯性地对路径中的反斜杠进行双写
  if (val.includes("\\\\")) {
    try {
      // 简单粗暴但有效：如果它能被 JSON.parse 还原（加上引号），说明确实是转义过的
      // 否则回退到简单的替换
      if (val.startsWith('"') && val.endsWith('"')) {
        return JSON.parse(val);
      }
      return val.replace(/\\\\/g, "\\");
    } catch (e) {
      return val.replace(/\\\\/g, "\\");
    }
  }
  return val;
}

function parseSingleToolRequest(
  rawBlock: string,
  content: string,
  requestIndex: number
): ParsedToolRequest[] {
  const allParams: Record<string, string> = {};
  const errors: string[] = [];

  // 第一步：优先解析 ESCAPE/exp 变体（内容可含标准 VCP 字符，必须先处理）
  const matchedRanges: Array<[number, number]> = [];
  const matchedValueRanges: Array<[number, number]> = [];

  const parseEscapeVariant = (regex: RegExp, escaped = false) => {
    let match: RegExpExecArray | null;
    regex.lastIndex = 0;
    while ((match = regex.exec(content)) !== null) {
      const key = match[1];
      const value = sanitizeValue(
        escaped ? restoreVcpEscapedLiterals(match[2]) : match[2]
      );
      matchedRanges.push([match.index, regex.lastIndex]);
      const valueStart = match.index + match[0].indexOf("」") + 1;
      matchedValueRanges.push([valueStart, valueStart + match[2].length]);
      allParams[key] = value;
    }
  };

  parseEscapeVariant(RE_VCP_ARG_ESCAPE, true);
  parseEscapeVariant(RE_VCP_ARG_EXP);

  // 第二步：屏蔽已匹配区域，解析标准参数
  matchedRanges.sort((a, b) => a[0] - b[0]);
  matchedValueRanges.sort((a, b) => a[0] - b[0]);
  const maskRanges = (source: string, ranges: Array<[number, number]>) => {
    let result = source;
    for (let ri = ranges.length - 1; ri >= 0; ri--) {
      const [start, end] = ranges[ri];
      result =
        result.slice(0, start) + " ".repeat(end - start) + result.slice(end);
    }
    return result;
  };
  // 保留 ESCAPE/exp 字段外壳供标准字段识别边界，同时用完整屏蔽文本
  // 做尾部 pending 检查，避免把已解析的转义字段再次当成未闭合字段。
  const maskedContent = maskRanges(content, matchedRanges);
  const scanContent = maskRanges(content, matchedValueRanges);

  RE_VCP_ARG.lastIndex = 0;
  let lastMatchEnd = 0;
  let match: RegExpExecArray | null;

  while ((match = RE_VCP_ARG.exec(scanContent)) !== null) {
    const key = match[1];
    // 从原始 content 中提取真实值
    const realValueMatch = content.slice(match.index).match(RE_VCP_ARG_SINGLE);
    const value = realValueMatch
      ? sanitizeValue(realValueMatch[2])
      : sanitizeValue(match[2]);

    if (!(key in allParams)) {
      allParams[key] = value;
    }
    lastMatchEnd = RE_VCP_ARG.lastIndex;
  }

  const remaining = maskedContent.slice(lastMatchEnd).trim();
  if (remaining) {
    // 检查是否有未闭合的标签
    const pendingMatch = remaining.match(RE_VCP_PENDING);
    if (pendingMatch) {
      const key = pendingMatch[1];
      const value = sanitizeValue(pendingMatch[2]);
      if (!(key in allParams)) {
        allParams[key] = value;
        errors.push(`参数 "${key}" 未正确闭合（缺少「末」）`);
      }
    } else if (remaining.length > 0 && !remaining.startsWith(",")) {
      // 如果剩下的部分既不是合法的参数也不是逗号，可能是格式错误
      errors.push(`发现无法解析的文本内容: "${remaining.slice(0, 20)}..."`);
    }
  }

  const toolId = allParams.tool_name?.trim();
  const command = allParams.command?.trim();

  if (!toolId) {
    errors.push("缺少关键字段: tool_name");
  }

  // 检查是否存在索引化的 command (command1, command2, ...)
  const hasIndexedCommands = Object.keys(allParams).some((key) =>
    /^command\d+$/.test(key)
  );

  if (!command && !hasIndexedCommands) {
    errors.push("缺少关键字段: command");
  }

  const baseRequestId =
    allParams.request_id?.trim() || `req_${requestIndex + 1}`;

  // 识别分组参数 (keyN)
  const commonArgs: Record<string, string> = {};
  const indexedGroups: Record<string, Record<string, string>> = {};
  const RE_INDEXED_KEY = /^(.+?)(\d+)$/;

  for (const [key, value] of Object.entries(allParams)) {
    if (key === "tool_name" || key === "request_id") continue;

    const idxMatch = key.match(RE_INDEXED_KEY);
    if (idxMatch) {
      const baseKey = idxMatch[1];
      const index = idxMatch[2];
      if (!indexedGroups[index]) indexedGroups[index] = {};
      indexedGroups[index][baseKey] = value;
    } else {
      commonArgs[key] = value;
    }
  }

  const indices = Object.keys(indexedGroups).sort(
    (a, b) => Number(a) - Number(b)
  );

  // 如果没有索引参数，按单条处理
  if (indices.length === 0) {
    // VCP 协议支持 tool_name 和 command 分离
    const args = { ...commonArgs };
    const finalToolId = toolId || "unknown_tool";
    const finalMethodName = command || "unknown_command";
    const flatToolName = `${finalToolId}_${finalMethodName}`;

    return [
      {
        requestId: baseRequestId,
        toolId: finalToolId,
        methodName: finalMethodName,
        toolName: flatToolName,
        rawBlock,
        args,
        validation: {
          isValid: errors.length === 0,
          errors: errors.length > 0 ? errors : undefined,
        },
      },
    ];
  }

  // 批量拆分处理
  return indices.map((index) => {
    const groupArgs = indexedGroups[index];
    const finalToolId = toolId || "unknown_tool";
    const finalMethodName =
      groupArgs.command?.trim() || command || "unknown_command";
    const flatToolName = `${finalToolId}_${finalMethodName}`;

    const mergedArgs = { ...commonArgs, ...groupArgs };

    return {
      requestId: `${baseRequestId}_${index}`,
      toolId: finalToolId,
      methodName: finalMethodName,
      toolName: flatToolName,
      rawBlock,
      args: mergedArgs,
      validation: {
        isValid: errors.length === 0,
        errors: errors.length > 0 ? errors : undefined,
      },
    };
  });
}

export class VcpToolCallingProtocol implements ToolCallingProtocol {
  constructor(
    private readonly logger: { warn(message: string, details?: unknown): void }
  ) {}
  public readonly id = "vcp";

  public generateToolDefinitions = generateVcpToolDefinitions;
  public generateUsageInstructions = generateVcpUsageInstructions;

  public parseToolRequests(finalText: string): ParsedToolRequest[] {
    if (!finalText) {
      return [];
    }

    const text = maskVcpToolBatches(normalizeLineBreaks(finalText));
    const requests: ParsedToolRequest[] = [];
    let requestIndex = 0;

    // 使用复合正则：匹配代码块、行内代码，或者捕获工具请求标记
    // 仅标准请求具备执行语义；TOOL_REQUEST_ESCAPE 是参数中的转义字面量。
    const scanner =
      /(?:^|\n) {0,3}```[\s\S]*?(?:\n {0,3}```|$)|`[^`\n\r]+`|(<<<\[TOOL_REQUEST\]>>>)/g;

    let match: RegExpExecArray | null;
    while ((match = scanner.exec(text)) !== null) {
      const foundMarker = match[1];

      if (foundMarker) {
        const startMarker = TOOL_REQUEST_START;
        const endMarker = TOOL_REQUEST_END;

        const blockStart = match.index + (match[0].startsWith("\n") ? 1 : 0);
        const contentStart = blockStart + startMarker.length;
        const boundary = findVcpBlockBoundary(text, contentStart, {
          endMarker,
          recoveryStartMarkers: [TOOL_REQUEST_START],
        });

        if (boundary.status === "interrupted") {
          this.logger.warn(`发现被后续请求块中断的 ${startMarker} 块，已丢弃`, {
            blockStart,
            recoveryStart: boundary.nextStartIndex,
            preview: text.slice(
              blockStart,
              Math.min(blockStart + 200, text.length)
            ),
          });
          scanner.lastIndex = boundary.nextStartIndex;
          continue;
        }

        if (boundary.status === "unclosed") {
          this.logger.warn(`发现未闭合的 ${startMarker} 块，已丢弃`, {
            blockStart,
            preview: text.slice(
              blockStart,
              Math.min(blockStart + 200, text.length)
            ),
          });
          break;
        }

        const blockEnd = boundary.endIndex;
        const rawBlock = text.slice(blockStart, blockEnd + endMarker.length);
        const content = text.slice(contentStart, blockEnd);
        const parsedList = parseSingleToolRequest(
          rawBlock,
          content,
          requestIndex
        );
        requests.push(...parsedList);

        // 更新正则指针，跳过已处理的工具块
        scanner.lastIndex = blockEnd + endMarker.length;
        requestIndex += 1;
      }
    }

    return requests;
  }

  public formatToolResults(results: ToolExecutionResult[]): string {
    if (results.length === 0) return "";

    const lines = [`[[AIO工具调用结果信息汇总:`];

    results.forEach((result, index) => {
      const statusIcon =
        result.status === "success" ? "✅ SUCCESS" : "❌ ERROR";
      lines.push(`### 结果 ${index + 1}`);
      lines.push(`- 工具名称: ${result.toolName}`);
      lines.push(`- 执行状态: ${statusIcon}`);
      lines.push(`- 返回内容: ${result.result}`);
      if (index < results.length - 1) {
        lines.push(""); // 多个结果之间空一行
      }
    });

    lines.push(`AIO工具调用结果结束]]`);

    return lines.join("\n");
  }

  /**
   * 生成单个 VCP 工具请求块
   */
  public formatToolRequest(
    toolId: string,
    command: string,
    args: Record<string, any>
  ): string {
    const lines = [TOOL_REQUEST_START];
    lines.push(buildArgBlock("tool_name", toolId) + ",");
    lines.push(buildArgBlock("command", command) + ",");

    const argKeys = Object.keys(args);
    argKeys.forEach((key, index) => {
      const value = args[key];
      const valStr =
        typeof value === "object" ? JSON.stringify(value) : String(value);
      const suffix = index === argKeys.length - 1 ? "" : ",";
      lines.push(buildArgBlock(key, valStr) + suffix);
    });

    lines.push(TOOL_REQUEST_END);
    return lines.join("\n");
  }
}
