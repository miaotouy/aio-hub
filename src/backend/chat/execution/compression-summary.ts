// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { limitOutputTokens, projectMessageText } from "@aiohub/llm-core";
import type { LlmProfile } from "../../../types/llm-profiles";
import type { ChatPipelineScope } from "../pipeline-runtime";
import type { ChatMessageNode } from "../../../shared/chat/types/message";
import type {
  ChatSessionIndex,
  ChatSessionDetail,
} from "../../../shared/chat/session";
import type {
  LlmParameters,
  ContextCompressionConfig,
} from "../../../shared/chat/llm";
import {
  DEFAULT_CONTEXT_COMPRESSION_CONFIG,
  DEFAULT_CONTEXT_COMPRESSION_PROMPT,
  CONTINUE_CONTEXT_COMPRESSION_PROMPT,
  contextCompressionPromptFormat,
  stripDefaultContextCompressionPrompts,
} from "../../../shared/chat/llm";
import type { LlmRequestOptions, LlmResponse } from "../../../llm-apis/types";
import { prepareResultContract } from "../../../llm-apis/text-result";
import { getMessageText } from "../../../shared/chat/content";
import { formatVirtualAttachments } from "../../../shared/chat/virtual-attachments";
import { buildEffectiveParameters } from "../../../shared/chat/parameter-config";
import { resolveChatInputBudget } from "../../../shared/chat/request-budget";
import { requestText } from "../../../shared/chat/request-content";
import { ContextDependencyError } from "../../../shared/chat/context-errors";
import { COMPACTION_METHOD, preparedChatMessages } from "./agent-compaction";
import {
  captureSummaryMaterial,
  captureSummaryPrefix,
  captureSummaryHistory,
  markSummaryTail,
} from "./summary-material";
import type { PipelineContext } from "../../../shared/chat/pipeline/types";
import type { SingleNodeExecuteParams } from "./types";
import { nativeReplayTokenText } from "./native-tools";
import { resolveChannelToolHandling } from "../../../shared/chat/channel-tool-handling";
import { awaitWithSignal } from "../../../shared/async/await-with-signal";

export type SummaryBinding = { profileId: string; modelId: string };

/** A changed history cannot repair a missing model in the generation's channel snapshot. */
export class SummaryBindingError extends ContextDependencyError {}

export function requireSummaryTarget(
  profile: LlmProfile | undefined,
  binding: SummaryBinding
) {
  const action = "请在「上下文压缩 → 摘要模型」中重新选择。";
  if (!profile || profile.id !== binding.profileId)
    throw new SummaryBindingError(
      `摘要模型「${binding.modelId}」所在的渠道已不存在。${action}`
    );
  if (profile.enabled === false)
    throw new SummaryBindingError(
      `摘要模型「${binding.modelId}」所在的渠道「${profile.name}」已停用。请启用该渠道，或在「上下文压缩 → 摘要模型」中重新选择。`
    );
  const model = profile.models.find((entry) => entry.id === binding.modelId);
  if (!model)
    throw new SummaryBindingError(
      `摘要模型「${binding.modelId}」已不在渠道「${profile.name}」中。${action}`
    );
  return { profile, model };
}

export interface SummaryAssemblyInput {
  binding: SummaryBinding;
  selected: ChatMessageNode[];
  index: ChatSessionIndex;
  detail: ChatSessionDetail;
  parameters?: LlmParameters;
  signal: AbortSignal;
}
export interface SummaryAssemblyResult {
  messages: PipelineContext["messages"];
  nativeTools?: SingleNodeExecuteParams["nativeTools"];
  isVcpTextChannel?: boolean;
  parameters?: Record<string, any>;
}

function readSummaryEnvelope(text: string): string | undefined {
  const body = text
    .replace(/^```(?:json|xml)?\s*\n?([\s\S]*?)\n?```$/i, "$1")
    .trim();
  const handoff = (
    body.match(
      /^<context_compact>\s*([\s\S]*?)\s*<\/context_compact>$/i
    )?.[1] ?? body
  ).match(/^<handoff>([\s\S]*?)<\/handoff>$/i)?.[1];
  if (handoff && !/<\/?(?:context_compact|handoff)>/i.test(handoff))
    return handoff.trim() || undefined;
  if (!body.startsWith("{")) return undefined;
  try {
    const fields = JSON.parse(body) as Record<string, unknown>;
    return [fields.handoff, fields.summary]
      .find(
        (value): value is string => typeof value === "string" && !!value.trim()
      )
      ?.trim();
  } catch {
    return undefined;
  }
}

function recoverSummaryText(response: LlmResponse): string | undefined {
  const parts = response.parts ?? [];
  const visible = [response.content, projectMessageText(parts, "text")].map(
    (text) => text.trim().replace(/^(?:<think>[\s\S]*?<\/think>\s*)+/i, "")
  );
  const candidates = [response.toolCalls?.[0]?.function.arguments, ...visible];
  for (const candidate of candidates) {
    const summary = candidate && readSummaryEnvelope(candidate.trim());
    if (summary) return summary;
  }

  const finishReason = response.finishReason;
  if (
    finishReason &&
    !["stop", "end_turn", "stop_sequence"].includes(finishReason)
  )
    return undefined;
  return visible.find(isSummaryProse);
}

function isSummaryProse(text: string): boolean {
  if (
    /^(?:[<{\[]|```|(?:error|refusal)\s*[:：]|抱歉|很抱歉|无法(?:生成|完成)|请(?:提供|补充|重试))/i.test(
      text
    ) ||
    /<<<\[TOOL_REQUEST\]>>>|<\/?(?:tool_call|context_compact|handoff|think)>/i.test(
      text
    )
  )
    return false;
  return (
    (text.match(/[\p{L}\p{N}]/gu)?.length ?? 0) >= 40 &&
    (/[。！？.!?][”’"')）]?$/u.test(text) || /\S[^\n]*\n\s*\S/u.test(text))
  );
}

/** The one entry for manual, background and capacity summaries. */
export async function buildCompressionSummaryRequest(
  input: SummaryAssemblyInput & {
    pipeline: ChatPipelineScope;
    config: ContextCompressionConfig;
    currentBinding: SummaryBinding;
    snapshot?: SummaryAssemblyResult;
    previousSummary?: string;
  }
): Promise<LlmRequestOptions> {
  const { pipeline, signal } = input;
  const config = stripDefaultContextCompressionPrompts(input.config)!;
  const binding = config.summaryModel ?? input.binding;
  const { profile, model } = requireSummaryTarget(
    pipeline.profile.id === binding.profileId
      ? pipeline.profile
      : pipeline.profiles.find((entry) => entry.id === binding.profileId),
    binding
  );
  const summaryMaxTokens = limitOutputTokens(
    config.summaryMaxTokens ??
      DEFAULT_CONTEXT_COMPRESSION_CONFIG.summaryMaxTokens!,
    model.tokenLimits?.output
  )!;
  const key = input.previousSummary ? "continueSummaryPrompt" : "summaryPrompt";
  const template = config[key]?.trim()
    ? config[key]!
    : input.previousSummary
      ? CONTINUE_CONTEXT_COMPRESSION_PROMPT
      : DEFAULT_CONTEXT_COMPRESSION_PROMPT;
  const legacy = contextCompressionPromptFormat(config, key) === "legacy";
  const materialText = input.selected
    .filter((node) => !node.metadata?.isCompressionNode)
    .map((node, index) => {
      const role = node.metadata?.vcpResponse
        ? "工具与渠道返回"
        : node.role === "user"
          ? `👤 ${node.metadata?.userProfileName ?? "用户"}`
          : node.role === "assistant"
            ? `🤖 ${node.metadata?.agentName ?? "助手"}`
            : node.role === "system"
              ? "⚙️ 系统"
              : node.role;
      const separator = "─".repeat(40);
      return `${separator}\n【${index + 1}】${role}\n${separator}\n${getMessageText(node)}${formatVirtualAttachments(node.virtualAttachments)}`;
    })
    .join("\n\n");
  const instruction = legacy
    ? template
        .replace("{previous_summary}", input.previousSummary ?? "")
        .replace("{context}", materialText)
    : template;
  let material: SummaryAssemblyResult | undefined;
  const sameBinding =
    binding.profileId === input.currentBinding.profileId &&
    binding.modelId === input.currentBinding.modelId;
  const cacheOptimization =
    config.cacheOptimization !== false &&
    !legacy &&
    sameBinding &&
    profile.type !== "virtual";
  const snapshot =
    input.snapshot ??
    (cacheOptimization ? pipeline.getCompressionContext?.(input) : undefined);
  if (
    !legacy &&
    sameBinding &&
    pipeline.profile.type !== "virtual" &&
    snapshot
  ) {
    markSummaryTail(snapshot.messages);
    let messages = (
      cacheOptimization ? captureSummaryPrefix : captureSummaryMaterial
    )(snapshot.messages, new Set(input.selected.map((node) => node.id)));
    const included = new Set<string>();
    const collect = (message: PipelineContext["messages"][number]) => {
      if (message.sourceType === "session_history") {
        included.add(String(message.sourceId));
        if (message.nativeToolExchange) {
          const parent = input.detail.nodes[String(message.sourceId)]?.parentId;
          if (parent) included.add(parent);
        }
      }
      message._mergedSources?.forEach(collect);
    };
    messages?.forEach(collect);
    if (
      cacheOptimization &&
      messages &&
      included.size &&
      input.selected.some((node) => !included.has(node.id))
    ) {
      const missing = new Set(
        input.selected
          .filter((node) => !included.has(node.id))
          .map((node) => node.id)
      );
      const rebuilt = await pipeline.assembleCompression({ ...input, binding });
      const suffix = captureSummaryHistory(rebuilt.messages, missing);
      if (suffix) {
        messages = [...messages, ...suffix];
        suffix.forEach(collect);
      }
    }
    // Directives still awaiting upstream expansion cannot be frozen locally.
    const unresolved = messages?.some(
      (message) =>
        message.sourceType !== "session_history" &&
        /\[\[[^\]]*(?:日记本|知识库|VCP元思考|AIMemo=True|VCPTimeLine)[^\]]*\]\]|<<[^>]*日记本[^>]*>>|《《[^》]*(?:日记本|知识库)[^》]*》》|\{\{[^}]*日记本[^}]*\}\}|【recall(?:::|】)/.test(
          requestText(message)
        )
    );
    if (
      messages &&
      (!unresolved || (cacheOptimization && snapshot.isVcpTextChannel)) &&
      input.selected.every((node) => included.has(node.id))
    )
      material = { ...snapshot, messages };
  }
  const rebuild = async () =>
    pipeline.assembleCompression({ ...input, binding });
  if (!legacy && !material) material = await rebuild();
  const makeRequest = (
    assembled?: SummaryAssemblyResult
  ): LlmRequestOptions => {
    const parameters =
      assembled?.parameters ??
      buildEffectiveParameters(
        input.parameters ?? pipeline.agent.parameters ?? {}
      );
    const compactionTool =
      cacheOptimization &&
      assembled?.nativeTools?.declarations.some(
        (tool) => tool.function.name === COMPACTION_METHOD
      );
    const messages = legacy
      ? []
      : preparedChatMessages({
          messages: assembled!.messages,
        } as PipelineContext);
    if (
      assembled?.isVcpTextChannel ||
      resolveChannelToolHandling(profile, pipeline.vcpWsUrl).isVcpTextChannel
    ) {
      const marker = "[[VCPToolUse=Forbidden]]";
      const first = messages[0];
      if (first?.role === "system") {
        if (typeof first.content === "string") first.content += marker;
        else {
          const index = first.content.findIndex((part) => part.type === "text");
          if (index < 0) first.content.push({ type: "text", text: marker });
          else
            first.content = first.content.map((part, i) =>
              i === index && part.type === "text"
                ? { ...part, text: part.text + marker }
                : part
            );
        }
      } else messages.unshift({ role: "system", content: marker });
    }
    return {
      ...parameters,
      ...binding,
      messages: [...messages, { role: "user", content: instruction }],
      tools: assembled?.nativeTools?.declarations,
      managedNativeTools: assembled?.nativeTools?.adapterId,
      disableManagedToolCalls: !cacheOptimization,
      omitNativeToolParameters: !assembled?.nativeTools,
      toolChoice: cacheOptimization ? parameters.toolChoice : "none",
      stream: true,
      // Enable transport streaming and decode the result only after the reply is complete.
      onStream: () => {},
      streamOptions: { includeUsage: true },
      ...(!cacheOptimization && {
        thinkingEnabled: false,
        thinkingBudget: undefined,
        reasoningEffort: undefined,
        includeThoughts: false,
      }),
      textResult: {
        name: "context_summary",
        field: compactionTool ? "handoff" : "summary",
        existingTool: compactionTool ? COMPACTION_METHOD : undefined,
        preserveResponseFormat: cacheOptimization,
        preserveMessagePrefix: true,
        recoverText: recoverSummaryText,
        description:
          "供继续当前任务使用的完整交接正文，保留任务要求的细节与格式",
      },
      signal,
      temperature: cacheOptimization
        ? parameters.temperature
        : (config.summaryTemperature ?? 0.3),
      maxTokens: summaryMaxTokens,
      maxCompletionTokens: summaryMaxTokens,
      timeout: pipeline.settings.requestSettings.timeout,
      inspectorContext: {
        toolName: "llm-chat",
        sessionId: input.detail.id,
        purpose: "context-compress",
      },
    };
  };
  const fits = async (
    request: LlmRequestOptions,
    assembled?: SummaryAssemblyResult
  ) => {
    const limit = resolveChatInputBudget(
      model.tokenLimits?.contextLength,
      input.parameters?.contextManagement?.maxContextTokens
    );
    const fitOutput = (inputTokens: number) => {
      const contextLength = model.tokenLimits?.contextLength;
      const remaining =
        contextLength && contextLength > 0
          ? contextLength - inputTokens
          : Infinity;
      if (inputTokens > limit || remaining < 1) return false;
      const output = Math.min(summaryMaxTokens, remaining);
      request.maxTokens = output;
      request.maxCompletionTokens = output;
      if (
        request.thinkingEnabled &&
        typeof request.thinkingBudget === "number" &&
        request.thinkingBudget >= output
      ) {
        request.thinkingBudget = Math.max(1, output - 1024);
        if (output < 2) request.thinkingEnabled = false;
      }
      return true;
    };
    const preparedMessages =
      prepareResultContract(request, profile, model).request.messages ?? [];
    const submissionMessages = preparedMessages.slice(
      request.messages?.length ?? 0
    );
    const calculator = pipeline.tokenPorts.getContextTokenCalculator();
    if (pipeline.countCompressionInput) {
      const inputs = assembled
        ? [
            ...assembled.messages.map((message) => ({
              text: message.nativeToolExchange
                ? nativeReplayTokenText(message.nativeToolExchange.messages)
                : requestText(message),
              attachments: message._attachments,
            })),
            { text: instruction },
            ...submissionMessages.map((message) => ({
              text: requestText(message),
            })),
          ]
        : preparedMessages.map((message) => ({
            text: requestText(message),
          }));
      if (
        assembled &&
        request.messages?.some((message) =>
          requestText(message).includes("[[VCPToolUse=Forbidden]]")
        )
      )
        inputs.push({ text: "[[VCPToolUse=Forbidden]]" });
      if (request.tools?.length)
        inputs.push({ text: JSON.stringify(request.tools) });
      return fitOutput(
        await pipeline.countCompressionInput(
          binding,
          inputs,
          input.parameters ?? pipeline.agent.parameters,
          signal
        )
      );
    }
    const counts = assembled
      ? await Promise.all([
          ...assembled.messages.map((message) =>
            pipeline.tokens.calculateMessageTokens(
              message.nativeToolExchange
                ? nativeReplayTokenText(message.nativeToolExchange.messages)
                : requestText(message),
              binding.modelId,
              message._attachments
            )
          ),
          calculator.calculateTokens(instruction, binding.modelId),
          ...submissionMessages.map((message) =>
            calculator.calculateTokens(requestText(message), binding.modelId)
          ),
        ])
      : await Promise.all(
          preparedMessages.map((message) =>
            calculator.calculateTokens(requestText(message), binding.modelId)
          )
        );
    const declarations = request.tools?.length
      ? (
          await calculator.calculateTokens(
            JSON.stringify(request.tools),
            binding.modelId
          )
        ).count
      : 0;
    return fitOutput(
      counts.reduce((sum, count) => sum + count.count, declarations)
    );
  };
  let request = makeRequest(material);
  if (!(await awaitWithSignal(fits(request, material), signal))) {
    if (!legacy) {
      material = await rebuild();
      request = makeRequest(material);
    }
    if (!(await awaitWithSignal(fits(request, material), signal)))
      throw new ContextDependencyError(
        "摘要输入超出模型容量，请缩小压缩范围或选择容量更大的摘要模型。"
      );
  }
  signal.throwIfAborted();
  return request;
}

export function completeSummary(response: LlmResponse): string {
  if (!response.content?.trim())
    throw new ContextDependencyError(
      "摘要模型返回了空内容，请检查模型响应或更换摘要模型后重试。"
    );
  if (
    response.toolCalls?.length ||
    response.refusal ||
    ["length", "max_tokens", "content_filter"].includes(
      response.finishReason ?? ""
    )
  )
    throw new ContextDependencyError(
      "上下文交接未完整生成，历史已保留，请重试或手动压缩。"
    );
  return response.content;
}
