// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { computed, ref, watch } from "vue";
import { invokeSkill } from "@/services/backend-skills-client";
import { skillBinding } from "@/shared/skills/agent-access";
import type { ChatAgent, ToolCallConfig } from "@/shared/agents/types";
import { resolveChannelToolHandling } from "@/shared/chat/channel-tool-handling";
import { nativeToolSupport } from "@/shared/chat/native-tool-adapter";
import { chatRuntimeTools } from "@/shared/tool-calling/chat-runtime";
import { nativeDirectory } from "@/shared/tool-calling/native-directory";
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
import type { LlmProfile } from "@/types/llm-profiles";

export function createNativeDirectoryPreview(
  catalog: ToolDefinitionInput[],
  agent: Pick<ChatAgent, "toolCallConfig" | "parameters" | "knowledgeAccess">,
  allowVisualPreview?: boolean,
  boundSkills?: SkillCatalogEntry[]
) {
  const config = agent.toolCallConfig;
  const authorize = createToolPreview(
    catalog,
    config,
    allowVisualPreview,
    boundSkills
  );
  const tools = catalog.map(authorize).filter((tool) => tool.methods.length);
  const runtime = chatRuntimeTools(
    config,
    agent.parameters?.contextCompression?.enabled === true
  );
  return {
    ...nativeDirectory([...tools, ...runtime], config, agent.knowledgeAccess),
    tools,
  };
}

export function nativePreviewSupport(
  profile: LlmProfile | undefined,
  modelId: string,
  vcpWsUrl?: string
) {
  if (!profile?.models.some((model) => model.id === modelId))
    return { warning: "请先选择可用的对话渠道与模型。" } as const;
  const { handling, isVcpTextChannel } = resolveChannelToolHandling(
    profile,
    vcpWsUrl
  );
  if (
    !isVcpTextChannel &&
    (handling.callConsumer !== "aio" ||
      !["transparent", "none"].includes(handling.upstreamProtocol))
  )
    return { warning: "请在模型渠道选择由 AIO 执行工具的通道。" } as const;
  return nativeToolSupport(profile, modelId, isVcpTextChannel);
}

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
