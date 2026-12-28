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

import { ContextDependencyError } from "../../../../shared/chat/context-errors";
import type { ToolAgentReference } from "../../../../shared/runtime/tools";
import type { MacroContext } from "../../../../shared/chat/macros/context";
import { generateVcpToolDefinitions } from "../../../../shared/tool-calling/vcp-definitions";
import type { MacroRegistry } from "../runtime/registry";
import {
  MacroPhase,
  MacroType,
} from "../../../../shared/chat/macros/definitions";
import type { MacroDefinition } from "../../../../shared/chat/macros/definitions";

export interface ToolMacroSelection {
  sessionId?: string;
  agent: ToolAgentReference;
  includeToolIds?: string[];
}
export interface ToolMacroPorts {
  generatePrompt(options: ToolMacroSelection): string | Promise<string>;
  getInstructions(protocol?: string): string | Promise<string>;
  getAgentContexts(options: ToolMacroSelection): Promise<string>;
  getSkillList?(): string;
}
async function requiredContext(
  action: () => string | Promise<string>
): Promise<string> {
  try {
    return await action();
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") throw error;
    throw new ContextDependencyError(
      error instanceof Error
        ? error.message
        : "工具上下文读取失败，请刷新智能体后重试",
      { cause: error }
    );
  }
}

export function registerToolMacros(
  registry: MacroRegistry,
  toolDiscovery: ToolMacroPorts
): void {
  const definitionsFor = async (
    context: MacroContext,
    includeToolIds?: string[]
  ) => {
    const registered = await requiredContext(() =>
      toolDiscovery.generatePrompt({
        agent: {
          id: context.agent?.id ?? "",
          expectedRevision: context.agent?.repositoryRevision,
        },
        includeToolIds,
      })
    );
    const runtime = context.chatRuntimeTools?.filter(
      (tool) => !includeToolIds?.length || includeToolIds.includes(tool.toolId)
    );
    if (!runtime?.length) return registered;
    return [registered, generateVcpToolDefinitions(runtime)]
      .filter(Boolean)
      .join("\n\n---\n\n");
  };
  const toolMacros: MacroDefinition[] = [
    {
      name: "tool_prompt",
      type: MacroType.VALUE,
      phase: MacroPhase.SUBSTITUTE,
      description: "注入当前智能体的文本工具定义与调用说明",
      acceptsArgs: false,
      priority: 95,
      supported: true,
      contextFree: false,
      execute: async (context) => {
        if (context.suppressTools) return "";
        const definitions = await definitionsFor(context);
        if (!definitions.trim()) return "";
        const instructions = await requiredContext(() =>
          toolDiscovery.getInstructions(
            context.agent?.toolCallConfig?.protocol || "vcp"
          )
        );
        return [definitions, instructions].filter(Boolean).join("\n");
      },
    },
    {
      name: "skill_list",
      type: MacroType.VALUE,
      phase: MacroPhase.SUBSTITUTE,
      description: "列出当前智能体已绑定的技能及用途",
      example: "{{skill_list}}",
      acceptsArgs: false,
      priority: 91,
      supported: true,
      contextFree: false,
      execute: (context) =>
        context.suppressTools === "all"
          ? ""
          : (toolDiscovery.getSkillList?.() ?? ""),
    },
    {
      name: "tools",
      type: MacroType.VALUE,
      phase: MacroPhase.SUBSTITUTE,
      description:
        "注入当前 Agent 可用工具定义。支持通过参数指定工具 ID 列表（无视启用开关）",
      example: "{{tools::toolId1::toolId2}}",
      acceptsArgs: true,
      priority: 95,
      supported: true,
      contextFree: false,
      execute: async (context, args) => {
        if (context.suppressTools) return "";
        const includeToolIds =
          args && args.length > 0
            ? args.map((a) => a.trim()).filter(Boolean)
            : undefined;

        return definitionsFor(context, includeToolIds);
      },
    },
    {
      name: "tool_usage",
      type: MacroType.VALUE,
      phase: MacroPhase.SUBSTITUTE,
      description: "注入当前工具调用协议的使用说明（如 VCP 格式说明）",
      example: "{{tool_usage}}",
      acceptsArgs: false,
      priority: 92,
      supported: true,
      contextFree: false,
      execute: async (context) => {
        if (context.suppressTools) return "";
        const config = context.agent?.toolCallConfig;
        return requiredContext(() =>
          toolDiscovery.getInstructions(config?.protocol || "vcp")
        );
      },
    },
    {
      name: "tool_context",
      dynamic: true,
      type: MacroType.VALUE,
      phase: MacroPhase.SUBSTITUTE,
      description:
        "注入当前已启用工具的实时运行时上下文。支持通过参数指定工具 ID 列表",
      example: "{{tool_context::toolId1}}",
      acceptsArgs: true,
      priority: 90,
      supported: true,
      contextFree: false,
      execute: async (context, args) => {
        if (context.suppressTools === "all") return "";
        const includeToolIds =
          args && args.length > 0
            ? args.map((a) => a.trim()).filter(Boolean)
            : undefined;

        return requiredContext(() =>
          toolDiscovery.getAgentContexts({
            sessionId: context.detail?.id ?? context.index?.id,
            agent: {
              id: context.agent?.id ?? "",
              expectedRevision: context.agent?.repositoryRevision,
            },
            includeToolIds,
          })
        );
      },
    },
  ];

  registry.registerMany(toolMacros);
}
