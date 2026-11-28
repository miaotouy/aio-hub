import {
  processorResult,
  type ContextProcessor,
} from "../../../types/pipeline";
import type { ProcessableMessage } from "../../../types/context";
import { countTokensBatch } from "@/utils/tokenCounting";
import { resolveChatInputBudget } from "../../../../../../../src/shared/chat/request-budget";
import { contentToTokenText } from "../../../utils/contextTokenUsage";
import { createModuleLogger } from "@/utils/logger";

const logger = createModuleLogger("llm-chat/token-limiter");
const TRUNCATION_SUFFIX = "\n...(已截断)";

export interface TokenLimiterConfig {
  enabled?: boolean;
  maxContextTokens?: number;
  retainedCharacters?: number;
}

export interface TokenLimiterStats {
  originalHistoryCount: number;
  finalHistoryCount: number;
  truncatedCount: number;
  presetTokens: number;
  historyTokens: number;
  totalTokens: number;
  savedTokens: number;
  savedChars: number;
  originalTotalChars: number;
}

export function limitHistoryByTokens(
  messages: ProcessableMessage[],
  counts: number[],
  maxTokens: number,
  retainedCharacters = 0,
  partialCounts: Array<number | undefined> = [],
  requiredSourceId?: string
): { messages: ProcessableMessage[]; stats: TokenLimiterStats } {
  const counted = messages.map((message, index) => ({
    message,
    tokens: counts[index] ?? 0,
    chars: contentToTokenText(message.content).length,
    partialTokens: partialCounts[index],
  }));
  const isHistory = (message: ProcessableMessage) =>
    message.sourceType === "session_history" &&
    (requiredSourceId === undefined || message.sourceId !== requiredSourceId);
  const history = counted.filter((item) => isHistory(item.message));
  const fixed = counted.filter((item) => !isHistory(item.message));
  const presetTokens = fixed.reduce((total, item) => total + item.tokens, 0);
  const originalHistoryTokens = history.reduce(
    (total, item) => total + item.tokens,
    0
  );
  const originalHistoryChars = history.reduce(
    (total, item) => total + item.chars,
    0
  );
  const available = maxTokens - presetTokens;
  const kept = new Map<ProcessableMessage, ProcessableMessage>();
  let used = 0;
  let finalHistoryChars = 0;
  let truncatedCount = 0;

  if (available > 0) {
    for (let index = history.length - 1; index >= 0; index -= 1) {
      const item = history[index];
      if (used + item.tokens <= available) {
        kept.set(item.message, item.message);
        used += item.tokens;
        finalHistoryChars += item.chars;
        continue;
      }
      if (
        retainedCharacters > 0 &&
        typeof item.message.content === "string" &&
        retainedCharacters < item.message.content.length &&
        item.partialTokens !== undefined
      ) {
        const content =
          item.message.content.slice(0, retainedCharacters) + TRUNCATION_SUFFIX;
        const partialTokens = item.partialTokens;
        if (used + partialTokens <= available) {
          kept.set(item.message, { ...item.message, content });
          used += partialTokens;
          finalHistoryChars += content.length;
          truncatedCount += 1;
        }
      }
      break;
    }
  }

  const finalMessages = messages.flatMap((message) => {
    if (!isHistory(message)) return [message];
    const retained = kept.get(message);
    return retained ? [retained] : [];
  });
  return {
    messages: finalMessages,
    stats: {
      originalHistoryCount: history.length,
      finalHistoryCount: kept.size,
      truncatedCount,
      presetTokens,
      historyTokens: used,
      totalTokens: presetTokens + used,
      savedTokens: originalHistoryTokens - used,
      savedChars: originalHistoryChars - finalHistoryChars,
      originalTotalChars:
        fixed.reduce((total, item) => total + item.chars, 0) +
        originalHistoryChars,
    },
  };
}

export const tokenLimiter: ContextProcessor = {
  id: "primary:token-limiter",
  name: "Token 限制器",
  description: "在最终格式化前按文本 Token 预算裁剪较早历史消息。",
  priority: 700,
  isCore: true,
  defaultEnabled: true,
  execute: async (context) => {
    const config = (
      context.agentConfig?.parameters as
        { contextManagement?: TokenLimiterConfig } | undefined
    )?.contextManagement;
    if (config?.enabled === false) {
      return processorResult.skipped("已关闭自动裁剪历史消息。");
    }
    const model = context.sharedData.get("model") as
      { tokenLimits?: { contextLength?: number } } | undefined;
    const maxTokens = resolveChatInputBudget(
      model?.tokenLimits?.contextLength,
      config?.maxContextTokens
    );
    const requiredSourceId = context.sharedData.get(
      "requiredHistorySourceId"
    ) as string | undefined;
    if (context.messages.length === 0) {
      return processorResult.skipped("当前没有需要进行 Token 限制的消息。");
    }

    const retainedCharacters = config?.retainedCharacters ?? 0;
    const originalTexts = context.messages.map((message) =>
      contentToTokenText(message.content)
    );
    const result = await countTokensBatch(originalTexts);
    const partialCounts: Array<number | undefined> = new Array(
      context.messages.length
    ).fill(undefined);
    const partialCandidates = context.messages.flatMap((message, index) => {
      if (
        message.sourceType !== "session_history" ||
        retainedCharacters <= 0 ||
        typeof message.content !== "string" ||
        retainedCharacters >= message.content.length
      ) {
        return [];
      }
      return [
        {
          index,
          content:
            message.content.slice(0, retainedCharacters) + TRUNCATION_SUFFIX,
        },
      ];
    });
    let partialCountFallback = false;
    if (partialCandidates.length > 0) {
      const partialResult = await countTokensBatch(
        partialCandidates.map((candidate) => candidate.content)
      );
      partialCountFallback = partialResult.fallback;
      partialCandidates.forEach((candidate, index) => {
        partialCounts[candidate.index] = partialResult.counts[index];
      });
    }
    const limited = limitHistoryByTokens(
      context.messages,
      result.counts,
      maxTokens,
      retainedCharacters,
      partialCounts,
      requiredSourceId
    );
    context.messages = limited.messages;
    context.sharedData.set("tokenLimiterStats", limited.stats);
    const overflowTokens = Math.max(0, limited.stats.presetTokens - maxTokens);
    const fixedBudgetExhausted = limited.stats.presetTokens >= maxTokens;
    const historyFullyRemoved =
      limited.stats.originalHistoryCount > 0 &&
      limited.stats.finalHistoryCount === 0;
    const details = {
      ...limited.stats,
      maxContextTokens: maxTokens,
      overflowTokens,
      historyFullyRemoved,
      tokenCountFallback: result.fallback,
      partialCountFallback,
    };
    const message = `Token 限制完成：保留 ${limited.stats.finalHistoryCount}/${limited.stats.originalHistoryCount} 条历史消息，节省 ${limited.stats.savedTokens} Token。`;
    const degradationReasons: string[] = [];
    if (fixedBudgetExhausted) {
      const budgetMessage =
        overflowTokens > 0
          ? `固定消息已超出预算 ${overflowTokens} Token`
          : "固定消息已耗尽 Token 预算";
      degradationReasons.push(
        `${budgetMessage}${historyFullyRemoved ? "，历史消息已全部删除" : ""}。`
      );
    }
    if (result.fallback || partialCountFallback) {
      degradationReasons.push("Token IPC 不可用，已使用字符估算安全降级。");
    }
    if (degradationReasons.length > 0) {
      const degradedMessage = `${message} ${degradationReasons.join(" ")}`;
      logger.warn(degradedMessage, details);
      return processorResult.degraded(degradedMessage, details);
    }

    logger.info(message, details);
    return processorResult.applied(message, details);
  },
};
