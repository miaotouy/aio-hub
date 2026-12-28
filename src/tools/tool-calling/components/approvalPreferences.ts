// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { MethodMetadata } from "@/services/types";
import type { ToolCallConfig } from "@/shared/agents/types";
import { isRuleApproved } from "@/shared/tool-calling/method-policy";
import { usesSkillPageApproval } from "@/shared/skills/agent-access";
import { MEDIA_AGENT_TOOL_ID } from "@/shared/runtime/media-generation";

export function usesGeneralApproval(id: string, method: MethodMetadata) {
  return (
    method.approval !== "always" &&
    id !== "process" &&
    !usesSkillPageApproval(id, method.name)
  );
}

export function approvalHint(
  config: ToolCallConfig | undefined,
  id: string,
  name?: string
) {
  const saved = config?.autoApproveTools?.[id];
  if (!name) {
    if (saved) return "已保存工具放行";
    return saved === undefined &&
      id !== MEDIA_AGENT_TOOL_ID &&
      config?.defaultAutoApprove
      ? "跟随默认放行，点击可另存工具放行"
      : "点击保存工具放行";
  }
  if (config?.autoApproveMethods?.[id + "_" + name]) return "已保存方法放行";
  if (
    config &&
    isRuleApproved({ ...config, mode: "auto", approveAll: false }, id, name)
  )
    return saved
      ? "跟随工具放行，点击可另存方法放行"
      : "跟随默认放行，点击可另存方法放行";
  return "点击保存方法放行";
}

export function skillApprovalLocation(name: string) {
  return {
    sectionId: "abilities.skills",
    settingId:
      name === "skill_get"
        ? "skillAccess.read"
        : name === "skill_create"
          ? "skillAccess.create"
          : "skillAccess.update",
  } as const;
}
