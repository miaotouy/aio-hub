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

import type { MethodMetadata } from "@/services/types";
import { toolCatalog } from "@/services/tool-catalog";
import { backendToolsClient } from "@/services/backend-tools-client";
import { useToolsStore } from "@/stores/tools";
import { generateVcpUsageInstructions } from "../../../shared/tool-calling/vcp-definitions";
import type { ToolMacroSelection } from "../../../backend/chat/macro-engine/macros/tools";

/**
 * 安全获取 toolsStore，在非 Pinia 环境（如 Vitest / Bun 脚本）下优雅降级
 */
function getToolsStoreSafe() {
  try {
    return useToolsStore();
  } catch {
    return null;
  }
}

type DiscoveredToolMethods = {
  toolId: string;
  toolName: string;
  toolDescription?: string;
  version?: string;
  icon?: any;
  factoryId?: string;
  methods: MethodMetadata[];
  settingsSchema?: any[];
  settingsFields?: import("@/shared/runtime/tool-settings").ToolSettingField[];
};

type DiscoveredExtension = {
  id: string;
  name: string;
  description?: string;
  icon?: any;
  hasContext: boolean;
};

type GeneratePromptOptions = ToolMacroSelection;

export function createToolDiscoveryService(): {
  generatePrompt(options: GeneratePromptOptions): Promise<string>;
  /**
   * 获取协议使用说明
   */
  getInstructions(protocol?: string): string;
  /**
   * 收集所有已启用工具或扩展提供的额外 Prompt 上下文
   */
  getAgentContexts(options: ToolMacroSelection): Promise<string>;
  getDiscoveredMethods(
    filter?: (method: MethodMetadata) => boolean
  ): DiscoveredToolMethods[];
  getDiscoveredExtensions(): DiscoveredExtension[];
} {
  function getDiscoveredExtensions(): DiscoveredExtension[] {
    const allTools = toolCatalog.list();
    const toolsStore = getToolsStoreSafe();

    return allTools
      .filter((ext) => ext.enabled && ext.hasContext)
      .map((ext) => {
        const toolConfig = toolsStore?.tools?.find((t: any) =>
          t.path.includes(ext.id)
        );
        return {
          id: ext.id,
          name: ext.name || ext.id,
          description: ext.description,
          icon: toolConfig?.icon,
          hasContext: true,
        };
      });
  }

  function getDiscoveredMethods(
    filter?: (method: MethodMetadata) => boolean
  ): DiscoveredToolMethods[] {
    const allTools = toolCatalog.list();
    const toolsStore = getToolsStoreSafe();
    const discovered: DiscoveredToolMethods[] = [];

    for (const tool of allTools) {
      // 如果工具明确标记为禁用（通常是插件），则跳过
      if ((tool as any).enabled === false) {
        continue;
      }

      const callableMethods = tool.methods.filter(
        (method) => method.agentCallable === true && (!filter || filter(method))
      );

      if (callableMethods.length === 0) {
        continue;
      }

      // 尝试从 toolsStore 获取图标
      const toolConfig = toolsStore?.tools?.find((t: any) =>
        t.path.includes(tool.id)
      );

      discovered.push({
        toolId: tool.id,
        toolName: tool.name || tool.id,
        toolDescription: tool.description,
        version: toolConfig?.version,
        icon: toolConfig?.icon,
        factoryId: tool.factoryId,
        settingsFields: tool.settingsFields,
        methods: callableMethods.map((m) => ({
          ...m,
          toolName: tool.name || tool.id,
        })),
      });
    }

    return discovered;
  }

  async function generatePrompt(
    options: GeneratePromptOptions
  ): Promise<string> {
    return (
      await backendToolsClient.describeAgent({
        ...options,
        kind: "definitions",
      })
    ).text;
  }
  function getInstructions(protocol: string = "vcp"): string {
    if (protocol !== "vcp")
      throw new Error("工具调用协议尚未接入：" + protocol);
    return generateVcpUsageInstructions();
  }
  async function getAgentContexts(
    options: ToolMacroSelection
  ): Promise<string> {
    return (
      await backendToolsClient.describeAgent({ ...options, kind: "context" })
    ).text;
  }

  return {
    generatePrompt,
    getInstructions,
    getAgentContexts,
    getDiscoveredMethods,
    getDiscoveredExtensions,
  };
}
