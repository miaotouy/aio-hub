// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { resolveChannelCandidates } from "@aiohub/llm-core";
import type { ToolCallConfig } from "../../../shared/agents/types";
import type { ContextCompressionConfig } from "../../../shared/chat/llm";
import { COMPACTION_TOOL } from "./agent-compaction";
import { resolveChannelToolHandling } from "../../../shared/chat/channel-tool-handling";
import type { ChatToolDelivery } from "../../../shared/chat/tool-delivery";
import type { ToolDefinitionInput } from "../../../shared/tool-calling/protocol";
import type { LlmProfile } from "../../../types/llm-profiles";
import { validateVirtualChatTools } from "../../../utils/llm-virtual-profile";
import {
  createNativeToolPlan,
  resolveNativeToolAdapter,
  type NativeToolPlan,
} from "./native-tools";

export interface ChatToolPlan {
  delivery: ChatToolDelivery;
  isVcpTextChannel: boolean;
  native?: NativeToolPlan;
  compaction?: boolean;
}

/** Resolve once against the accepted target. Preview uses the same decision and declarations. */
export function resolveChatToolPlan({
  profile,
  profiles,
  modelId,
  config,
  vcpWsUrl,
  discover,
  compression,
}: {
  profile: LlmProfile;
  profiles: LlmProfile[];
  modelId: string;
  config?: ToolCallConfig;
  vcpWsUrl?: string;
  discover: () => ToolDefinitionInput[];
  compression?: ContextCompressionConfig;
}): ChatToolPlan {
  const channel = resolveChannelToolHandling(profile, vcpWsUrl);
  const { isVcpTextChannel, handling, source } = channel;
  const reason = channel.evidence.join("；");
  const plan = (
    transport: ChatToolDelivery["transport"],
    detail?: Pick<ChatToolDelivery, "warning" | "conflict">
  ): ChatToolPlan => ({
    delivery: { transport, reason, ...detail },
    isVcpTextChannel,
  });
  const blocked = (conflict: string) => plan("disabled", { conflict });

  const mode = config?.formatMode ?? "text";
  // With no client declarations VCP can supply its own hosted functions.
  const definitions =
    config?.enabled && isVcpTextChannel && mode === "auto"
      ? discover()
      : undefined;
  if (
    !config?.enabled ||
    (definitions && !definitions.some((tool) => tool.methods.length))
  ) {
    if (handling.callConsumer !== "upstream") return plan("disabled");
    const result = plan("upstream_managed");
    if (!isVcpTextChannel) return result;
    const supported =
      profile.type === "virtual"
        ? resolveChannelCandidates({
            profile,
            modelId,
            profiles,
            operation: "chat",
            allowDisabledProfile: true,
          }).every(
            (member) =>
              member.adapterId === "openai-chat-completions" &&
              resolveChannelToolHandling(member.profile, vcpWsUrl)
                .isVcpTextChannel
          )
        : resolveNativeToolAdapter(profile, modelId) ===
          "openai-chat-completions";
    if (supported) result.delivery.hostedVcpCalls = true;
    return result;
  }
  const aioOwnsCalls = handling.callConsumer === "aio";
  const canForwardCalls =
    handling.upstreamProtocol === "transparent" ||
    handling.upstreamProtocol === "none";
  if (aioOwnsCalls !== canForwardCalls)
    return blocked(
      "渠道的调用消费方与工具协议冲突，请重新选择模型渠道的「工具调用通道」。"
    );
  const legacyVcp =
    source !== "vcp-channel-type" &&
    config.formatMode === undefined &&
    (handling.aioDistributedExposure === undefined ||
      handling.aioDistributedExposure === "unknown");
  if (profile.type === "virtual") {
    try {
      validateVirtualChatTools(profile, modelId, profiles, (member) => {
        const { handling } = resolveChannelToolHandling(member, vcpWsUrl);
        if (
          !legacyVcp &&
          (mode === "text" || mode === "auto") &&
          isVcpTextChannel &&
          handling.aioDistributedExposure !== "complete"
        )
          throw new Error(
            "请在虚拟渠道及其成员中确认本轮工具的 VCP 分布式注册。只用上游工具时可关闭 AIO 工具调用。"
          );
        return handling;
      });
    } catch (error) {
      return blocked(
        error instanceof Error
          ? error.message
          : "请检查虚拟渠道成员的工具设置。"
      );
    }
  }

  const countedTextPlan = (
    transport: "local_text" | "vcp_distributed_text",
    warning?: string
  ): ChatToolPlan => {
    const result = plan(transport, warning ? { warning } : undefined);
    result.compaction =
      transport === "local_text" && compression?.enabled === true;
    result.delivery.textToolCount = (definitions ?? discover()).reduce(
      (count, tool) => count + tool.methods.length,
      0
    );
    if (result.compaction) result.delivery.textToolCount!++;
    return result;
  };
  const textPlan = (): ChatToolPlan => {
    if (!isVcpTextChannel) return countedTextPlan("local_text");
    if (handling.aioDistributedExposure === "complete")
      return countedTextPlan("vcp_distributed_text");
    if (legacyVcp)
      return countedTextPlan(
        "vcp_distributed_text",
        "沿用旧配置的 VCP 文本路由。请确认当前工具已在该 VCP 节点注册。"
      );
    return blocked(
      "通过 VCP 文本调用 AIO 方法时，请先在 VCP 注册这些方法，并在模型渠道确认分布式注册齐全。只用上游工具时可关闭 AIO 工具调用。"
    );
  };
  if (!aioOwnsCalls && !isVcpTextChannel)
    return blocked(
      "当前渠道由上游执行工具。请关闭 AIO 工具调用，或选择支持 AIO 工具的渠道。"
    );
  if (mode === "text") return textPlan();
  if (
    !isVcpTextChannel &&
    source !== "explicit" &&
    source !== "official-direct"
  ) {
    if (mode === "native")
      return blocked(
        "请在模型渠道的「工具调用通道」确认由 AIO 消费调用。经过代理时请选择「透明代理，AIO 消费原生调用」。"
      );
    return countedTextPlan(
      "local_text",
      source === "default"
        ? "渠道未确认原生调用的消费方，当前使用 VCP 文本。若由上游处理工具，请先声明渠道归属。"
        : undefined
    );
  }

  const adapterId = resolveNativeToolAdapter(profile, modelId);
  const model = profile.models.find((entry) => entry.id === modelId);
  const unavailable = (warning: string) => {
    if (mode === "native") return blocked(warning);
    const result = textPlan();
    if (!result.delivery.conflict) result.delivery.warning = warning;
    return result;
  };
  if (
    isVcpTextChannel &&
    adapterId !== "openai-chat-completions" &&
    adapterId !== "openai-responses"
  )
    return unavailable(
      "经 VCP 使用 AIO 原生工具需要物理渠道，并为模型选择 Chat Completions 或 Responses 协议。"
    );
  if (!adapterId)
    return unavailable(
      "当前渠道缺少原生工具续轮支持。请使用支持的物理渠道，或改用 VCP 文本。"
    );
  if (model?.capabilities?.toolUse !== true)
    return unavailable(
      "当前模型未启用工具调用能力。请检查模型能力设置，或改用 VCP 文本。"
    );

  const compaction = !isVcpTextChannel && compression?.enabled === true;
  const native = createNativeToolPlan(adapterId, [
    ...(definitions ?? discover()),
    ...(compaction ? [COMPACTION_TOOL] : []),
  ]);
  if (isVcpTextChannel && !native.declarations.length)
    return blocked(
      "请为智能体启用要在 AIO 执行的方法；只使用 VCP 工具时请关闭 AIO 工具调用。"
    );
  return {
    isVcpTextChannel,
    delivery: {
      transport: isVcpTextChannel ? "vcp_mixed" : "local_native",
      reason: `${reason}；当前协议支持调用与续轮，模型已启用工具调用`,
      adapterId,
      declarationCount: native.declarations.length,
    },
    native,
    compaction,
  };
}
