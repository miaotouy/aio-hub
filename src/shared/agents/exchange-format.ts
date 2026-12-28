// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { isMessageParts } from "../chat/message-parts";
import { isAgentId } from "./identity";

import { AgentExchangeError, readAgentSchemaVersion } from "./agent-schema";
export { AgentExchangeError } from "./agent-schema";

// Old clients recognize AIO_Agent_Export by name alone and can discard ordered bodies.
export const AGENT_PACKAGE = "AIO_Agent_Package";
export const PACKAGE_FORMAT_VERSION = 1;
export const CURRENT_AGENT_PACKAGE_HEADER = {
  type: AGENT_PACKAGE,
  packageFormatVersion: PACKAGE_FORMAT_VERSION,
} as const;
export const LEGACY_AGENT_EXPORT = "AIO_Agent_Export";
export const ORDERED_AGENT_EXPORT = "AIO_Agent_Ordered_Export";
export const ORDERED_AGENT_EXPORT_VERSION = 1;
export const ORDERED_AGENT_FEATURE = "ordered-message-content-v1";
export const AGENT_ASSET_NAMESPACE_FEATURE = "agent-asset-namespaces-v1";

/** Source identity belongs to the card, independent of the import target and preflight ID. */
export interface AgentAssetIdentity {
  agentId: string;
  shortId?: string;
  name?: string;
}

export interface AgentAssetExchangeMetadata {
  assetNamespace?: AgentAssetIdentity;
  assetDependencies?: AgentAssetIdentity[];
}

export const isAgentShortId = (value: unknown): value is string =>
  typeof value === "string" &&
  /^[a-z0-9]{8}$/.test(value) &&
  value.length === 8;

function isAssetLibraryId(value: unknown): value is string {
  return (
    isAgentId(value) ||
    value === "public:" ||
    (typeof value === "string" &&
      value.startsWith("profile:") &&
      isAgentId(value.slice("profile:".length)))
  );
}

/** Full-ID qualifiers keep foreign addresses separate from local short-code lookup. */
export function qualifiedAssetNamespace({
  agentId,
  shortId,
}: AgentAssetIdentity) {
  const encoded = encodeURIComponent(agentId).replace(
    /[!'()*~]/g,
    (c) => `%${c.charCodeAt(0).toString(16)}`
  );
  return `${shortId ?? "id"}~${encoded}`;
}

export function parseQualifiedAssetNamespace(
  namespace: string
): AgentAssetIdentity | undefined {
  const [shortId, encoded, extra] = namespace.split("~");
  if (
    extra !== undefined ||
    !encoded ||
    (shortId !== "id" && !isAgentShortId(shortId))
  )
    return;
  try {
    const agentId = decodeURIComponent(encoded);
    if (isAssetLibraryId(agentId))
      return shortId === "id" ? { agentId } : { agentId, shortId };
  } catch {
    return;
  }
}

export function readAgentAssetExchange(
  source: object
): AgentAssetExchangeMetadata {
  const { assetNamespace, assetDependencies } = source as Record<
    string,
    unknown
  >;
  const isIdentity = (value: unknown): value is AgentAssetIdentity => {
    if (!value || typeof value !== "object" || Array.isArray(value))
      return false;
    const { agentId, shortId, name } = value as Record<string, unknown>;
    return (
      isAssetLibraryId(agentId) &&
      (shortId === undefined || isAgentShortId(shortId)) &&
      (name === undefined || typeof name === "string")
    );
  };
  if (
    (assetNamespace !== undefined && !isIdentity(assetNamespace)) ||
    (assetDependencies !== undefined &&
      (!Array.isArray(assetDependencies) ||
        assetDependencies.some((item) => !isIdentity(item))))
  )
    throw new AgentExchangeError("导出包的素材库身份无效，请重新导出");
  return { assetNamespace, assetDependencies };
}

export type AgentPackageHeader =
  | (typeof CURRENT_AGENT_PACKAGE_HEADER & { version?: never })
  | {
      type: typeof ORDERED_AGENT_EXPORT;
      version: typeof ORDERED_AGENT_EXPORT_VERSION;
      packageFormatVersion?: never;
    }
  | {
      type: typeof LEGACY_AGENT_EXPORT;
      version?: 1 | 2;
      packageFormatVersion?: never;
    };

export function isAgentExportType(
  type: unknown
): type is AgentPackageHeader["type"] {
  return (
    type === AGENT_PACKAGE ||
    type === LEGACY_AGENT_EXPORT ||
    type === ORDERED_AGENT_EXPORT
  );
}

export function assertAgentExchange(
  value: unknown,
  path?: string
): asserts value is AgentPackageHeader & {
  requiredFeatures?: string[];
  agents: unknown[];
} {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new AgentExchangeError("智能体导出包格式无效");
  const {
    type,
    version,
    packageFormatVersion,
    agentSchemaVersion,
    requiredFeatures,
    agents,
  } = value as Record<string, unknown>;
  if (!isAgentExportType(type) || !Array.isArray(agents) || !agents.length)
    throw new AgentExchangeError("智能体导出包没有可导入的配置");
  const current = type === AGENT_PACKAGE;
  const ordered = type !== LEGACY_AGENT_EXPORT;
  if (
    agentSchemaVersion !== undefined ||
    (current ? version !== undefined : packageFormatVersion !== undefined)
  )
    throw new AgentExchangeError("导出包版本字段与格式不匹配，请检查文件");
  // Some manually shared legacy bundles omitted the header version.
  const supportedVersion = current
    ? packageFormatVersion === PACKAGE_FORMAT_VERSION
    : type === ORDERED_AGENT_EXPORT
      ? version === ORDERED_AGENT_EXPORT_VERSION
      : version === undefined || version === 1 || version === 2;
  if (!supportedVersion)
    throw new AgentExchangeError("智能体导出包版本暂未支持，请更新应用后重试");
  const supported = new Set([
    "preset-composition-v1",
    AGENT_ASSET_NAMESPACE_FEATURE,
    ...(ordered ? [ORDERED_AGENT_FEATURE] : []),
  ]);
  if (
    requiredFeatures !== undefined &&
    (!Array.isArray(requiredFeatures) ||
      requiredFeatures.some((feature) => !supported.has(feature)))
  ) {
    throw new AgentExchangeError(
      "智能体导出包需要当前版本尚未支持的功能，请更新应用后重试"
    );
  }
  if (
    type === ORDERED_AGENT_EXPORT &&
    !(requiredFeatures as string[] | undefined)?.includes(ORDERED_AGENT_FEATURE)
  ) {
    throw new AgentExchangeError("有序消息导出包缺少格式声明，请重新导出");
  }
  for (const agent of agents) {
    if (!agent || typeof agent !== "object" || Array.isArray(agent))
      throw new AgentExchangeError("导出包中的智能体配置无效");
    readAgentSchemaVersion(agent);
    readAgentAssetExchange(agent);
    if (current && agent.agentSchemaVersion === undefined)
      throw new AgentExchangeError("导出包缺少角色结构版本，请重新导出");
    if (ordered) {
      const messages = agent?.presetMessages;
      if (
        !Array.isArray(messages) ||
        messages.some((message) => !isMessageParts(message?.content))
      )
        throw new AgentExchangeError(
          `${path ? `文件 ${path} 中` : "导出包中"}有无法读取的智能体预设内容`
        );
    }
  }
}

/** Local storage may retain legacy extension fields. Transport envelopes never become settings. */
export function clearExchangeMetadata(config: object) {
  const record = config as Record<string, unknown>;
  for (const key of [
    "bundledWorldbooks",
    "worldbookIds",
    "modelCombo",
    "iconMode",
    "finalProfileId",
    "finalModelId",
    "newName",
    "overwriteExisting",
    "importBundledWorldbooks",
    "importEmbeddedWorldbook",
    "target",
  ])
    delete record[key];
}
