// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import type { ToolAgentPolicy } from "../../shared/runtime/tools";
import { ToolRuntimeError, assertArguments } from "./types";

export function validateAgentPolicy(value: ToolAgentPolicy): void {
  assertArguments(value);
  if (
    typeof value.enabled !== "boolean" ||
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
  if (value.toolSettings !== undefined) {
    assertArguments(value.toolSettings);
    for (const settings of Object.values(value.toolSettings))
      assertArguments(settings);
  }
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
  if (policy.methodToggles?.[`${toolId}_${method}`] === false)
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
    policy.mode === "auto" &&
    ((policy.autoApproveMethods?.[`${toolId}_${method}`] ?? false) ||
      (policy.autoApproveTools[toolId] ?? policy.defaultAutoApprove))
  );
}
