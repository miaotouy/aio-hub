// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { computed, ref, watch } from "vue";
import { invokeSkill } from "@/services/backend-skills-client";
import { skillBinding } from "@/shared/skills/agent-access";
import type { ToolCallConfig } from "@/shared/agents/types";
import {
  SKILL_AGENT_TOOL_ID,
  type SkillCatalogEntry,
} from "@/shared/runtime/skills";
import {
  isAgentMethodEnabled,
  skillMethodAvailable,
} from "@/shared/tool-calling/method-policy";
import { applyToolMethodOverride } from "@/shared/tool-calling/native-declarations";
import { visibleToolMethods } from "@/shared/tool-calling/native-parameters";
import type { ToolDefinitionInput } from "@/shared/tool-calling/protocol";

/** 工具详情与投递页预览共用角色草稿，按方法权限和可见范围筛选。 */
export function createToolPreview(
  catalog: ToolDefinitionInput[],
  config?: ToolCallConfig,
  allowVisualPreview?: boolean,
  boundSkills: SkillCatalogEntry[] = []
) {
  const methodIsEnabled = (toolId: string, name: string) =>
    isAgentMethodEnabled(config ?? {}, toolId, name);
  const canSaveResult =
    !!config?.enabled &&
    (config.toolToggles?.["aio-file-operator"] ?? config.defaultToolEnabled) &&
    methodIsEnabled("aio-file-operator", "write") &&
    catalog.some(
      (t) =>
        t.toolId === "aio-file-operator" &&
        t.methods.some((m) => m.name === "write")
    );
  return function authorizedDefinition(
    tool: ToolDefinitionInput
  ): ToolDefinitionInput {
    const { toolId } = tool;
    const override = config?.overrides?.[toolId];
    const toolDescription = override?.enabled
      ? override.description || tool.toolDescription
      : tool.toolDescription;
    const descriptionOverride =
      toolDescription !== tool.toolDescription ? toolDescription : undefined;
    const enabled =
      config?.enabled &&
      (config.toolToggles?.[toolId] ?? config.defaultToolEnabled);
    const methods = enabled
      ? tool.methods
          .filter(
            (method) =>
              methodIsEnabled(toolId, method.name) &&
              (!method.requiresVisualPreview || allowVisualPreview) &&
              (toolId !== SKILL_AGENT_TOOL_ID ||
                skillMethodAvailable(
                  method.name,
                  config.skillAccess,
                  boundSkills
                ))
          )
          .map((method) =>
            applyToolMethodOverride(
              method,
              config.overrides?.[`${toolId}:${method.name}`],
              descriptionOverride
            )
          )
      : [];
    return visibleToolMethods(
      {
        ...tool,
        toolName: (override?.enabled && override.displayName) || tool.toolName,
        toolDescription,
        methods,
      },
      config,
      canSaveResult
    );
  };
}

/** undefined 表示绑定的技能目录尚未读到，预览暂时无法确定可用方法。 */
export function usePreviewSkills(
  getConfig: () => ToolCallConfig | undefined,
  active: () => boolean,
  onError?: () => void
) {
  const catalog = ref<SkillCatalogEntry[]>();
  const needed = computed(() => {
    const config = getConfig();
    return (
      active() &&
      config?.enabled &&
      (config.toolToggles?.[SKILL_AGENT_TOOL_ID] ??
        config.defaultToolEnabled) &&
      Object.keys(config.skillAccess?.bindings ?? {}).some((name) =>
        skillBinding(config.skillAccess, name)
      )
    );
  });
  watch(
    needed,
    async (load) => {
      if (!load || catalog.value) return;
      try {
        catalog.value = await invokeSkill<SkillCatalogEntry[]>(
          "get_skill_agent_catalog"
        );
      } catch {
        onError?.();
      }
    },
    { immediate: true }
  );
  return computed(() =>
    needed.value
      ? catalog.value?.filter((skill) =>
          skillBinding(getConfig()?.skillAccess, skill.name)
        )
      : []
  );
}
