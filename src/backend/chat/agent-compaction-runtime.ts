// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ChatGenerationSessionScope } from "./generation-session-runtime";
import type { ChatPipelineScope } from "./pipeline-runtime";
import type { PipelineContext } from "../../shared/chat/pipeline/types";
import type { LlmRequestOptions, LlmResponse } from "../../llm-apis/types";
import { getMessageText } from "../../shared/chat/content";
import {
  compressionCoveredIds,
  effectiveChatHistory,
} from "../../shared/chat/effective-history";
import { buildEffectiveParameters } from "../../shared/chat/parameter-config";
import { ContextDependencyError } from "../../shared/chat/context-errors";
import { executionNodes } from "./execution-nodes";
import { insertCompressionCheckpoint } from "./execution/compression-checkpoint";
import { nativeReplayTokenText } from "./execution/native-tools";
import { insertRuntimeContext } from "./context-utils/runtime-context";
import {
  CONTINUATION_SUMMARY_PROMPT,
  ContextCompacted,
  CompactionUserHandoff,
  preparedChatMessages,
  type ChatInputUsage,
} from "./execution/agent-compaction";
import type { SingleNodeExecuteParams } from "./execution/types";
import type { ChatSessionDetail } from "../../shared/chat/session";
import { groupCompressionMessages } from "../../shared/chat/context-compression-counting";
import { prepareTokenInput } from "./context-utils/token-input-runtime";
import { fromLocalMedia } from "../../shared/chat/pipeline-attachment";
import { resolveEffectiveImageMaxDimension } from "../../shared/chat/image-dimensions";
import { resolveCompressionTokenThreshold } from "../../shared/chat/context-compression-threshold";

/** One compaction cycle belongs to one accepted generation, including cancellation and saves. */
export function createAgentCompactionRuntime({
  owner,
  pipeline,
  sendSummary,
  claimUserHandoff,
  persist,
  runCompression,
}: {
  owner: ChatGenerationSessionScope;
  pipeline: ChatPipelineScope;
  sendSummary(request: LlmRequestOptions): Promise<LlmResponse>;
  claimUserHandoff(): Promise<boolean>;
  persist: ChatGenerationSessionScope["persistSession"];
  runCompression<T>(
    count: number,
    operation: (signal: AbortSignal) => Promise<T>
  ): Promise<T>;
}) {
  let reminded = false;
  const config = pipeline.agent.parameters?.contextCompression;
  const modelId = owner.snapshot.binding.modelId;
  const countTokens = async (text: string) =>
    (
      await pipeline.tokenPorts
        .getContextTokenCalculator()
        .calculateTokens(text, modelId)
    ).count;

  const commit = async (
    throughNodeId: string,
    summary: string,
    signal: AbortSignal
  ) => {
    signal.throwIfAborted();
    if (!config?.enabled || !summary.trim())
      throw new Error("请提供完整的上下文交接正文。");
    const path = executionNodes.getNodePath(owner.session, throughNodeId);
    const boundary = path[path.length - 1];
    if (
      !boundary ||
      boundary.id !== throughNodeId ||
      boundary.status !== "complete"
    )
      throw new Error("请等待本批工具完成后整理上下文。");
    const selected = effectiveChatHistory(path).filter(
      (node) => !!node.parentId
    );
    if (!selected.length) throw new Error("当前没有可整理的历史。");
    const latestUser = [...path]
      .reverse()
      .find(
        (node) => node.role === "user" && !node.metadata?.isCompressionNode
      );
    const task = latestUser ? getMessageText(latestUser) : "";
    const content = [
      summary.trim(),
      task ? "\n当前用户要求原文：\n" + JSON.stringify(task) : "",
    ].join("\n");
    const model = pipeline.profile.models.find((entry) => entry.id === modelId);
    const maxImageDimension = resolveEffectiveImageMaxDimension(
      model?.capabilities,
      pipeline.agent.parameters?.imageCompression
    );
    const [tokens, originalCounts] = await Promise.all([
      countTokens(content),
      Promise.all(
        selected.map(async (node) => {
          const prepared = await prepareTokenInput(
            {
              text: node.metadata?.nativeToolExchange
                ? nativeReplayTokenText(
                    node.metadata.nativeToolExchange.messages
                  )
                : getMessageText(node),
              assets: node.attachments ?? [],
              virtualAttachments: node.virtualAttachments,
              modelId,
              profileId: owner.snapshot.binding.profileId,
              hasVision: model?.capabilities?.vision === true,
            },
            pipeline.attachments
          );
          const local = await pipeline.attachments.resolveAttachmentsBatch(
            (node.localMedia ?? []).map(fromLocalMedia),
            modelId,
            owner.snapshot.binding.profileId,
            { silent: true }
          );
          for (const item of local) {
            if (item.type === "text" && item.content)
              prepared.combinedText += item.content;
            else prepared.mediaAttachments.push(item.asset);
          }
          return pipeline.tokens.calculateMessageTokens(
            prepared.combinedText,
            modelId,
            prepared.mediaAttachments,
            { maxImageDimension }
          );
        })
      ),
    ]);
    const before = originalCounts.reduce((sum, item) => sum + item.count, 0);
    signal.throwIfAborted();
    if (tokens >= before)
      throw new Error("交接仍然过长，请精简已完成工作的细节后重新整理上下文。");
    const draft = JSON.parse(
      JSON.stringify(owner.session)
    ) as ChatSessionDetail;
    const node = executionNodes.createNode({
      role: config.summaryRole ?? "system",
      content,
      parentId: throughNodeId,
      status: "complete",
      metadata: {
        isCompressionNode: true,
        compressedNodeIds: compressionCoveredIds(selected),
        compressionTimestamp: Date.now(),
        originalTokenCount: before,
        originalMessageCount: selected.reduce(
          (sum, item) => sum + (item.metadata?.originalMessageCount ?? 1),
          0
        ),
        tokenCount: tokens,
        contentTokens: tokens,
      },
    });
    insertCompressionCheckpoint(draft, node);
    signal.throwIfAborted();
    await persist(draft);
    // Publish only after the owner's atomic checkpoint accepted the new tree.
    for (const [id, incoming] of Object.entries(draft.nodes)) {
      const current = owner.session.nodes[id];
      if (current) {
        for (const key of Object.keys(current))
          if (!(key in incoming))
            delete (current as unknown as Record<string, unknown>)[key];
        Object.assign(current, incoming);
      } else owner.session.nodes[id] = incoming;
    }
    owner.session.activeLeafId = draft.activeLeafId;
    reminded = false;
    return owner.session.nodes[node.id];
  };

  const beforeLimit =
    (params: SingleNodeExecuteParams) =>
    async (context: PipelineContext, usage: ChatInputUsage) => {
      const model = pipeline.profile.models.find(
        (entry) => entry.id === modelId
      );
      const output = Math.max(
        1,
        pipeline.agent.parameters?.maxCompletionTokens ??
          pipeline.agent.parameters?.maxTokens ??
          config?.summaryMaxTokens ??
          4096
      );
      const limit = Math.min(
        usage.limit,
        Math.max(1, (model?.tokenLimits?.contextLength ?? usage.limit) - output)
      );
      const threshold = resolveCompressionTokenThreshold(config, usage.limit);
      // 百分比随有效上下文预算变化；预留输出空间后仍须能生成交接。
      // 旧固定数配置保留原有的 85% 容量保护线。
      const hard = Math.min(
        threshold,
        config?.tokenThresholdMode === "percentage"
          ? limit
          : Math.floor(limit * 0.85)
      );
      const soft = Math.min(hard, Math.floor(limit * 0.65));
      context.sharedData.set("compactionBudget", {
        limit,
        tokens: usage.tokens,
        threshold: hard,
      });
      const count = groupCompressionMessages(
        effectiveChatHistory(params.currentPathToUserNode).filter(
          (node) => !!node.parentId && !node.metadata?.isCompressionNode
        ),
        config?.countUnit ?? "message"
      ).length;
      const countTriggered =
        (config?.triggerMode === "count" || config?.triggerMode === "both") &&
        count > (config.countThreshold ?? 50) &&
        count >= (config.minHistoryCount ?? 15);
      if (usage.tokens < hard && !countTriggered && !params.forceCompaction) {
        if (params.compaction && !reminded && usage.tokens >= soft) {
          const reminder = `上下文容量提醒：本轮组装估算 ${usage.tokens} Token，可用输入约 ${limit} Token（模型容量与智能体预算）。请在合适的工作边界独占调用 context_compact，交接后将自动继续当前任务。`;
          const message = {
            role: "user" as const,
            content: reminder,
            sourceType: "anchor_injection" as const,
            sourceId: "context-compaction-reminder",
          };
          if (usage.tokens + (await countTokens(reminder)) <= limit) {
            if (params.nativeTools?.replay.length) {
              context.sharedData.set("compactionTailMessages", [
                { role: "user", content: reminder },
              ]);
              reminded = true;
            } else if (insertRuntimeContext(context, message, true))
              reminded = true;
          }
        }
        return;
      }
      if (await claimUserHandoff()) throw new CompactionUserHandoff();
      params.abortController.signal.throwIfAborted();
      if (usage.tokens > limit)
        throw new ContextDependencyError(
          "本批结果已超出可用于生成交接的上下文容量。结果已保留，请手动压缩历史或缩小输入后继续。"
        );
      if (params.automaticCompactionAttempted)
        throw new ContextDependencyError(
          "整理后上下文仍接近容量上限，请进一步压缩历史或缩小输入后继续。"
        );
      const boundary =
        params.currentPathToUserNode[params.currentPathToUserNode.length - 1];
      if (!boundary) return;
      const summary = await runCompression(
        params.currentPathToUserNode.length,
        async (compressionSignal) => {
          const requestSignal = AbortSignal.any([
            params.abortController.signal,
            compressionSignal,
          ]);
          const messages = preparedChatMessages(context);
          if (params.splitVcpResponses) {
            const marker = "[[VCPToolUse=Forbidden]]";
            const first = messages[0];
            // VCP consumes only the marker; preserve the existing message prefix.
            if (first?.role === "system") {
              if (typeof first.content === "string") first.content += marker;
              else {
                const textIndex = first.content.findIndex(
                  (part) => part.type === "text"
                );
                first.content = first.content.map((part, index) =>
                  index === textIndex && part.type === "text"
                    ? { ...part, text: part.text + marker }
                    : part
                );
                if (textIndex < 0)
                  first.content.push({ type: "text", text: marker });
              }
            } else messages.unshift({ role: "system", content: marker });
          }
          const request: LlmRequestOptions = {
            ...buildEffectiveParameters(pipeline.agent.parameters ?? {}),
            profileId: owner.snapshot.binding.profileId,
            modelId,
            messages: [
              ...messages,
              ...(params.nativeTools?.replay ?? []),
              { role: "user", content: CONTINUATION_SUMMARY_PROMPT },
            ],
            tools: params.nativeTools?.declarations,
            managedNativeTools: params.nativeTools?.adapterId,
            disableManagedToolCalls: true,
            omitNativeToolParameters: !params.nativeTools,
            toolChoice: "none",
            maxTokens: config?.summaryMaxTokens ?? 4096,
            maxCompletionTokens: config?.summaryMaxTokens ?? 4096,
            stream: false,
            signal: requestSignal,
            timeout: pipeline.settings.requestSettings.timeout,
            inspectorContext: {
              toolName: "llm-chat",
              sessionId: owner.session.id,
              purpose: "context-compress",
            },
          };
          const instructionTokens = await countTokens(
            CONTINUATION_SUMMARY_PROMPT
          );
          if (usage.tokens + instructionTokens > limit)
            throw new ContextDependencyError(
              "当前上下文已放不下交接请求，请手动压缩历史后继续。"
            );
          const response = await sendSummary(request);
          requestSignal.throwIfAborted();
          if (
            !response.content?.trim() ||
            response.toolCalls?.length ||
            response.refusal ||
            ["length", "max_tokens", "content_filter"].includes(
              response.finishReason ?? ""
            )
          )
            throw new ContextDependencyError(
              "上下文交接未完整生成，历史已保留，请重试或手动压缩。"
            );
          return commit(boundary.id, response.content, requestSignal);
        }
      );
      throw new ContextCompacted(summary.id);
    };

  return {
    commit: (throughNodeId: string, summary: string, signal: AbortSignal) =>
      runCompression(
        executionNodes.getNodePath(owner.session, throughNodeId).length,
        (compressionSignal) =>
          commit(
            throughNodeId,
            summary,
            AbortSignal.any([signal, compressionSignal])
          )
      ),
    beforeLimit,
  };
}
