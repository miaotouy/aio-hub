// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolCallConfig } from "../agents/types";
import { SKILL_AGENT_TOOL_ID as id } from "../runtime/skills";

export interface AgentSkillAccess {
  bindings: Record<string, { enabled: boolean; autoApprove?: boolean }>;
  autoInject?: boolean;
  allowCreate?: boolean;
  allowUpdate?: boolean;
  reviewLegacy?: boolean;
}
export function requiresExplicitSkillScript(
  toolId: string,
  method: string
): boolean {
  return toolId === id && method === "skill_run_script";
}
export function usesSkillPageApproval(toolId: string, method: string): boolean {
  return (
    toolId === id &&
    ["skill_get", "skill_create", "skill_update"].includes(method)
  );
}
export function isSkillBindingId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[a-zA-Z0-9_-]{1,64}$/.test(value) &&
    value !== "_bundles"
  );
}
export function skillBinding(
  access: AgentSkillAccess | undefined,
  skillId: string
) {
  const bindings = access?.bindings;
  return isSkillBindingId(skillId) &&
    bindings &&
    Object.prototype.hasOwnProperty.call(bindings, skillId) &&
    bindings[skillId]?.enabled === true
    ? bindings[skillId]
    : undefined;
}

/** Only explicit legacy grants identify a concrete skill. Default grants need review. */
export function migrateSkillAgentConfig(
  config: ToolCallConfig | undefined
): boolean {
  if (!config) return false;
  const prefix = `${id}_activate_`;
  const methods = Object.entries(config.methodToggles ?? {}).filter(([key]) =>
    key.startsWith(prefix)
  );
  const approvals = Object.keys(config.autoApproveMethods ?? {}).filter((key) =>
    key.startsWith(prefix)
  );
  const overrides = Object.keys(config.overrides ?? {}).filter((key) =>
    key.startsWith(`${id}:activate_`)
  );
  // Before the aggregate skill tool, each skill had its own tool switch.
  const standalone = Object.entries(config.toolToggles ?? {}).flatMap(
    ([toolId, enabled]) => {
      const skill = toolId.slice("skill:".length);
      return toolId !== id &&
        toolId.startsWith("skill:") &&
        isSkillBindingId(skill) &&
        typeof enabled === "boolean"
        ? [{ toolId, skill, enabled }]
        : [];
    }
  );
  let changed = Boolean(
    methods.length || approvals.length || overrides.length || standalone.length
  );
  const active =
    config.enabled === true &&
    (config.toolToggles?.[id] ?? config.defaultToolEnabled) === true;
  if (config.skillAccess === undefined && (active || changed)) {
    const grants = new Map<
      string,
      { enabled: boolean; autoApprove: boolean }
    >();
    const defaultApproval =
      (config.autoApproveTools?.[id] ?? config.defaultAutoApprove) === true;
    for (const [key, enabled] of methods) {
      const skill = key.slice(prefix.length);
      if (isSkillBindingId(skill) && typeof enabled === "boolean")
        grants.set(skill, {
          enabled: active && enabled,
          autoApprove:
            config.mode === "auto" &&
            (defaultApproval || config.autoApproveMethods?.[key] === true),
        });
    }
    for (const key of approvals) {
      const skill = key.slice(prefix.length);
      if (
        active &&
        !grants.has(skill) &&
        isSkillBindingId(skill) &&
        config.autoApproveMethods?.[key] === true
      ) {
        grants.set(skill, {
          enabled: true,
          autoApprove: config.mode === "auto",
        });
      }
    }
    if ([...grants.values()].some((grant) => grant.enabled)) {
      const methodToggles = (config.methodToggles ??= {});
      methodToggles[`${id}_skill_run_script`] ??= true;
    }
    for (const { toolId, skill, enabled } of standalone) {
      if (grants.has(skill)) continue;
      const activate = `${toolId}_activate`;
      grants.set(skill, {
        enabled: enabled && config.methodToggles?.[activate] !== false,
        autoApprove:
          config.mode === "auto" &&
          (config.autoApproveTools?.[toolId] === true ||
            config.autoApproveMethods?.[activate] === true),
      });
    }
    config.skillAccess = {
      bindings: Object.fromEntries(grants),
      reviewLegacy: active || standalone.length > 0,
    };
    changed = true;
  }
  for (const [key] of methods) delete config.methodToggles![key];
  for (const key of approvals) delete config.autoApproveMethods![key];
  for (const key of overrides) delete config.overrides![key];
  for (const { toolId } of standalone) {
    delete config.toolToggles[toolId];
    delete config.autoApproveTools?.[toolId];
    delete config.methodToggles?.[toolId + "_activate"];
    delete config.autoApproveMethods?.[toolId + "_activate"];
    delete config.overrides?.[toolId];
    delete config.overrides?.[toolId + ":activate"];
  }
  return changed;
}
