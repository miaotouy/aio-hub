// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.

import {
  isAggregateChannelType,
  PROVIDER_EXECUTION_DEFAULTS,
} from "@aiohub/llm-core";
import { migrateAggregateProfile } from "./llm-aggregate-profile";
import type { LlmProfile, ProviderType } from "@/types/llm-profiles";

export const LLM_PROFILE_BUNDLE_FORMAT = "aiohub.llm-profiles" as const;
export const LLM_PROFILE_BUNDLE_VERSION = 1 as const;

const SUPPORTED_PROVIDER_TYPES = new Set<ProviderType>([
  "virtual",
  "openai",
  "openai-compatible",
  "azure",
  "deepseek",
  "claude",
  "gemini",
  "siliconflow",
  "groq",
  "ollama",
  "openrouter",
  "openai-responses",
  "xai",
  "cohere",
  "vertexai",
  "suno-newapi",
  "minimax-music",
  "new-api",
  "sub2api",
  "aggregate-compatible",
  "opencode-go",
  ...(Object.keys(PROVIDER_EXECUTION_DEFAULTS).filter((type) =>
    isAggregateChannelType(type)
  ) as ProviderType[]),
]);

export interface LlmProfileBundle {
  format: typeof LLM_PROFILE_BUNDLE_FORMAT;
  formatVersion: typeof LLM_PROFILE_BUNDLE_VERSION;
  exportedAt: string;
  containsSecrets: boolean;
  redactedPaths: string[];
  profiles: LlmProfile[];
}

export type LlmProfileBundleParseResult =
  | { recognized: false }
  | { recognized: true; bundle: LlmProfileBundle; error?: undefined }
  | { recognized: true; bundle?: undefined; error: string };

interface CreateBundleOptions {
  includeSecrets?: boolean;
  exportedAt?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

function normalizedSecretKey(key: string): string {
  return key.replace(/[^a-z0-9]/gi, "").toLowerCase();
}

function isSensitiveKey(key: string): boolean {
  const normalized = normalizedSecretKey(key);
  return (
    normalized === "apikey" ||
    normalized === "apikeys" ||
    normalized.includes("authorization") ||
    normalized.endsWith("apikey") ||
    normalized.endsWith("accesstoken") ||
    normalized.endsWith("refreshtoken") ||
    normalized.endsWith("authtoken") ||
    normalized.endsWith("secret") ||
    normalized.endsWith("password") ||
    normalized.endsWith("cookie") ||
    normalized.endsWith("credential") ||
    normalized.endsWith("credentials") ||
    normalized.endsWith("privatekey")
  );
}

function collectSensitivePaths(
  value: unknown,
  path: string,
  paths: string[]
): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) =>
      collectSensitivePaths(item, `${path}[${index}]`, paths)
    );
    return;
  }
  if (!isRecord(value)) return;

  for (const [key, child] of Object.entries(value)) {
    const childPath = path ? `${path}.${key}` : key;
    if (isSensitiveKey(key)) {
      const hasValue = Array.isArray(child)
        ? child.length > 0
        : child !== undefined && child !== null && child !== "";
      if (hasValue) paths.push(childPath);
      continue;
    }
    collectSensitivePaths(child, childPath, paths);
  }
}

function redactSensitiveValues(
  value: unknown,
  path: string,
  redactedPaths: string[]
): unknown {
  if (Array.isArray(value)) {
    return value.map((item, index) =>
      redactSensitiveValues(item, `${path}[${index}]`, redactedPaths)
    );
  }
  if (!isRecord(value)) return value;

  const result: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) {
    const childPath = path ? `${path}.${key}` : key;
    if (isSensitiveKey(key)) {
      const hasValue = Array.isArray(child)
        ? child.length > 0
        : child !== undefined && child !== null && child !== "";
      if (hasValue) redactedPaths.push(childPath);
      if (normalizedSecretKey(key) === "apikeys") result[key] = [];
      continue;
    }
    result[key] = redactSensitiveValues(child, childPath, redactedPaths);
  }
  return result;
}

function validateModelRouting(
  value: Record<string, unknown>,
  profileId: string
): string | null {
  if (value.routing === undefined) return null;
  if (!isRecord(value.routing)) {
    return `渠道 ${profileId} 包含无效模型路由`;
  }

  const routing = value.routing;
  if (
    routing.preferences !== undefined &&
    (!isRecord(routing.preferences) ||
      !Object.values(routing.preferences).every(
        (items) =>
          Array.isArray(items) &&
          items.every((item) => typeof item === "string")
      ))
  ) {
    return `渠道 ${profileId} 的模型协议偏好格式无效`;
  }
  if (
    routing.supportedEndpointTypes !== undefined &&
    (!Array.isArray(routing.supportedEndpointTypes) ||
      !routing.supportedEndpointTypes.every((item) => typeof item === "string"))
  ) {
    return `渠道 ${profileId} 的模型端点声明格式无效`;
  }
  if (
    routing.discoveredAt !== undefined &&
    typeof routing.discoveredAt !== "string"
  ) {
    return `渠道 ${profileId} 的模型端点发现时间格式无效`;
  }
  if (routing.bindings !== undefined && !isRecord(routing.bindings)) {
    return `渠道 ${profileId} 的模型路由绑定格式无效`;
  }
  if (isRecord(routing.bindings)) {
    for (const binding of Object.values(routing.bindings)) {
      if (
        !isRecord(binding) ||
        typeof binding.adapterId !== "string" ||
        !binding.adapterId.trim()
      ) {
        return `渠道 ${profileId} 的模型路由绑定缺少适配器`;
      }
      if (
        binding.endpointType !== undefined &&
        typeof binding.endpointType !== "string"
      ) {
        return `渠道 ${profileId} 的模型路由端点类型格式无效`;
      }
      if (
        binding.endpoint !== undefined &&
        typeof binding.endpoint !== "string"
      ) {
        return `渠道 ${profileId} 的模型路由端点格式无效`;
      }
      if (binding.source !== undefined && typeof binding.source !== "string") {
        return `渠道 ${profileId} 的模型路由来源格式无效`;
      }
    }
  }
  return null;
}

function validateToolHandling(
  value: unknown,
  profileId: string
): string | null {
  if (value === undefined) return null;
  if (!isRecord(value)) {
    return `渠道 ${profileId} 的工具调用通道声明格式无效`;
  }

  if (value.callConsumer !== "aio" && value.callConsumer !== "upstream") {
    return `渠道 ${profileId} 的工具调用消费方无效`;
  }
  if (
    value.upstreamProtocol !== "provider-native" &&
    value.upstreamProtocol !== "vcp-text" &&
    value.upstreamProtocol !== "transparent" &&
    value.upstreamProtocol !== "none"
  ) {
    return `渠道 ${profileId} 的上游工具协议无效`;
  }
  if (
    value.aioDistributedExposure !== undefined &&
    value.aioDistributedExposure !== "complete" &&
    value.aioDistributedExposure !== "partial" &&
    value.aioDistributedExposure !== "none" &&
    value.aioDistributedExposure !== "unknown"
  ) {
    return `渠道 ${profileId} 的 AIO 分布式工具暴露状态无效`;
  }
  if (
    value.evidence !== undefined &&
    value.evidence !== "explicit" &&
    value.evidence !== "handshake" &&
    value.evidence !== "probe" &&
    value.evidence !== "heuristic"
  ) {
    return `渠道 ${profileId} 的工具调用证据来源无效`;
  }
  return null;
}

/**
 * 校验聚合渠道的渠道默认协议（profile.options.routingDefaults）。
 * 只做结构校验，未知 adapter 字符串保留不拒绝，与模型路由规则一致。
 */
function validateRoutingDefaults(
  value: unknown,
  profileId: string
): string | null {
  if (value === undefined) return null;
  if (!isRecord(value)) {
    return `渠道 ${profileId} 的渠道默认协议配置格式无效`;
  }
  const routingDefaults = value.routingDefaults;
  if (routingDefaults === undefined) return null;
  if (!isRecord(routingDefaults)) {
    return `渠道 ${profileId} 的渠道默认协议配置格式无效`;
  }
  for (const [operation, adapterId] of Object.entries(routingDefaults)) {
    if (typeof adapterId !== "string" || !adapterId.trim()) {
      return `渠道 ${profileId} 的渠道默认协议无效（${operation}）`;
    }
  }
  return null;
}

function validateProfile(value: unknown, index: number): string | null {
  if (!isRecord(value)) return `第 ${index + 1} 个渠道不是对象`;
  if (typeof value.id !== "string" || !value.id.trim()) {
    return `第 ${index + 1} 个渠道缺少有效 ID`;
  }
  if (typeof value.name !== "string" || !value.name.trim()) {
    return `渠道 ${value.id} 缺少名称`;
  }
  if (
    typeof value.type !== "string" ||
    !SUPPORTED_PROVIDER_TYPES.has(value.type as ProviderType)
  ) {
    return `渠道 ${value.id} 使用了不支持的 API 格式`;
  }
  if (
    typeof value.baseUrl !== "string" ||
    (value.type !== "virtual" && !isHttpUrl(value.baseUrl))
  ) {
    return `渠道 ${value.id} 的 API 地址不是有效的 HTTP(S) URL`;
  }
  if (
    !Array.isArray(value.apiKeys) ||
    !value.apiKeys.every((key) => typeof key === "string")
  ) {
    return `渠道 ${value.id} 的 API Keys 格式无效`;
  }
  if (typeof value.enabled !== "boolean") {
    return `渠道 ${value.id} 缺少启用状态`;
  }
  if (!Array.isArray(value.models)) {
    return `渠道 ${value.id} 的模型列表格式无效`;
  }
  if (value.type === "virtual") {
    const config = value.virtualChannel;
    if (
      !isRecord(config) ||
      config.mode !== "failover" ||
      !Array.isArray(config.members) ||
      !config.members.every((id) => typeof id === "string" && id.length > 0) ||
      !Number.isInteger(config.maxAttempts) ||
      Number(config.maxAttempts) < 1 ||
      !Number.isFinite(config.totalTimeoutMs) ||
      Number(config.totalTimeoutMs) <= 0 ||
      (config.attemptTimeoutMs !== undefined &&
        (!Number.isFinite(config.attemptTimeoutMs) ||
          Number(config.attemptTimeoutMs) <= 0))
    )
      return `渠道 ${value.id} 的组合成员或请求预算格式无效`;
    for (const model of value.models) {
      if (
        !isRecord(model) ||
        !isRecord(model.virtualBindings) ||
        Object.values(model.virtualBindings).some(
          (targets) =>
            !Array.isArray(targets) ||
            targets.some(
              (target) =>
                !isRecord(target) ||
                typeof target.profileId !== "string" ||
                !target.profileId ||
                typeof target.modelId !== "string" ||
                !target.modelId
            )
        )
      )
        return `渠道 ${value.id} 的逻辑模型映射格式无效`;
    }
  }
  const toolHandlingError = validateToolHandling(value.toolHandling, value.id);
  if (toolHandlingError) return toolHandlingError;
  const routingDefaultsError = validateRoutingDefaults(value.options, value.id);
  if (routingDefaultsError) return routingDefaultsError;
  for (const model of value.models) {
    if (
      !isRecord(model) ||
      typeof model.id !== "string" ||
      !model.id.trim() ||
      typeof model.name !== "string" ||
      !model.name.trim()
    ) {
      return `渠道 ${value.id} 包含无效模型`;
    }
    const routingError = validateModelRouting(model, value.id);
    if (routingError) return routingError;
  }
  return null;
}

export function createLlmProfileBundle(
  profiles: LlmProfile[],
  options: CreateBundleOptions = {}
): LlmProfileBundle {
  const includeSecrets = options.includeSecrets === true;
  const source = cloneJson(profiles);
  const sensitivePaths: string[] = [];
  source.forEach((profile, index) =>
    collectSensitivePaths(profile, `profiles[${index}]`, sensitivePaths)
  );

  const redactedPaths: string[] = [];
  const exportedProfiles = includeSecrets
    ? source
    : (source.map((profile, index) =>
        redactSensitiveValues(profile, `profiles[${index}]`, redactedPaths)
      ) as LlmProfile[]);

  return {
    format: LLM_PROFILE_BUNDLE_FORMAT,
    formatVersion: LLM_PROFILE_BUNDLE_VERSION,
    exportedAt: options.exportedAt || new Date().toISOString(),
    containsSecrets: includeSecrets && sensitivePaths.length > 0,
    redactedPaths: includeSecrets ? [] : redactedPaths,
    profiles: exportedProfiles,
  };
}

export function parseLlmProfileBundle(
  value: unknown
): LlmProfileBundleParseResult {
  if (!isRecord(value) || value.format !== LLM_PROFILE_BUNDLE_FORMAT) {
    return { recognized: false };
  }
  if (value.formatVersion !== LLM_PROFILE_BUNDLE_VERSION) {
    return {
      recognized: true,
      error: `不支持的 AIO Hub 渠道包版本: ${String(value.formatVersion)}`,
    };
  }
  if (!Array.isArray(value.profiles) || value.profiles.length === 0) {
    return { recognized: true, error: "渠道包中没有可导入的渠道" };
  }

  for (let index = 0; index < value.profiles.length; index++) {
    const error = validateProfile(value.profiles[index], index);
    if (error) return { recognized: true, error };
  }

  const redactedPaths = Array.isArray(value.redactedPaths)
    ? value.redactedPaths.filter(
        (item): item is string => typeof item === "string"
      )
    : [];

  return {
    recognized: true,
    bundle: {
      format: LLM_PROFILE_BUNDLE_FORMAT,
      formatVersion: LLM_PROFILE_BUNDLE_VERSION,
      exportedAt: typeof value.exportedAt === "string" ? value.exportedAt : "",
      containsSecrets: value.containsSecrets === true,
      redactedPaths,
      profiles: (cloneJson(value.profiles) as LlmProfile[]).map(
        migrateAggregateProfile
      ),
    },
  };
}
