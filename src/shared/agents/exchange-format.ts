// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
export const LEGACY_AGENT_EXPORT = "AIO_Agent_Export";
export const ORDERED_AGENT_EXPORT = "AIO_Agent_Ordered_Export";
export const ORDERED_AGENT_EXPORT_VERSION = 1;
export const ORDERED_AGENT_FEATURE = "ordered-message-content-v1";

export function isAgentExportType(
  type: unknown
): type is typeof LEGACY_AGENT_EXPORT | typeof ORDERED_AGENT_EXPORT {
  return type === LEGACY_AGENT_EXPORT || type === ORDERED_AGENT_EXPORT;
}

export function assertAgentExchange(value: unknown): asserts value is {
  type: typeof LEGACY_AGENT_EXPORT | typeof ORDERED_AGENT_EXPORT;
  version?: number;
  requiredFeatures?: string[];
  agents: unknown[];
} {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("智能体导出包格式无效");
  const { type, version, requiredFeatures, agents } = value as Record<
    string,
    unknown
  >;
  if (!isAgentExportType(type) || !Array.isArray(agents) || !agents.length)
    throw new Error("智能体导出包没有可导入的配置");
  const ordered = type === ORDERED_AGENT_EXPORT;
  // Some older manually shared legacy bundles omitted their version.
  if (
    ordered
      ? version !== ORDERED_AGENT_EXPORT_VERSION
      : version !== undefined && version !== 1 && version !== 2
  ) {
    throw new Error("智能体导出包版本暂未支持，请更新应用后重试");
  }
  const supported = new Set([
    "preset-composition-v1",
    ...(ordered ? [ORDERED_AGENT_FEATURE] : []),
  ]);
  if (
    requiredFeatures !== undefined &&
    (!Array.isArray(requiredFeatures) ||
      requiredFeatures.some((feature) => !supported.has(feature)))
  ) {
    throw new Error("智能体导出包需要当前版本尚未支持的功能，请更新应用后重试");
  }
  if (
    ordered &&
    !(requiredFeatures as string[] | undefined)?.includes(ORDERED_AGENT_FEATURE)
  ) {
    throw new Error("有序消息导出包缺少格式声明，请重新导出");
  }
}
