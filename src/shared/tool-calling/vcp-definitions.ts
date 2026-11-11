// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import type { MethodMetadata, MethodParameter } from "../../services/types";
import type { ToolDefinitionInput } from "../../tools/tool-calling/core/protocols/base";

const TOOL_REQUEST_START = "<<<[TOOL_REQUEST]>>>";
const TOOL_REQUEST_END = "<<<[END_TOOL_REQUEST]>>>";
export const TOOL_DEFINITION_START = "<<<[TOOL_DEFINITION]>>>";
export const TOOL_DEFINITION_END = "<<<[END_TOOL_DEFINITION]>>>";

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

export function buildArgBlock(key: string, value: string): string {
  return `${key}:「始」${sanitizeValue(value)}「末」`;
}

function pickCommandName(method: MethodMetadata): string {
  return method.protocolConfig?.vcpCommand?.trim() || method.name;
}

function buildParamDescription(param: MethodParameter): string {
  const parts: string[] = [];
  const typeStr = param.type || "any";
  const requiredStr = param.required !== false ? "必填" : "可选";

  parts.push(`(${typeStr}, ${requiredStr})`);

  if (param.required === false && param.defaultValue !== undefined) {
    parts.push(`默认值: ${param.defaultValue}`);
  }

  if (param.description) {
    parts.push(param.description);
  }
  return parts.join(" ");
}

export function buildMethodDescription(
  method: MethodMetadata,
  toolId: string
): string {
  const command = pickCommandName(method);

  const lines: string[] = [];

  // VCP 协议支持 tool_name 和 command 分离，无论是本地还是分布式都使用相同格式
  lines.push(buildArgBlock("tool_name", toolId));
  lines.push(buildArgBlock("command", command));

  // 每个参数展开为独立的 VCP 字段行，而非 JSON 序列化
  for (const param of method.parameters) {
    lines.push(buildArgBlock(param.name, buildParamDescription(param)));
  }

  return lines.join("\n");
}

export function generateVcpToolDefinitions(
  input: ToolDefinitionInput[]
): string {
  const sections: string[] = [];

  for (const tool of input) {
    const toolName = tool.toolName;
    const toolDescription = tool.toolDescription?.trim();
    const toolMethods = tool.methods.filter((m) => m.agentCallable);

    if (toolMethods.length === 0) {
      continue;
    }

    const header = [`工具显示名称：${toolName}`];
    if (toolDescription) {
      header.push(`工具模块描述：${toolDescription}`);
    }

    const methodBlocks: string[] = [];
    for (const method of toolMethods) {
      const description = method.description?.trim() || "无描述";
      const example = method.example?.trim();
      const body = buildMethodDescription(method, tool.toolId);

      const blockLines = [`指令描述：${description}`];
      if (example) {
        blockLines.push(`指令示例：${example}`);
      }
      blockLines.push("", TOOL_DEFINITION_START, body, TOOL_DEFINITION_END);

      methodBlocks.push(blockLines.join("\n"));
    }

    const toolSection = [...header, "", ...methodBlocks].join("\n\n");

    sections.push(toolSection);
  }

  return sections.join("\n\n---\n\n");
}

export function generateVcpUsageInstructions(): string {
  return [
    "## 工具调用格式 (VCP 协议)",
    "当你需要调用工具时，请严格按照以下格式输出。你可以选择单次调用或批量调用格式。",
    "",
    "### 1. 单次调用格式",
    TOOL_REQUEST_START,
    "tool_name:「始」工具名「末」,",
    "command:「始」指令名「末」,",
    "参数名:「始」参数值「末」",
    TOOL_REQUEST_END,
    "",
    "### 2. 相同工具批量调用格式 (支持在同一个块内执行多个指令)",
    TOOL_REQUEST_START,
    "tool_name:「始」工具名「末」,",
    "command1:「始」第一个指令「末」,",
    "参数A1:「始」值「末」,",
    "command2:「始」第二个指令「末」,",
    "参数A2:「始」值「末」",
    TOOL_REQUEST_END,
    "",
    "### 3. 注意事项",
    "1. **围栏原则**：所有参数值必须被 :「始」和 「末」 完整包裹。",
    "2. **工具名**：必须提供正确的 tool_name。",
    "3. **指令名**：如果工具包含多个方法，必须通过 command 参数指定。批量调用时使用 command1, command2...",
    "4. **内容保护 (重要)**：",
    "   - 如果参数值本身包含 VCP 协议字符（如「始」、「末」），**必须**使用转义围栏：`参数:「始ESCAPE」内容「末ESCAPE」`。",
    "   - 参数值中引用完整 VCP 请求时，使用 `参数:「始ESCAPE」<<<[TOOL_REQUEST_ESCAPE]>>> ... <<<[END_TOOL_REQUEST_ESCAPE]>>>「末ESCAPE」`，提取参数后还原为标准请求字面量。",
  ].join("\n");
}
