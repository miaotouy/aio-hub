// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { getMessageText } from "../../../shared/chat/content";
import type {
  ChatSessionDetail,
  ChatSessionIndex,
} from "../../../shared/chat/session";
import type { ChatMessageNode } from "../../../shared/chat/types/message";
import type { ChatSettings } from "../../../shared/chat/types/settings";
import type { LlmProfile } from "../../../types/llm-profiles";
import type { LlmRequestOptions, LlmResponse } from "../../../llm-apis/common";
import type { ContextLogger } from "../../../shared/chat/pipeline/ports";
import { awaitWithSignal } from "../../../shared/async/await-with-signal";
import {
  TOPIC_NAMING_SYSTEM_PROMPT,
  TOPIC_NAMING_TOOL_SYSTEM_PROMPT,
  buildTopicNamingRequestOptions,
  countCompletedTopicTurns,
  extractTopicTitle,
  getTopicStructuredOutputMode,
  isLikelyResponseFormatError,
  isLikelyTopicToolError,
  sanitizeTopicContextContent,
} from "../../../shared/chat/topic-naming-utils";

export interface TopicNamingPorts {
  getSettings(): ChatSettings;
  loadSettings(): Promise<void>;
  loadProfiles(): Promise<void>;
  getProfileById(id: string): LlmProfile | undefined;
  getThinkTagNames(): string[];
  getNodePath(session: ChatSessionDetail, leaf: string): ChatMessageNode[];
  sendRequest(
    options: LlmRequestOptions,
    context?: import("../../../shared/runtime/call-logs").CallContext
  ): Promise<LlmResponse>;
  updateSession(
    id: string,
    updates: { name: string },
    indices: Map<string, ChatSessionIndex>,
    details: Map<string, ChatSessionDetail>
  ): void | Promise<void>;
  reportError(error: unknown, sessionId: string): void;
  logger: ContextLogger;
  signal?: AbortSignal;
  generatingSessionIds?: Set<string>;
  unsupportedStructuredOutputModelKeys?: Set<string>;
}
/** Shared title generation through tools, structured output or text. */
export function createTopicNamer(ports: TopicNamingPorts) {
  const { logger, signal } = ports;
  const generatingSessionIds = ports.generatingSessionIds ?? new Set<string>();
  const unsupportedStructuredOutputModelKeys =
    ports.unsupportedStructuredOutputModelKeys ?? new Set<string>();
  /**
   * 检查会话是否正在生成标题
   */
  const isGenerating = (sessionId: string): boolean => {
    return generatingSessionIds.has(sessionId);
  };

  /**
   * 为指定会话生成标题
   * @param session 目标会话 (Detail)
   * @param sessionIndexMap 索引 Map
   * @param sessionDetailMap 详情 Map
   * @param persistSession 持久化回调函数（可选，用于自动保存）
   * @returns 生成的标题，失败时返回 null
   */
  const generateTopicName = async (
    session: ChatSessionDetail,
    sessionIndexMap: Map<string, ChatSessionIndex>,
    sessionDetailMap: Map<string, ChatSessionDetail>,
    persistSession?: (
      index: ChatSessionIndex,
      detail: ChatSessionDetail,
      currentSessionId: string | null
    ) => void | Promise<void>
  ): Promise<string | null> => {
    // 防止重复生成
    if (generatingSessionIds.has(session.id)) {
      logger.warn("会话正在生成标题，跳过重复请求", { sessionId: session.id });
      return null;
    }

    try {
      // 标记开始生成
      generatingSessionIds.add(session.id);

      // 获取设置
      signal?.throwIfAborted();
      await ports.loadSettings();
      signal?.throwIfAborted();
      const settings = ports.getSettings();
      const namingConfig = settings.topicNaming;

      // 确定使用的模型标识符
      const modelIdentifier =
        namingConfig.modelIdentifier || settings.modelPreferences.defaultModel;

      // 检查模型配置
      if (!modelIdentifier) {
        throw new Error("请先在设置中配置话题命名模型或全局默认模型");
      }

      // 解析模型标识符
      const firstColonIndex = modelIdentifier.indexOf(":");
      const profileId = modelIdentifier.substring(0, firstColonIndex);
      const modelId = modelIdentifier.substring(firstColonIndex + 1);

      if (!profileId || !modelId) {
        throw new Error("模型标识符格式错误");
      }

      await ports.loadProfiles();
      signal?.throwIfAborted();
      const profile = ports.getProfileById(profileId);
      const model = profile?.models.find((item) => item.id === modelId);
      const modelCapabilities = model?.capabilities;
      const structuredOutputModelKey = `${profileId}:${modelId}`;
      const structuredOutputMode = getTopicStructuredOutputMode({
        profileType: profile?.type,
        modelId,
        modelProvider: model?.provider,
        capabilities: modelCapabilities,
      });
      const canTryStructuredOutput =
        !!structuredOutputMode &&
        !unsupportedStructuredOutputModelKeys.has(structuredOutputModelKey);
      const canTryToolOutput = modelCapabilities?.toolUse === true;
      const isThinkingModel = !!(
        modelCapabilities?.thinking ||
        (modelCapabilities?.thinkingConfigType &&
          modelCapabilities.thinkingConfigType !== "none")
      );
      const thinkTagNames = ports.getThinkTagNames();

      const activePath = ports.getNodePath(session, session.activeLeafId || "");

      // 过滤消息
      const validMessages = activePath
        .filter(
          (node: ChatMessageNode) =>
            node.role !== "system" && node.isEnabled !== false
        )
        .filter(
          (node: ChatMessageNode) =>
            node.role === "user" || node.role === "assistant"
        );

      // 取最新的 N 条消息
      const contextMessages = validMessages.slice(
        -namingConfig.contextMessageCount
      );

      if (contextMessages.length === 0) {
        logger.warn("会话中没有可用的消息", { sessionId: session.id });
        return null;
      }

      // 构建上下文文本
      const contextText = contextMessages
        .map((node: ChatMessageNode) => {
          const role = node.role === "user" ? "用户" : "助手";
          const content = sanitizeTopicContextContent(
            getMessageText(node),
            thinkTagNames
          );
          return content ? `${role}: ${content}` : "";
        })
        .filter(Boolean)
        .join("\n\n");

      if (!contextText) {
        logger.warn("会话消息清洗后没有可用内容", { sessionId: session.id });
        return null;
      }

      // 构建最终的提示词
      const finalPrompt = namingConfig.prompt.includes("{context}")
        ? namingConfig.prompt.split("{context}").join(contextText)
        : `${namingConfig.prompt}\n\n${contextText}`;

      // 支持工具的模型通过专用工具提交标题，兼容路径沿用结构化输出与文本解析。
      const { sendRequest } = ports;
      const attempts: Array<{
        useStructuredOutput: boolean;
        useToolOutput: boolean;
        isRetry: boolean;
      }> = [];
      const attemptedKeys = new Set<string>();
      const addAttempt = (
        useStructuredOutput: boolean,
        isRetry: boolean,
        useToolOutput = false
      ) => {
        const key = `${useToolOutput}:${useStructuredOutput}:${isRetry}`;
        if (attemptedKeys.has(key)) return;
        attemptedKeys.add(key);
        attempts.push({ useStructuredOutput, useToolOutput, isRetry });
      };

      if (canTryToolOutput) {
        addAttempt(false, false, true);
        if (isThinkingModel) addAttempt(false, true, true);
      }
      addAttempt(canTryStructuredOutput, canTryToolOutput && isThinkingModel);
      if (isThinkingModel && !canTryToolOutput) {
        addAttempt(canTryStructuredOutput, true);
      }
      if (canTryStructuredOutput) {
        addAttempt(false, isThinkingModel);
      }

      let generatedTitle: string | null = null;
      let structuredOutputUnavailable = false;
      let toolOutputUnavailable = false;
      let lastRequestError: unknown = null;

      for (const attempt of attempts) {
        signal?.throwIfAborted();
        if (attempt.useToolOutput && toolOutputUnavailable) continue;
        const useStructuredOutput =
          attempt.useStructuredOutput && !structuredOutputUnavailable;

        try {
          const requestOptions = buildTopicNamingRequestOptions({
            profileId,
            modelId,
            temperature: namingConfig.temperature,
            maxTokens: namingConfig.maxTokens,
            thinkingTokenReserve: namingConfig.thinkingTokenReserve,
            capabilities: modelCapabilities,
            useStructuredOutput,
            useToolOutput: attempt.useToolOutput,
            structuredOutputMode: useStructuredOutput
              ? structuredOutputMode || undefined
              : undefined,
            disableThinking: namingConfig.disableThinking,
            isRetry: attempt.isRetry,
          });

          const response = await awaitWithSignal(
            sendRequest(
              {
                ...requestOptions,
                signal,
                suppressErrorLog: useStructuredOutput || attempt.useToolOutput,
                inspectorContext: {
                  toolName: "llm-chat",
                  sessionId: session.id,
                  purpose: "regen-title",
                },
                messages: [
                  {
                    role: "system",
                    content: attempt.useToolOutput
                      ? TOPIC_NAMING_TOOL_SYSTEM_PROMPT
                      : TOPIC_NAMING_SYSTEM_PROMPT,
                  },
                  { role: "user", content: finalPrompt },
                ],
              },
              {
                toolId: "llm-chat",
                sessionId: session.id,
                purpose: "regen-title",
              }
            ),
            signal
          );

          signal?.throwIfAborted();
          generatedTitle = extractTopicTitle(response, { thinkTagNames });
          if (generatedTitle) {
            logger.debug("会话标题解析成功", {
              sessionId: session.id,
              useStructuredOutput,
              useToolOutput: attempt.useToolOutput,
              isRetry: attempt.isRetry,
              hasReasoningContent: !!response.reasoningContent,
              contentLength: response.content.length,
            });
            break;
          }

          logger.warn("话题命名响应未通过解析，准备尝试兜底策略", {
            sessionId: session.id,
            useStructuredOutput,
            useToolOutput: attempt.useToolOutput,
            isRetry: attempt.isRetry,
            hasReasoningContent: !!response.reasoningContent,
            contentLength: response.content.length,
            finishReason: response.finishReason,
          });
        } catch (error) {
          signal?.throwIfAborted();
          lastRequestError = error;

          if (attempt.useToolOutput && isLikelyTopicToolError(error)) {
            toolOutputUnavailable = true;
            logger.warn("命名渠道不支持标题工具，降级为正文输出", {
              sessionId: session.id,
              error: error instanceof Error ? error.message : String(error),
            });
            continue;
          }

          if (useStructuredOutput && isLikelyResponseFormatError(error)) {
            structuredOutputUnavailable = true;
            unsupportedStructuredOutputModelKeys.add(structuredOutputModelKey);
            logger.warn("命名模型不支持结构化输出，降级为文本解析", {
              sessionId: session.id,
              profileId,
              modelId,
              error: error instanceof Error ? error.message : String(error),
            });
            continue;
          }

          throw error;
        }
      }

      if (!generatedTitle) {
        if (lastRequestError) {
          logger.warn("话题命名请求已降级但仍未得到可用标题", {
            sessionId: session.id,
            error:
              lastRequestError instanceof Error
                ? lastRequestError.message
                : String(lastRequestError),
          });
        } else {
          logger.warn("生成标题为空或包含脏内容，放弃更新", {
            sessionId: session.id,
          });
        }
        return null;
      }

      logger.info("会话标题生成成功", {
        sessionId: session.id,
        newName: generatedTitle,
      });

      // 更新会话名称
      signal?.throwIfAborted();
      await ports.updateSession(
        session.id,
        { name: generatedTitle },
        sessionIndexMap,
        sessionDetailMap
      );

      // 如果提供了持久化回调，执行持久化
      if (persistSession) {
        const index = sessionIndexMap.get(session.id);
        if (index) {
          await persistSession(index, session, session.id);
        }
      }

      return generatedTitle;
    } catch (error) {
      if (!signal?.aborted) ports.reportError(error, session.id);
      return null;
    } finally {
      generatingSessionIds.delete(session.id);
    }
  };

  /**
   * 检查会话是否需要自动命名
   */
  const shouldAutoName = (
    session: ChatSessionDetail,
    sessionIndexMap: Map<string, ChatSessionIndex>
  ): boolean => {
    const settings = ports.getSettings();
    const namingConfig = settings.topicNaming;

    if (!namingConfig.enabled) {
      logger.debug("shouldAutoName: 话题命名未启用", {
        enabled: namingConfig.enabled,
      });
      return false;
    }

    const modelIdentifier =
      namingConfig.modelIdentifier || settings.modelPreferences.defaultModel;
    if (!modelIdentifier) {
      logger.warn("shouldAutoName: 无模型标识符", {
        namingModel: namingConfig.modelIdentifier,
        defaultModel: settings.modelPreferences.defaultModel,
      });
      return false;
    }

    const index = sessionIndexMap.get(session.id);
    if (!index || !index.name.startsWith("会话")) {
      logger.debug("shouldAutoName: 会话名称不符合条件", {
        sessionId: session.id,
        hasIndex: !!index,
        name: index?.name,
      });
      return false;
    }

    const activePath = ports.getNodePath(session, session.activeLeafId || "");
    const completedTurnCount = countCompletedTopicTurns(activePath);

    if (completedTurnCount < namingConfig.autoTriggerThreshold) {
      logger.debug("shouldAutoName: 完整对话轮数不足", {
        sessionId: session.id,
        completedTurnCount,
        threshold: namingConfig.autoTriggerThreshold,
        activeLeafId: session.activeLeafId,
        pathLength: activePath.length,
      });
      return false;
    }

    return true;
  };
  return {
    generateTopicName,
    shouldAutoName,
    isGenerating,
  };
}
