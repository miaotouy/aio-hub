// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { needsExplicitProcessBinding } from "../../shared/runtime/process-settings";
import type { ApprovalConversationContext } from "../../shared/chat/approval-context";
import {
  DEFAULT_DECISION_ARBITRATION_CONFIG,
  type DecisionArbitrationConfig,
} from "../../services/decision-arbiter/types";
import type {
  ToolArguments,
  ToolAgentReference,
} from "../../shared/runtime/tools";
import {
  DEFAULT_TOOL_CALL_CONFIG,
  type ChatAgent,
} from "../../shared/agents/types";
import { isAgentId } from "../../shared/agents/identity";
import { normalizeAgentKnowledgeAccess } from "../../shared/agents/knowledge-access";
import {
  isProcessPermissions,
  type ProcessPermissions,
} from "../../shared/runtime/process-permissions";
import {
  MEDIA_AGENT_TOOL_ID,
  requiresExplicitMediaMethod,
} from "../../shared/runtime/media-generation";
import { SKILL_AGENT_TOOL_ID } from "../../shared/runtime/skills";
import {
  migrateSkillAgentConfig,
  requiresExplicitSkillScript,
} from "../../shared/skills/agent-access";
import type { ToolCallContext } from "./types";
import { ToolRuntimeError, assertArguments } from "./types";

/** Backend-owned acceptance snapshot. Never accepted from a renderer. */
export interface ToolAgentPolicy {
  decisionArbitration?: DecisionArbitrationConfig;
  enabled: boolean;
  mode: "auto" | "manual";
  approveAll?: boolean;
  toolToggles: Record<string, boolean>;
  methodToggles?: Record<string, boolean>;
  autoApproveTools: Record<string, boolean>;
  autoApproveMethods?: Record<string, boolean>;
  defaultToolEnabled: boolean;
  defaultAutoApprove: boolean;
  timeout: number;
  toolSettings?: Record<string, ToolArguments>;
  processPermissions?: ProcessPermissions;
}
export interface AgentToolAdmission {
  /** Backend generation branch context, frozen with admission. */
  recentUserMessage?: string;
  conversation?: ApprovalConversationContext;
  agent: NonNullable<ToolCallContext["agent"]>;
  policy: ToolAgentPolicy;
}
export interface ToolAgentRepository {
  get(id: string): Promise<ChatAgent | null>;
}
export function validateAgentReference(value: ToolAgentReference) {
  assertArguments(value);
  if (
    !isAgentId(value.id) ||
    Object.keys(value).some(
      (key) => !["id", "expectedRevision"].includes(key)
    ) ||
    (value.expectedRevision !== undefined &&
      (!Number.isSafeInteger(value.expectedRevision) ||
        value.expectedRevision < 1))
  )
    throw new ToolRuntimeError(
      "INVALID_AGENT_REFERENCE",
      "请选择已保存的智能体版本"
    );
}
export async function resolveSavedAgent(
  repository: ToolAgentRepository | undefined,
  reference: ToolAgentReference
): Promise<ChatAgent> {
  validateAgentReference(reference);
  reference = structuredClone(reference);
  if (!repository)
    throw new ToolRuntimeError(
      "AGENT_REPOSITORY_UNAVAILABLE",
      "智能体仓储尚未就绪"
    );
  const agent = await repository.get(reference.id);
  if (!agent)
    throw new ToolRuntimeError(
      "AGENT_NOT_FOUND",
      "智能体已删除或尚未保存，请重新选择"
    );
  const revision = agent.repositoryRevision;
  if (
    typeof revision !== "number" ||
    !Number.isSafeInteger(revision) ||
    revision < 1
  )
    throw new ToolRuntimeError(
      "INVALID_AGENT_REVISION",
      "智能体保存版本无效，请刷新后重试"
    );
  if (
    reference.expectedRevision !== undefined &&
    reference.expectedRevision !== revision
  )
    throw new ToolRuntimeError(
      "AGENT_VERSION_CONFLICT",
      "智能体配置已更新，请刷新后重新发起调用"
    );
  return structuredClone(agent);
}
export async function admitSavedAgent(
  repository: ToolAgentRepository | undefined,
  id: string
): Promise<AgentToolAdmission> {
  return admitAgentSnapshot(await resolveSavedAgent(repository, { id }));
}
export function admitAgentSnapshot(agent: ChatAgent): AgentToolAdmission {
  const revision = agent.repositoryRevision!;
  const saved = agent.toolCallConfig;
  assertArguments(saved);
  // Older Agents may predate individual fields; explicit values still pass policy validation.
  const config = structuredClone({ ...DEFAULT_TOOL_CALL_CONFIG, ...saved });
  migrateSkillAgentConfig(config);
  if (config.decisionArbitration !== undefined)
    assertArguments(config.decisionArbitration);
  const policy: ToolAgentPolicy = {
    ...(config.decisionArbitration === undefined
      ? {}
      : {
          decisionArbitration: {
            ...DEFAULT_DECISION_ARBITRATION_CONFIG,
            ...config.decisionArbitration,
          },
        }),
    enabled: config.enabled,
    mode: config.mode,
    approveAll: config.approveAll ?? false,
    toolToggles: config.toolToggles,
    methodToggles: config.methodToggles ?? {},
    autoApproveTools: config.autoApproveTools,
    autoApproveMethods: config.autoApproveMethods ?? {},
    defaultToolEnabled: config.defaultToolEnabled,
    defaultAutoApprove: config.defaultAutoApprove,
    timeout:
      config.timeout === 0 ? DEFAULT_TOOL_CALL_CONFIG.timeout : config.timeout,
    toolSettings: config.toolSettings ?? {},
  };
  validateAgentPolicy(policy);
  const access = agent.knowledgeAccess ?? {};
  assertArguments(access);
  for (const key of [
    "enabled",
    "allowSearchAll",
    "allowDocumentRead",
    "allowResearch",
  ] as const) {
    if (access[key] !== undefined && typeof access[key] !== "boolean")
      throw new ToolRuntimeError(
        "INVALID_AGENT_KNOWLEDGE_ACCESS",
        "智能体知识库权限无效，请重新保存配置"
      );
  }
  if (
    access.allowedLibraryIds !== undefined &&
    (!Array.isArray(access.allowedLibraryIds) ||
      access.allowedLibraryIds.some((id) => typeof id !== "string"))
  )
    throw new ToolRuntimeError(
      "INVALID_AGENT_KNOWLEDGE_ACCESS",
      "智能体知识库范围无效，请重新保存配置"
    );
  return structuredClone({
    agent: {
      id: agent.id,
      revision,
      knowledgeAccess: normalizeAgentKnowledgeAccess(agent.knowledgeAccess),
      recallBindings:
        agent.recallConfig?.enabled === true
          ? agent.recallConfig.bindings
              .filter((binding) => binding.enabled === true)
              .map(({ recallId, recallName }) => ({ recallId, recallName }))
          : [],
      ...(config.skillAccess
        ? {
            skills: config.skillAccess,
            skillApprovalMode: policy.mode,
            autoApproveSkillGet: isRuleApproved(
              policy,
              SKILL_AGENT_TOOL_ID,
              "skill_get"
            ),
          }
        : {}),
    },
    policy,
  });
}
export function validateAgentPolicy(value: ToolAgentPolicy): void {
  assertArguments(value);
  if (
    typeof value.enabled !== "boolean" ||
    (value.approveAll !== undefined && typeof value.approveAll !== "boolean") ||
    !["auto", "manual"].includes(value.mode) ||
    typeof value.defaultToolEnabled !== "boolean" ||
    typeof value.defaultAutoApprove !== "boolean" ||
    !Number.isSafeInteger(value.timeout) ||
    value.timeout < 0 ||
    value.timeout > 2147483647
  )
    throw new ToolRuntimeError(
      "INVALID_AGENT_POLICY",
      "工具调用配置无效，请重新保存智能体设置"
    );
  for (const flags of [
    value.toolToggles,
    value.autoApproveTools,
    value.methodToggles ?? {},
    value.autoApproveMethods ?? {},
  ]) {
    assertArguments(flags);
    if (Object.values(flags).some((flag) => typeof flag !== "boolean"))
      throw new ToolRuntimeError(
        "INVALID_AGENT_POLICY",
        "工具启用与审批配置需为开关值"
      );
  }
  if (value.decisionArbitration !== undefined) {
    const config = value.decisionArbitration;
    assertArguments(config);
    if (
      typeof config.enabled !== "boolean" ||
      !["gray-zone", "aggressive"].includes(config.mode) ||
      typeof config.autoApproveExternalSources !== "boolean" ||
      [
        config.autoRiskThreshold,
        config.denyRiskThreshold,
        config.intentThreshold,
        config.confidenceThreshold,
        config.forceApprovalRiskThreshold,
      ].some(
        (v) => typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 1
      )
    )
      throw new ToolRuntimeError(
        "INVALID_AGENT_POLICY",
        "智能体审批策略无效，请重新保存"
      );
  }
  if (
    value.processPermissions !== undefined &&
    !isProcessPermissions(value.processPermissions)
  )
    throw new ToolRuntimeError(
      "INVALID_PROCESS_PERMISSIONS",
      "进程与脚本权限配置无效，请检查规则"
    );
  if (value.toolSettings !== undefined) {
    assertArguments(value.toolSettings);
    for (const settings of Object.values(value.toolSettings))
      assertArguments(settings);
  }
}
export function isAgentMethodEnabled(
  policy: ToolAgentPolicy,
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
export function assertAgentBinding(
  policy: ToolAgentPolicy,
  toolId: string,
  method: string
) {
  if (
    !policy.enabled ||
    !(policy.toolToggles[toolId] ?? policy.defaultToolEnabled)
  )
    throw new ToolRuntimeError(
      "AGENT_TOOL_DISABLED",
      "该工具尚未为当前智能体启用，请调整工具绑定"
    );
  if (!isAgentMethodEnabled(policy, toolId, method))
    throw new ToolRuntimeError(
      "AGENT_METHOD_DISABLED",
      "该方法已在智能体设置中停用"
    );
}
export function isRuleApproved(
  policy: ToolAgentPolicy,
  toolId: string,
  method: string
): boolean {
  return (
    policy.approveAll === true ||
    (policy.mode === "auto" &&
      ((policy.autoApproveMethods?.[`${toolId}_${method}`] ?? false) ||
        (policy.autoApproveTools[toolId] ??
          (toolId !== MEDIA_AGENT_TOOL_ID &&
            !requiresExplicitMediaMethod(toolId, method) &&
            policy.defaultAutoApprove))))
  );
}
