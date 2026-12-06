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

import { readVcpFields } from "./vcp-fields";
import { scanVcpToolRequests } from "./vcp-request-scan";
import { wrapToolResultBatch } from "../../utils/vcpToolBatch";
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
import type { ParsedToolRequest, ToolExecutionResult } from "./types";
import type { ToolCallingProtocol } from "./protocol";

const TOOL_REQUEST_START = "<<<[TOOL_REQUEST]>>>";
const TOOL_REQUEST_END = "<<<[END_TOOL_REQUEST]>>>";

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
  const { fields, pending, remaining } = readVcpFields(content);
  const allParams = Object.fromEntries(
    Object.entries(fields).map(([key, value]) => [key, sanitizeValue(value)])
  );
  const errors: string[] = [];
  if (pending && !(pending.key in allParams)) {
    allParams[pending.key] = sanitizeValue(pending.value.trimEnd());
    errors.push(`参数 "${pending.key}" 未正确闭合（缺少「末」）`);
  } else if (remaining && !remaining.startsWith(",") && !pending) {
    errors.push(`发现无法解析的文本内容: "${remaining.slice(0, 20)}..."`);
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

    const requests: ParsedToolRequest[] = [];
    let requestIndex = 0;
    for (const block of scanVcpToolRequests(normalizeLineBreaks(finalText))) {
      if (!block.closed) {
        this.logger.warn("发现未闭合的工具请求块，已丢弃", {
          blockStart: block.start,
        });
        continue;
      }
      requests.push(
        ...parseSingleToolRequest(
          block.raw,
          block.raw.slice(TOOL_REQUEST_START.length, -TOOL_REQUEST_END.length),
          requestIndex++
        )
      );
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

    return wrapToolResultBatch(lines.join("\n"));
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
