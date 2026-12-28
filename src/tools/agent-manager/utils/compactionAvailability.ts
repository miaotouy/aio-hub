// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { resolveNativeToolAdapter } from "@/shared/chat/native-tool-adapter";
import type { ChatAgent } from "@/shared/agents/types";
import type { LlmProfile } from "@/types/llm-profiles";
import { resolveChannelToolHandling } from "@/shared/chat/channel-tool-handling";
import { validateVirtualChatTools } from "@/utils/llm-virtual-profile";

export function compactionAvailability(
  agent: Pick<
    ChatAgent,
    "profileId" | "modelId" | "parameters" | "toolCallConfig"
  >,
  profiles: LlmProfile[],
  vcpWsUrl?: string,
  hasLocalTools = true
): { available: boolean; message: string } {
  const unavailable = (message: string) => ({ available: false, message });
  if (!agent.parameters?.contextCompression?.enabled)
    return unavailable("开启上下文压缩后可用。");
  return chatRuntimeAvailability(agent, profiles, vcpWsUrl, hasLocalTools);
}

export function chatRuntimeAvailability(
  agent: Pick<ChatAgent, "profileId" | "modelId" | "toolCallConfig">,
  profiles: LlmProfile[],
  vcpWsUrl?: string,
  hasLocalTools = true
) {
  const unavailable = (message: string) => ({ available: false, message });
  if (!agent.toolCallConfig?.enabled)
    return unavailable("请在工具调用中开启 AIO 工具调用。");
  const profile = profiles.find((item) => item.id === agent.profileId);
  const model = profile?.models.find((item) => item.id === agent.modelId);
  if (!profile || !model) return unavailable("请先选择可用的对话渠道与模型。");
  const channel = resolveChannelToolHandling(profile, vcpWsUrl);
  const mode = agent.toolCallConfig.formatMode ?? "text";
  if (
    channel.isVcpTextChannel &&
    (mode === "text" || (mode === "auto" && !hasLocalTools))
  )
    return unavailable(
      "当前由 VCP 执行文本工具，可按容量触发压缩与续跑。模型主动整理需改用 AIO 执行的工具。"
    );
  if (channel.handling.callConsumer === "upstream" && !channel.isVcpTextChannel)
    return unavailable(
      "当前由上游执行工具。请在模型渠道选择由 AIO 执行工具的通道。"
    );
  if (
    (channel.handling.callConsumer === "aio") !==
    ["transparent", "none"].includes(channel.handling.upstreamProtocol)
  )
    return unavailable(
      "渠道的调用消费方与工具协议冲突，请检查模型渠道的工具调用通道。"
    );
  try {
    if (profile.type === "virtual")
      validateVirtualChatTools(
        profile,
        model.id,
        profiles,
        (member) => resolveChannelToolHandling(member, vcpWsUrl).handling
      );
    const adapter = resolveNativeToolAdapter(profile, model.id);
    const supportsNative = model.capabilities?.toolUse === true && !!adapter;
    if (mode === "native" && !supportsNative)
      return unavailable(
        "当前模型缺少原生工具支持。请开启模型的工具调用能力并选择支持的协议，或将工具投递改为自动。"
      );
    if (
      channel.isVcpTextChannel &&
      (!supportsNative ||
        !["openai-chat-completions", "openai-responses"].includes(
          adapter ?? ""
        ))
    )
      return unavailable(
        "经 VCP 主动整理需选择支持工具调用的 Chat Completions 或 Responses 模型，并将工具投递改为自动或模型原生。"
      );
  } catch (error) {
    return unavailable(
      error instanceof Error ? error.message : "请检查模型渠道与工具调用设置。"
    );
  }
  return {
    available: true,
    message: "已可用：模型可在执行任务时主动提交交接摘要并继续工作。",
  };
}
