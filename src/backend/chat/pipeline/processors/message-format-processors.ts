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

/**
 * 消息格式化处理器集合
 * 这些处理器负责在将消息发送给 LLM 之前进行最终的格式转换和调整。
 * 对应架构中的 Step 5: 消息格式化
 */

import {
  joinedRequestContent,
  requestBody,
  requestText,
} from "../../../../shared/chat/request-content";
import {
  AvailableFormatters,
  DEFAULT_SEPARATOR,
  DEFAULT_USER_PLACEHOLDER,
  DEFAULT_ASSISTANT_PLACEHOLDER,
} from "../../../../shared/chat/pipeline/formatter-catalogue";
import { BUILTIN_CONTEXT_PROCESSORS } from "../../../../shared/chat/pipeline/processor-catalogue";
import type {
  ContextProcessor,
  PipelineContext,
} from "../../../../shared/chat/pipeline/types";
import type { ProcessableMessage } from "../../../../shared/chat/context";
import type { LlmModelInfo } from "../../../../types/llm-profiles";
import type { ContextPostProcessRule } from "../../../../shared/chat/llm";

import type { ContextTokenPorts } from "../../../../shared/chat/pipeline/ports";
import { markSummaryTail } from "../../execution/summary-material";

/** Original processor implementation, with execution-owner services. */
export function createMessageFormatters({
  logger,
  getContextTokenCalculator,
}: ContextTokenPorts) {
  // --- 1. 核心处理逻辑 ---

  const hasReplayArtifacts = (msg: ProcessableMessage): boolean =>
    !!msg.nativeToolExchange ||
    !!msg.reasoningArtifacts?.some(
      (artifact) => artifact.replayPolicy !== "never"
    );

  const handleMergeSystemToHead = (
    messages: ProcessableMessage[],
    separator: string
  ): ProcessableMessage[] => {
    if (messages.some((message) => message._preserveMessageBoundary)) {
      const result: ProcessableMessage[] = [];
      let segment: ProcessableMessage[] = [];
      for (const message of messages) {
        if (message._preserveMessageBoundary) {
          result.push(...handleMergeSystemToHead(segment, separator), message);
          segment = [];
        } else segment.push(message);
      }
      return [...result, ...handleMergeSystemToHead(segment, separator)];
    }
    const systemMessages: ProcessableMessage[] = [];
    const nonSystemMessages: ProcessableMessage[] = [];

    for (const msg of messages) {
      if (msg.role === "system" && !hasReplayArtifacts(msg)) {
        systemMessages.push(msg);
      } else {
        nonSystemMessages.push(msg);
      }
    }

    if (systemMessages.length <= 1) {
      return messages;
    }

    const mergedSystemContent = joinedRequestContent(
      systemMessages.map((msg) => msg.content),
      separator
    );

    const mergedSystemMessage: ProcessableMessage = {
      role: "system",
      content: mergedSystemContent,
      sourceType: "merged",
      _mergedSources: systemMessages,
      _mergedContent: structuredClone(mergedSystemContent),
      _mergeSeparator: separator,
      _attachments: systemMessages.flatMap((msg) => msg._attachments || []),
    };

    logger.debug("合并 system 消息", {
      originalCount: systemMessages.length,
      mergedLength: requestBody(mergedSystemContent).length,
    });

    return [mergedSystemMessage, ...nonSystemMessages];
  };

  const handleMergeConsecutiveRoles = (
    messages: ProcessableMessage[],
    separator: string
  ): ProcessableMessage[] => {
    if (messages.length < 2) return messages;

    const result: ProcessableMessage[] = [];
    let currentGroup: ProcessableMessage[] = [];

    const flushGroup = () => {
      if (currentGroup.length > 1) {
        const mergedContent = joinedRequestContent(
          currentGroup.map((msg) => msg.content),
          separator
        );
        result.push({
          role: currentGroup[0].role,
          content: mergedContent,
          sourceType: "merged",
          _mergedSources: currentGroup,
          _mergedContent: structuredClone(mergedContent),
          _mergeSeparator: separator,
          _attachments: currentGroup.flatMap((msg) => msg._attachments || []),
        });
      } else if (currentGroup.length === 1) {
        result.push(currentGroup[0]);
      }
      currentGroup = [];
    };

    for (let i = 0; i < messages.length; i++) {
      const current = messages[i];
      if (current._preserveMessageBoundary || hasReplayArtifacts(current)) {
        flushGroup();
        result.push(current);
        continue;
      }

      const previous = currentGroup[currentGroup.length - 1];
      if (previous && current.role === previous.role) {
        currentGroup.push(current);
      } else {
        flushGroup();
        currentGroup = [current];
      }
    }

    flushGroup();

    return result;
  };

  const handleEnsureAlternatingRoles = (
    messages: ProcessableMessage[],
    userPlaceholder: string = DEFAULT_USER_PLACEHOLDER,
    assistantPlaceholder: string = DEFAULT_ASSISTANT_PLACEHOLDER
  ): ProcessableMessage[] => {
    if (messages.length < 2) return messages;
    const result: ProcessableMessage[] = [];

    for (let i = 0; i < messages.length; i++) {
      const current = messages[i];
      result.push(current);

      if (i < messages.length - 1) {
        const next = messages[i + 1];
        if (
          current._preserveMessageBoundary ||
          next._preserveMessageBoundary ||
          hasReplayArtifacts(current) ||
          hasReplayArtifacts(next)
        ) {
          continue;
        }
        if (current.role === "assistant" && next.role === "assistant") {
          result.push({ role: "user", content: userPlaceholder });
        } else if (current.role === "user" && next.role === "user") {
          result.push({ role: "assistant", content: assistantPlaceholder });
        }
      }
    }
    return result;
  };

  const handleConvertSystemToUser = (
    messages: ProcessableMessage[]
  ): ProcessableMessage[] => {
    return messages.map((msg) => {
      if (
        msg.role === "system" &&
        !msg._preserveMessageBoundary &&
        !hasReplayArtifacts(msg)
      ) {
        return { ...msg, role: "user" as const };
      }
      return msg;
    });
  };

  // --- 2. 子处理器定义 (用于 UI 配置和元数据) ---

  // --- 3. 导出 ---

  /**
   * 统一的消息格式化处理器
   * 负责按顺序执行所有启用的格式化规则
   */
  const messageFormatter: ContextProcessor = {
    ...BUILTIN_CONTEXT_PROCESSORS.messageFormatter,
    execute: async (context: PipelineContext) => {
      markSummaryTail(context.messages);
      const tokenCalculatorService = getContextTokenCalculator(context);
      // 计算 Token 和字符数辅助函数
      const calculateTotals = async (
        msgs: ProcessableMessage[],
        modelId: string
      ) => {
        let totalTokens = 0;
        let totalChars = 0;
        for (const msg of msgs) {
          const contentStr = requestText(msg);
          totalChars += contentStr.length;
          try {
            const result = await tokenCalculatorService.calculateTokens(
              contentStr,
              modelId
            );
            totalTokens += result.count;
          } catch (error) {
            logger.warn("计算 Token 失败", { error, msg });
          }
        }
        return { totalTokens, totalChars };
      };

      const isPreview = context.sharedData.get("isPreviewMode");
      let inputTokens = 0;
      let inputChars = 0;

      if (isPreview && context.agentConfig.modelId) {
        const { totalTokens, totalChars } = await calculateTotals(
          context.messages,
          context.agentConfig.modelId
        );
        inputTokens = totalTokens;
        inputChars = totalChars;
      }

      // 1. 获取并合并规则配置 (Agent 优先，模型兜底)
      const agentRules =
        context.agentConfig.parameters?.contextPostProcessing?.rules || [];

      const model = context.sharedData.get("model") as LlmModelInfo | undefined;
      let modelRules: ContextPostProcessRule[] = [];

      if (model?.defaultPostProcessingRules) {
        if (
          model.defaultPostProcessingRules.length > 0 &&
          typeof model.defaultPostProcessingRules[0] === "string"
        ) {
          modelRules = (
            model.defaultPostProcessingRules as unknown as string[]
          ).map((id) => ({
            type: id,
            enabled: true,
          }));
        } else {
          modelRules =
            model.defaultPostProcessingRules as ContextPostProcessRule[];
        }
      }

      const mergedRulesMap = new Map<string, ContextPostProcessRule>();

      // 默认启用状态
      AvailableFormatters.forEach((p) => {
        mergedRulesMap.set(p.id, {
          type: p.id,
          enabled: p.defaultEnabled !== false,
        });
      });

      // 模型规则覆盖
      modelRules.forEach((rule: any) => {
        mergedRulesMap.set(rule.type, rule);
      });

      // Agent 规则覆盖
      agentRules.forEach((rule: any) => {
        mergedRulesMap.set(rule.type, rule);
      });

      const getRule = (id: string) => mergedRulesMap.get(id);
      const isEnabled = (id: string) =>
        mergedRulesMap.get(id)?.enabled === true;

      // 2. 按固定顺序执行子逻辑

      // Step 1: 合并 System 消息到头部
      if (isEnabled("post:merge-system-to-head")) {
        const rule = getRule("post:merge-system-to-head");
        const separator = rule?.separator || DEFAULT_SEPARATOR;
        context.messages = handleMergeSystemToHead(context.messages, separator);
      }

      // Step 2: 合并连续相同角色
      if (isEnabled("post:merge-consecutive-roles")) {
        const rule = getRule("post:merge-consecutive-roles");
        const separator = rule?.separator || DEFAULT_SEPARATOR;
        context.messages = handleMergeConsecutiveRoles(
          context.messages,
          separator
        );
      }

      // Step 3: 转换 System 为 User
      if (isEnabled("post:convert-system-to-user")) {
        context.messages = handleConvertSystemToUser(context.messages);
      }

      // Step 4: 确保角色交替
      if (isEnabled("post:ensure-alternating-roles")) {
        const rule = getRule("post:ensure-alternating-roles");
        const userPlaceholder =
          rule?.userPlaceholder || DEFAULT_USER_PLACEHOLDER;
        const assistantPlaceholder =
          rule?.assistantPlaceholder || DEFAULT_ASSISTANT_PLACEHOLDER;
        context.messages = handleEnsureAlternatingRoles(
          context.messages,
          userPlaceholder,
          assistantPlaceholder
        );
      }

      if (isPreview && context.agentConfig.modelId) {
        const { totalTokens: outputTokens, totalChars: outputChars } =
          await calculateTotals(context.messages, context.agentConfig.modelId);
        const tokenDelta = outputTokens - inputTokens;
        const charDelta = outputChars - inputChars;

        context.sharedData.set("postProcessingTokenDelta", tokenDelta);
        context.sharedData.set("postProcessingCharDelta", charDelta);

        logger.debug("计算后处理差异", {
          inputTokens,
          outputTokens,
          tokenDelta,
          inputChars,
          outputChars,
          charDelta,
        });
      }

      logger.debug("消息格式化完成", { messageCount: context.messages.length });
    },
  };

  return {
    DEFAULT_SEPARATOR,
    DEFAULT_USER_PLACEHOLDER,
    DEFAULT_ASSISTANT_PLACEHOLDER,
    handleMergeSystemToHead,
    handleMergeConsecutiveRoles,
    handleEnsureAlternatingRoles,
    handleConvertSystemToUser,
    AvailableFormatters,
    messageFormatter,
  };
}
