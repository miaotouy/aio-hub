// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolCallConfig } from "../agents/types";
import { needsExplicitProcessBinding } from "../runtime/process-settings";
import {
  MEDIA_AGENT_TOOL_ID,
  requiresExplicitMediaMethod,
} from "../runtime/media-generation";
import {
  requiresExplicitSkillScript,
  type AgentSkillAccess,
} from "../skills/agent-access";
import type { SkillCatalogEntry } from "../runtime/skills";

// Shared decisions for the role editor and runtime. The backend owns the saved policy.
export function isAgentMethodEnabled(
  policy: Pick<ToolCallConfig, "methodToggles">,
  toolId: string,
  method: string
) {
  return (
    policy.methodToggles?.[`${toolId}_${method}`] ??
    (!needsExplicitProcessBinding(toolId, method) &&
      !requiresExplicitSkillScript(toolId, method) &&
      !requiresExplicitMediaMethod(toolId, method))
  );
}
export function isRuleApproved(
  policy: Pick<
    ToolCallConfig,
    | "approveAll"
    | "mode"
    | "autoApproveMethods"
    | "autoApproveTools"
    | "defaultAutoApprove"
  >,
  toolId: string,
  method: string
): boolean {
  return (
    policy.approveAll === true ||
    (policy.mode === "auto" &&
      ((policy.autoApproveMethods?.[`${toolId}_${method}`] ?? false) ||
        (policy.autoApproveTools?.[toolId] ??
          (toolId !== MEDIA_AGENT_TOOL_ID &&
            !requiresExplicitMediaMethod(toolId, method) &&
            policy.defaultAutoApprove))))
  );
}

/** Only entries that are installed, enabled and bound to this role count. */
export function skillMethodAvailable(
  method: string,
  access: AgentSkillAccess | undefined,
  boundSkills: readonly SkillCatalogEntry[]
) {
  if (method === "skill_create") return access?.allowCreate === true;
  if (method === "skill_update")
    return (
      access?.allowUpdate === true &&
      boundSkills.some((skill) => skill.source === "user")
    );
  return boundSkills.length > 0;
}
