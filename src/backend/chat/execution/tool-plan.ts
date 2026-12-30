// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { nativeToolSupport } from "../../../shared/chat/native-tool-adapter";
import { resolveChannelCandidates } from "@aiohub/llm-core";
import type { ToolCallConfig } from "../../../shared/agents/types";
import type { ContextCompressionConfig } from "../../../shared/chat/llm";
import { chatRuntimeTools } from "../../../shared/tool-calling/chat-runtime";
import { resolveChannelToolHandling } from "../../../shared/chat/channel-tool-handling";
import { vcpRegistrationIssue } from "../../../shared/chat/vcp-registration";
import type { VcpRegistration } from "../../../shared/vcp/runtime";
import { vcpCommandName } from "../../../shared/tool-calling/vcp-definitions";
import type { ChatToolDelivery } from "../../../shared/chat/tool-delivery";
import type { ToolDefinitionInput } from "../../../shared/tool-calling/protocol";
import type { LlmProfile } from "../../../types/llm-profiles";
import { validateVirtualChatTools } from "../../../utils/llm-virtual-profile";
import {
  createNativeToolPlan,
  resolveNativeToolAdapter,
  type NativeToolPlan,
  type SearchContext,
} from "./native-tools";

export interface ChatToolPlan {
  delivery: ChatToolDelivery;
  isVcpTextChannel: boolean;
  methods: ToolDefinitionInput[];
  native?: NativeToolPlan;
  compaction?: boolean;
  branchHistory?: boolean;
}

/** Resolve once against the accepted target. Preview uses the same decision and declarations. */
export function resolveChatToolPlan({
  profile,
  profiles,
  modelId,
  config,
  vcpWsUrl,
  registration,
  discover,
  searchContext,
  compression,
  hasMentions = false,
}: {
  hasMentions?: boolean;
  profile: LlmProfile;
  profiles: LlmProfile[];
  modelId: string;
  config?: ToolCallConfig;
  vcpWsUrl?: string;
  registration: VcpRegistration;
  discover: () => ToolDefinitionInput[];
  searchContext?: SearchContext;
  compression?: ContextCompressionConfig;
}): ChatToolPlan {
  const channel = resolveChannelToolHandling(profile, vcpWsUrl);
  const { isVcpTextChannel, handling } = channel;
  const reason = channel.evidence.join("；");
  const plan = (
    transport: ChatToolDelivery["transport"],
    detail?: Pick<ChatToolDelivery, "warning" | "conflict">
  ): ChatToolPlan => ({
    delivery: { transport, reason, ...detail },
    isVcpTextChannel,
    methods: [],
  });
  const blocked = (conflict: string) => plan("disabled", { conflict });
  const vcpTargets = () =>
    profile.type === "virtual"
      ? resolveChannelCandidates({
          profile,
          profiles,
          modelId,
          operation: "chat",
          allowDisabledProfile: true,
        })
      : [{ profile, adapterId: resolveNativeToolAdapter(profile, modelId) }];
  const observeHostedCalls = (
    result: ChatToolPlan,
    targets = vcpTargets()
  ): ChatToolPlan => {
    const supported = targets.every(
      (member) =>
        member.adapterId === "openai-chat-completions" &&
        resolveChannelToolHandling(member.profile, vcpWsUrl).isVcpTextChannel
    );
    if (supported) result.delivery.hostedVcpCalls = true;
    return result;
  };

  const mode = config?.formatMode ?? "text";
  // With no client declarations VCP can supply its own hosted functions.
  const definitions =
    config?.enabled && isVcpTextChannel && mode === "auto"
      ? discover()
      : undefined;
  const runtimeTools = chatRuntimeTools(
    config,
    compression?.enabled === true,
    hasMentions
  );
  if (
    !config?.enabled ||
    (definitions &&
      !runtimeTools.length &&
      !definitions.some((tool) => tool.methods.length))
  ) {
    if (handling.callConsumer !== "upstream") return plan("disabled");
    const result = plan("upstream_managed");
    return isVcpTextChannel ? observeHostedCalls(result) : result;
  }
  const aioOwnsCalls = handling.callConsumer === "aio";
  const canForwardCalls =
    handling.upstreamProtocol === "transparent" ||
    handling.upstreamProtocol === "none";
  if (aioOwnsCalls !== canForwardCalls)
    return blocked(
      "渠道的调用消费方与工具协议冲突，请重新选择模型渠道的「工具调用通道」。"
    );
  if (profile.type === "virtual") {
    try {
      validateVirtualChatTools(
        profile,
        modelId,
        profiles,
        (member) => resolveChannelToolHandling(member, vcpWsUrl).handling
      );
    } catch (error) {
      return blocked(
        error instanceof Error
          ? error.message
          : "请检查虚拟渠道成员的工具设置。"
      );
    }
  }

  const countedTextPlan = (
    transport: "local_text" | "vcp_distributed_text"
  ): ChatToolPlan => {
    const result = plan(transport);
    result.methods = definitions ?? discover();
    result.compaction =
      transport === "local_text" && compression?.enabled === true;
    result.delivery.textToolCount = result.methods.reduce(
      (count, tool) => count + tool.methods.length,
      0
    );
    if (transport === "local_text") {
      result.branchHistory = config.branchHistory === true;
      if (hasMentions) result.delivery.hasSessionMentions = true;
      for (const tool of runtimeTools)
        result.delivery.textToolCount! += tool.methods.length;
    }
    return result;
  };
  const textPlan = (): ChatToolPlan => {
    if (!isVcpTextChannel) return countedTextPlan("local_text");
    const result = countedTextPlan("vcp_distributed_text");
    // Bridged VCP plugins are already upstream; only AIO commands need a return route.
    const local = result.methods.filter(
      (tool) => !tool.toolId.startsWith("vcp:") && tool.methods.length
    );
    if (!local.length) return observeHostedCalls(plan("upstream_managed"));
    const targets = vcpTargets();
    for (const target of targets) {
      const issue = vcpRegistrationIssue(
        registration,
        target.profile,
        target.adapterId === "openai-responses"
      );
      if (issue)
        return blocked(
          profile.type === "virtual"
            ? `${target.profile.name}：${issue}`
            : issue
        );
    }
    const commands = new Map(
      registration.exposedTools.map((tool) => [
        tool.name,
        new Set(
          tool.capabilities?.invocationCommands?.map((entry) => entry.command)
        ),
      ])
    );
    const missing = local.flatMap((tool) =>
      tool.methods
        .filter(
          (method) => !commands.get(tool.toolId)?.has(vcpCommandName(method))
        )
        .map(
          (method) => `${tool.toolName} / ${method.displayName || method.name}`
        )
    );
    if (missing.length) {
      const names =
        missing.slice(0, 3).join("、") +
        (missing.length > 3 ? ` 等 ${missing.length} 项` : "");
      return blocked(
        `以下方法缺少 VCP 分布式注册：${names}。请在 VCP 连接器中启用这些方法，或在智能体中关闭它们。`
      );
    }
    return observeHostedCalls(result, targets);
  };
  if (!aioOwnsCalls && !isVcpTextChannel)
    return blocked(
      "当前渠道由上游执行工具。请关闭 AIO 工具调用，或选择支持 AIO 工具的渠道。"
    );
  if (mode === "text") return textPlan();

  const support = nativeToolSupport(profile, modelId, isVcpTextChannel);
  const unavailable = (warning: string) => {
    if (mode === "native") return blocked(warning);
    const result = textPlan();
    if (!result.delivery.conflict) result.delivery.warning = warning;
    return result;
  };
  if ("warning" in support) return unavailable(support.warning);
  const { adapterId } = support;

  const compaction = compression?.enabled === true;
  const methods = definitions ?? discover();
  const native = createNativeToolPlan(
    adapterId,
    [...methods, ...runtimeTools],
    config,
    searchContext,
    hasMentions
  );
  if (isVcpTextChannel && !native.declarations.length)
    return blocked(
      "请为智能体启用要在 AIO 执行的方法；只使用 VCP 工具时请关闭 AIO 工具调用。"
    );
  return {
    isVcpTextChannel,
    methods,
    delivery: {
      transport: isVcpTextChannel ? "vcp_mixed" : "local_native",
      reason: `${reason}；当前协议支持调用与续轮，模型已启用工具调用`,
      adapterId,
      declarationCount: native.declarations.length,
      ...(hasMentions && { hasSessionMentions: true }),
    },
    native,
    compaction,
    branchHistory: config.branchHistory === true,
  };
}
