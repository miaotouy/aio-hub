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

import { inputBreakdown } from "../../context-utils/input-breakdown";
import { mediaReferenceList } from "../../image-references";
import { nativeReplayTokenText } from "../../execution/native-tools";
import { ContextDependencyError } from "../../../../shared/chat/context-errors";
import {
  describeInputBudget,
  encodedMediaBytes,
  exceedsInlineMediaBudget,
  resolveChatInputBudget,
} from "../../../../shared/chat/request-budget";
import type { LlmMessageContent } from "../../../../llm-apis/types";
import type { LlmModelInfo } from "../../../../types/llm-profiles";
import {
  requestReasoning,
  requestText,
  truncateRequestContent,
} from "../../../../shared/chat/request-content";
import { BUILTIN_CONTEXT_PROCESSORS } from "../../../../shared/chat/pipeline/processor-catalogue";
import type {
  ContextProcessor,
  PipelineContext,
} from "../../../../shared/chat/pipeline/types";
import { chatMediaTokenOptions } from "../../media-input";

import type {
  ContextTokenCalculator,
  ContextTokenPorts,
} from "../../../../shared/chat/pipeline/ports";

type BudgetMessage = PipelineContext["messages"][number];

type RequestBudget = {
  requiredHistoryIds: ReadonlySet<string>;
  nativeDeclarations?: unknown;
  /** The generation owner handles pressure using the full assembled request. */
  beforeLimit?: (
    context: PipelineContext,
    usage: { tokens: number; limit: number }
  ) => Promise<void>;
};

function budgetConfiguration(context: PipelineContext) {
  const { parameters, modelId } = context.agentConfig;
  const model = context.sharedData.get("model") as LlmModelInfo | undefined;
  const management = parameters?.contextManagement;
  const autoTrim = management?.enabled !== false;
  const maxTokens = resolveChatInputBudget(
    model?.tokenLimits?.contextLength,
    management?.maxContextTokens
  );
  const options = chatMediaTokenOptions(
    context.sharedData.get("profile"),
    modelId,
    context.capabilities,
    parameters?.imageCompression
  );
  const request = context.sharedData.get("requestBudget") as
    RequestBudget | undefined;
  return { modelId, maxTokens, autoTrim, options, request };
}

export function budgetMessageText(msg: BudgetMessage): string {
  const exchange = msg.nativeToolExchange;
  if (!exchange) return requestText(msg);
  const replay = nativeReplayTokenText(exchange.messages);
  return exchange.appendAttachments ? replay + requestText(msg) : replay;
}

function budgetDeclarationText(request?: RequestBudget): string {
  return request?.nativeDeclarations
    ? JSON.stringify(request.nativeDeclarations)
    : "";
}

function assertInlineMedia(contents: (string | LlmMessageContent[])[]) {
  let total = 0;
  function visit(content: string | LlmMessageContent[]) {
    if (typeof content === "string") return;
    for (const part of content) {
      if (part.type === "tool_result") {
        visit(part.toolResultContent);
        continue;
      }
      const data =
        part.type === "image"
          ? part.imageBase64
          : (part.type === "audio" ||
                part.type === "video" ||
                part.type === "document") &&
              part.source.type === "base64"
            ? part.source.data
            : undefined;
      if (data === undefined) continue;
      const bytes =
        typeof data === "string"
          ? data.length
          : encodedMediaBytes(data.byteLength);
      if (exceedsInlineMediaBudget(bytes, total))
        throw new ContextDependencyError(
          "本次请求的内联媒体过大。请压缩、剪成片段，或减少附件。"
        );
      total += bytes;
    }
  }
  contents.forEach(visit);
}

/** VCP and other late processors can add content after the history selection. */
export async function assertAssembledChatBudget(
  context: PipelineContext,
  calculator: ContextTokenCalculator
) {
  const { request, maxTokens, modelId, options } = budgetConfiguration(context);
  if (!request) return;
  assertInlineMedia(
    context.messages.flatMap((msg) =>
      msg.nativeToolExchange
        ? [
            ...msg.nativeToolExchange.messages.map(
              (message) => message.content
            ),
            ...(msg.nativeToolExchange.appendAttachments ? [msg.content] : []),
          ]
        : [msg.content]
    )
  );
  const counts = await Promise.all(
    context.messages.map((msg) =>
      calculator.calculateMessageTokens(
        budgetMessageText(msg),
        modelId,
        msg._attachments,
        options
      )
    )
  );
  const declarations = budgetDeclarationText(request);
  const declarationCount = declarations
    ? (await calculator.calculateMessageTokens(declarations, modelId)).count
    : 0;
  const totalTokens = counts.reduce(
    (total, result) => total + result.count,
    declarationCount
  );
  context.sharedData.set(
    "inputBreakdown",
    inputBreakdown(context, counts, declarationCount)
  );
  context.sharedData.set("assembledInputUsage", {
    tokens: totalTokens,
    limit: maxTokens,
  });
  await request.beforeLimit?.(context, {
    tokens: totalTokens,
    limit: maxTokens,
  });
  if (totalTokens > maxTokens)
    throw new ContextDependencyError(describeInputBudget(maxTokens));
}

/** Original processor implementation, with execution-owner services. */
export function createTokenLimiter({
  logger,
  getContextTokenCalculator,
}: ContextTokenPorts) {
  const hasReplayArtifacts = (msg: any): boolean =>
    !!msg.reasoningArtifacts?.some(
      (artifact: any) => artifact?.replayPolicy !== "never"
    );

  const recordDroppedReasoningArtifacts = (
    context: PipelineContext,
    messages: any[],
    reason: string
  ): void => {
    const dropped = messages.filter(hasReplayArtifacts);
    if (dropped.length === 0) return;

    const existing =
      (context.sharedData.get("reasoningArtifactsDropped") as any[]) || [];
    const records = dropped.map((msg) => ({
      sourceId: msg.sourceId,
      role: msg.role,
      reason,
      artifactCount: msg.reasoningArtifacts?.length || 0,
    }));
    context.sharedData.set("reasoningArtifactsDropped", [
      ...existing,
      ...records,
    ]);

    const message = `已丢弃 ${records.length} 条消息的 reasoning replay state：${reason}`;
    logger.warn(message, { records });
    context.logs.push({
      processorId: "primary:token-limiter",
      level: "warn",
      message,
    });
  };

  const tokenLimiter: ContextProcessor = {
    ...BUILTIN_CONTEXT_PROCESSORS.tokenLimiter,
    execute: async (context: PipelineContext) => {
      const tokenCalculatorService = getContextTokenCalculator(context);
      const { messages, agentConfig } = context;
      const contextManagement = agentConfig.parameters?.contextManagement;
      const {
        request,
        maxTokens,
        modelId,
        autoTrim,
        options: tokenCalcOptions,
      } = budgetConfiguration(context);
      if (request?.beforeLimit) return;
      // With auto-trim off, final validation checks the unmodified history.
      if (!autoTrim) return;
      const isRequired = (msg: PipelineContext["messages"][number]): boolean =>
        (typeof msg.sourceId === "string" &&
          request?.requiredHistoryIds.has(msg.sourceId)) ||
        !!msg._mergedSources?.some(isRequired);
      const isHistory = (msg: PipelineContext["messages"][number]) =>
        msg.sourceType === "session_history" && !isRequired(msg);
      const declarations = budgetDeclarationText(request);
      const declarationTokens = declarations
        ? (
            await tokenCalculatorService.calculateMessageTokens(
              declarations,
              modelId
            )
          ).count
        : 0;

      const messagesWithTokens = await Promise.all(
        messages.map(async (msg) => {
          const contentText = budgetMessageText(msg);

          // 使用 calculateMessageTokens 同时计算文本和附件(_attachments)的 Token
          const { count } = await tokenCalculatorService.calculateMessageTokens(
            contentText,
            modelId,
            msg._attachments, // 传入附件列表
            tokenCalcOptions
          );
          return { ...msg, tokenCount: count, charCount: contentText.length };
        })
      );

      const originalMessages = new Map(
        messagesWithTokens.map((msg, index) => [msg, messages[index]])
      );

      // 2. 区分历史消息和预设消息
      // sourceType === 'session_history' 为历史消息，其他均为预设/注入消息
      const historyMessages: typeof messagesWithTokens = [];
      const presetMessages: typeof messagesWithTokens = [];
      let presetTokens = declarationTokens;

      for (const msg of messagesWithTokens) {
        if (isHistory(msg)) {
          historyMessages.push(msg);
        } else {
          presetMessages.push(msg);
          presetTokens += msg.tokenCount;
        }
      }

      if (request && presetTokens > maxTokens)
        throw new ContextDependencyError(describeInputBudget(maxTokens));

      // 3. 计算旧历史可用预算
      const availableForHistory = maxTokens - presetTokens;

      if (availableForHistory <= 0) {
        const message = `预设消息 (${presetTokens} tokens) 已耗尽所有预算 (${maxTokens})，历史消息被完全截断。`;
        logger.warn(message);
        context.logs.push({
          processorId: "primary:token-limiter",
          level: "warn",
          message,
        });
        // 只保留预设消息
        recordDroppedReasoningArtifacts(
          context,
          messages.filter(isHistory),
          "历史消息被 Token 限制器完全截断"
        );
        context.messages = messages.filter((m) => !isHistory(m));
        return;
      }

      // 4. 对历史消息进行从后往前的截断
      let currentHistoryTokens = 0;
      let currentHistoryChars = 0;
      let keepCount = 0;
      let totalSavedTokens = 0;
      let partialTruncatedCount = 0;

      // 获取保留字符数配置 (默认为 0，即不保留)
      const retainedCharacters = contextManagement?.retainedCharacters ?? 0;

      // 记录哪些消息需要被保留，以及是否被修改过
      const finalHistoryMessages: Array<{ original: any; final: any }> = [];

      for (let i = historyMessages.length - 1; i >= 0; i--) {
        const msg = historyMessages[i];

        if (currentHistoryTokens + msg.tokenCount <= availableForHistory) {
          // 预算充足，完整保留
          currentHistoryTokens += msg.tokenCount;
          currentHistoryChars += msg.charCount;
          keepCount++;
          finalHistoryMessages.push({
            original: originalMessages.get(msg)!,
            final: msg,
          });
        } else {
          if (msg.nativeToolExchange) break;
          // 预算不足，尝试截断保留开头
          const referenceList = mediaReferenceList(
            msg._mediaReferences?.filter((ref) => !ref.receipt)
          );
          const withoutList = (text: string) =>
            referenceList ? text.replace(referenceList, "") : text;
          const body =
            typeof msg.content === "string"
              ? withoutList(msg.content)
              : msg.content.map((part) =>
                  part.type === "text"
                    ? { ...part, text: withoutList(part.text) }
                    : part
                );
          let truncatedContent =
            retainedCharacters > 0 && !hasReplayArtifacts(msg)
              ? truncateRequestContent(body, retainedCharacters)
              : undefined;
          if (truncatedContent !== undefined && referenceList) {
            truncatedContent =
              typeof truncatedContent === "string"
                ? truncatedContent + referenceList
                : [...truncatedContent, { type: "text", text: referenceList }];
          }
          if (truncatedContent !== undefined) {
            const retainedReasoning = requestReasoning(truncatedContent);
            const retainedText = requestText({
              ...msg,
              content: truncatedContent,
              reasoningContent: undefined,
            });
            // 重新计算截断后的 Token
            const { count: truncatedTokens } =
              await tokenCalculatorService.calculateMessageTokens(
                retainedText,
                modelId,
                msg._attachments,
                tokenCalcOptions
              );

            // 如果截断后能放得下
            if (currentHistoryTokens + truncatedTokens <= availableForHistory) {
              totalSavedTokens += msg.tokenCount - truncatedTokens;
              partialTruncatedCount++;

              // 创建一个新的消息对象，包含修改后的内容
              const truncatedMsg = {
                ...msg,
                content: truncatedContent,
                reasoningContent: retainedReasoning || undefined,
                reasoningArtifacts: undefined,
                tokenCount: truncatedTokens,
                charCount: retainedText.length,
                _mediaReferences: msg._mediaReferences?.filter(
                  (ref) => !ref.receipt
                ),
                isTruncated: true, // 标记已被截断
              };

              currentHistoryTokens += truncatedTokens;
              currentHistoryChars += truncatedMsg.charCount;
              keepCount++;
              finalHistoryMessages.push({
                original: originalMessages.get(msg)!,
                final: truncatedMsg,
              });
            }
          }

          // 无论是否截断成功，一旦遇到第一条放不下的消息（处理完后），
          // 更早的消息都无法保留，直接结束循环。
          // 被丢弃消息节省的 Token 统一在循环外用原始总量减去保留量重算。
          break;
        }
      }

      // 计算总节省 Token 和 字符
      const originalHistoryTokens = historyMessages.reduce(
        (sum, m) => sum + m.tokenCount,
        0
      );
      const originalHistoryChars = historyMessages.reduce(
        (sum, m) => sum + m.charCount,
        0
      );
      const originalPresetChars = presetMessages.reduce(
        (sum, m) => sum + m.charCount,
        0
      );

      totalSavedTokens = originalHistoryTokens - currentHistoryTokens;
      const totalSavedChars = originalHistoryChars - currentHistoryChars;

      // 5. 重组最终消息列表 (保持原有顺序)
      // 建立一个从原始消息到最终消息（可能是截断后的）的映射
      const finalMsgMap = new Map<any, any>();

      // 预设消息直接映射
      presetMessages.forEach((msg) => {
        finalMsgMap.set(originalMessages.get(msg)!, msg);
      });

      // 历史消息使用我们计算好的结果
      finalHistoryMessages.forEach((item) => {
        finalMsgMap.set(item.original, item.final);
      });

      // 按照原始 messages 的顺序构造最终列表
      // 这样可以保持预设消息和历史消息的相对顺序（虽然通常预设在前，历史在后）
      const newContextMessages = messages
        .filter((m) => finalMsgMap.has(m))
        .map((m) => finalMsgMap.get(m));

      recordDroppedReasoningArtifacts(
        context,
        historyMessages
          .map((msg) => originalMessages.get(msg)!)
          .filter((msg) => !finalMsgMap.has(msg)),
        "历史消息超出 Token 预算被删除"
      );

      const originalHistoryCount = historyMessages.length;
      const finalHistoryCount = keepCount;
      // truncatedCount 包含：被完全删除的消息 + 被部分截断的消息
      const deletedCount = originalHistoryCount - finalHistoryCount;
      const truncatedCount = deletedCount + partialTruncatedCount;

      context.messages = newContextMessages;

      // 将统计信息写入 sharedData 供预览使用
      context.sharedData.set("tokenLimiterStats", {
        originalHistoryCount,
        finalHistoryCount,
        truncatedCount,
        presetTokens,
        historyTokens: currentHistoryTokens,
        totalTokens: presetTokens + currentHistoryTokens,
        savedTokens: totalSavedTokens,
        savedChars: totalSavedChars,
        originalTotalChars: originalPresetChars + originalHistoryChars,
      });

      const message = `Token 限制处理完成。预设占用 ${presetTokens}，历史可用 ${availableForHistory}。保留历史 ${finalHistoryCount}/${originalHistoryCount} 条。`;
      logger.info(message, {
        originalHistoryCount,
        finalHistoryCount,
        truncatedCount,
        presetTokens,
        historyTokens: currentHistoryTokens,
        totalTokens: presetTokens + currentHistoryTokens,
        savedTokens: totalSavedTokens,
      });
      context.logs.push({
        processorId: "primary:token-limiter",
        level: "info",
        message,
      });
    },
  };

  return tokenLimiter;
}
