// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import { getProviderTypeInfo } from "../../config/llm-providers";
import type {
  ChannelToolHandling,
  LlmProfile,
  ProviderType,
} from "../../types/llm-profiles";

export type ChannelToolHandlingSource =
  | "explicit"
  | "official-direct"
  | "provider-default"
  | "vcp-channel-type"
  | "same-host-heuristic"
  | "default";

export interface ResolvedChannelToolHandling {
  handling: ChannelToolHandling;
  source: ChannelToolHandlingSource;
  evidence: string[];
  isVcpTextChannel: boolean;
}

const CALL_CONSUMERS = new Set<ChannelToolHandling["callConsumer"]>([
  "aio",
  "upstream",
]);
const UPSTREAM_PROTOCOLS = new Set<ChannelToolHandling["upstreamProtocol"]>([
  "provider-native",
  "vcp-text",
  "transparent",
  "none",
]);

/** 将本地回环地址规范化为统一形式，避免 localhost 与 127.0.0.1 不匹配。 */
function normalizeHostname(hostname: string): string {
  const lower = hostname.toLowerCase();
  if (lower === "localhost" || lower === "127.0.0.1" || lower === "[::1]") {
    return "localhost";
  }
  return lower;
}

/**
 * 比较两个 URL 是否指向同一 VCP 主机（hostname + port）。
 * 本地回环地址（localhost / 127.0.0.1 / ::1）统一视为相同。
 */
export function isSameHost(urlA: string, urlB: string): boolean {
  try {
    const a = new URL(urlA);
    const b = new URL(urlB);
    if (normalizeHostname(a.hostname) !== normalizeHostname(b.hostname)) {
      return false;
    }
    return !(a.port && b.port && a.port !== b.port);
  } catch {
    return false;
  }
}

/** 验证持久化渠道工具处理声明，忽略旧配置或手工编辑产生的无效值。 */
export function isChannelToolHandling(
  value: unknown
): value is ChannelToolHandling {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;

  const handling = value as Partial<ChannelToolHandling>;
  if (
    !handling.callConsumer ||
    !CALL_CONSUMERS.has(handling.callConsumer) ||
    !handling.upstreamProtocol ||
    !UPSTREAM_PROTOCOLS.has(handling.upstreamProtocol)
  ) {
    return false;
  }

  return true;
}

type ToolChannelProfile = Pick<LlmProfile, "baseUrl" | "toolHandling"> &
  Partial<Pick<LlmProfile, "type" | "customEndpoints">>;

/** VCP preprocessing remains active when AIO owns tools or tools are disabled. */
export function isVcpRequestChannel(
  profile: ToolChannelProfile | undefined,
  vcpWsUrl?: string
): boolean {
  return (
    profile?.type === "vcp" ||
    profile?.toolHandling?.upstreamProtocol === "vcp-text" ||
    resolveChannelToolHandling(profile, vcpWsUrl).isVcpTextChannel
  );
}

// These official endpoints return client function calls for the supported chat adapters.
const DIRECT_TOOL_PROVIDERS = new Set<ProviderType>([
  "openai",
  "openai-responses",
  "claude",
  "gemini",
  "deepseek",
]);

function isOfficialDirect(profile?: ToolChannelProfile): boolean {
  if (!profile?.type || !DIRECT_TOOL_PROVIDERS.has(profile.type)) return false;
  const official = getProviderTypeInfo(profile.type)?.defaultBaseUrl;
  if (!official || !profile.baseUrl) return false;
  try {
    const origin = new URL(official).origin;
    if (new URL(profile.baseUrl).origin !== origin) return false;
    const {
      chatCompletions,
      responses,
      anthropicMessages,
      geminiGenerateContent,
    } = profile.customEndpoints ?? {};
    return [
      chatCompletions,
      responses,
      anthropicMessages,
      geminiGenerateContent,
    ].every(
      (endpoint) =>
        !endpoint || new URL(endpoint, profile.baseUrl).origin === origin
    );
  } catch {
    return false;
  }
}

/**
 * 解析当前渠道的工具调用消费方。
 *
 * 手动设置优先；已知渠道按类型解析，旧 VCP 渠道仍可通过同主机识别。
 */
export function resolveChannelToolHandling(
  profile: ToolChannelProfile | undefined,
  vcpWsUrl?: string
): ResolvedChannelToolHandling {
  if (profile && isChannelToolHandling(profile.toolHandling)) {
    const handling: ChannelToolHandling = {
      callConsumer: profile.toolHandling.callConsumer,
      upstreamProtocol: profile.toolHandling.upstreamProtocol,
      evidence: "explicit",
    };
    return {
      handling,
      source: "explicit",
      evidence: ["按渠道设置"],
      isVcpTextChannel:
        handling.callConsumer === "upstream" &&
        handling.upstreamProtocol === "vcp-text",
    };
  }

  if (isOfficialDirect(profile)) {
    return {
      handling: { callConsumer: "aio", upstreamProtocol: "none" },
      source: "official-direct",
      evidence: ["已识别官方直连渠道，由 AIO 执行工具"],
      isVcpTextChannel: false,
    };
  }

  if (profile?.type === "new-api") {
    return {
      handling: { callConsumer: "aio", upstreamProtocol: "transparent" },
      source: "provider-default",
      evidence: ["New API 默认透传工具调用，由 AIO 执行工具"],
      isVcpTextChannel: false,
    };
  }

  const sameHost = !!(
    profile?.baseUrl &&
    vcpWsUrl &&
    isSameHost(profile.baseUrl, vcpWsUrl)
  );
  if (sameHost || profile?.type === "vcp") {
    return {
      handling: {
        callConsumer: "upstream",
        upstreamProtocol: "vcp-text",
        evidence: "heuristic",
      },
      source: sameHost ? "same-host-heuristic" : "vcp-channel-type",
      evidence: [
        sameHost
          ? "API 地址与 VCP 同主机"
          : "渠道类型为 VCP",
      ],
      isVcpTextChannel: true,
    };
  }

  return {
    handling: {
      callConsumer: "aio",
      upstreamProtocol: "none",
      evidence: "heuristic",
    },
    source: "default",
    evidence: [
      "沿用兼容默认值，由 AIO 执行工具；上游执行工具时请手动选择工具调用通道",
    ],
    isVcpTextChannel: false,
  };
}

/** Screenshots require a local follow-up turn capable of receiving images. */
export function supportsVisualToolPreview(
  profile: LlmProfile | undefined,
  modelId: string,
  vcpWsUrl?: string
): boolean {
  if (
    !profile ||
    profile.type === "virtual" ||
    !profile.models.find((model) => model.id === modelId)?.capabilities?.vision
  )
    return false;
  const channel = resolveChannelToolHandling(profile, vcpWsUrl);
  return !channel.isVcpTextChannel && channel.handling.callConsumer === "aio";
}
