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

import { computed, type Ref, type ComputedRef } from "vue";
import { roleToolSettings } from "../components/roleToolSettings";
import type { MethodMetadata } from "@/services/types";

export interface DiscoveredToolMethods {
  toolId: string;
  toolName: string;
  toolDescription?: string;
  icon?: any;
  factoryId?: string;
  methods: MethodMetadata[];
  settingsSchema?: any[];
  settingsFields?: import("@/shared/runtime/tool-settings").ToolSettingField[];
}

export function toolSource(tool: Pick<DiscoveredToolMethods, "factoryId">) {
  if (tool.factoryId === "vcp-bridge") return "VCP";
  if (tool.factoryId?.startsWith("plugin:")) return "插件";
  return tool.factoryId ? "扩展" : "内置";
}

/**
 * 工具搜索优先级权重
 */
const SCORE_WEIGHTS = {
  TOOL_NAME_EXACT: 100,
  TOOL_NAME_PREFIX: 80,
  TOOL_ID_EXACT: 70,
  TOOL_NAME_CONTAINS: 60,
  TOOL_ID_CONTAINS: 50,
  METHOD_NAME_CONTAINS: 40,
  TOOL_DESC_CONTAINS: 30,
  METHOD_DESC_CONTAINS: 20,
};

export function useToolSearch(
  tools: Ref<DiscoveredToolMethods[]> | ComputedRef<DiscoveredToolMethods[]>,
  searchQuery: Ref<string>
) {
  const calcToolScore = (
    tool: DiscoveredToolMethods,
    query: string
  ): number => {
    const tName = tool.toolName.toLowerCase();
    const tId = tool.toolId.toLowerCase();
    const tDesc = (tool.toolDescription || "").toLowerCase();

    let maxScore = 0;

    // 1. 工具名称匹配
    if (tName === query) {
      maxScore = Math.max(maxScore, SCORE_WEIGHTS.TOOL_NAME_EXACT);
    } else if (tName.startsWith(query)) {
      maxScore = Math.max(maxScore, SCORE_WEIGHTS.TOOL_NAME_PREFIX);
    } else if (tName.includes(query)) {
      maxScore = Math.max(maxScore, SCORE_WEIGHTS.TOOL_NAME_CONTAINS);
    }

    // 2. 工具 ID 匹配
    if (tId === query) {
      maxScore = Math.max(maxScore, SCORE_WEIGHTS.TOOL_ID_EXACT);
    } else if (tId.includes(query)) {
      maxScore = Math.max(maxScore, SCORE_WEIGHTS.TOOL_ID_CONTAINS);
    }

    // 3. 方法匹配
    for (const method of tool.methods) {
      const mName = method.name.toLowerCase();
      const mDisplayName = (method.displayName || "").toLowerCase();
      const mDesc = (method.description || "").toLowerCase();

      if (mName.includes(query) || mDisplayName.includes(query)) {
        maxScore = Math.max(maxScore, SCORE_WEIGHTS.METHOD_NAME_CONTAINS);
      }

      if (mDesc.includes(query)) {
        maxScore = Math.max(maxScore, SCORE_WEIGHTS.METHOD_DESC_CONTAINS);
      }
    }

    // 4. 工具描述匹配
    if (tDesc.includes(query)) {
      maxScore = Math.max(maxScore, SCORE_WEIGHTS.TOOL_DESC_CONTAINS);
    }

    const settings = roleToolSettings(tool);
    if (
      settings &&
      (settings.fields.some(({ name, label, description }) =>
        [name, label, description].some((v) => v?.toLowerCase().includes(query))
      ) ||
        settings.schema.some(({ label, hint, keywords }) =>
          [label, hint, keywords].some((v) => v?.toLowerCase().includes(query))
        ))
    )
      maxScore = Math.max(maxScore, SCORE_WEIGHTS.METHOD_NAME_CONTAINS);
    return maxScore;
  };

  const filteredTools = computed(() => {
    const query = searchQuery.value.trim().toLowerCase();
    if (!query) return tools.value;

    return tools.value
      .map((tool) => ({
        tool,
        score: calcToolScore(tool, query),
      }))
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score)
      .map((item) => item.tool);
  });

  return {
    filteredTools,
  };
}
