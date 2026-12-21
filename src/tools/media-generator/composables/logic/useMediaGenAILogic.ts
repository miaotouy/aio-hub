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

import { getMessageText } from "../../../../shared/chat/content";
import { ref } from "vue";
import { limitOutputTokens } from "@aiohub/llm-core";
import { normalizeTopicNamingConfig } from "../../config";
import type { GenerationSession, MediaGeneratorSettings } from "../../types";
import { createModuleLogger } from "@/utils/logger";
import { useLlmRequest } from "@/composables/useLlmRequest";
import { useLlmProfiles } from "@/composables/useLlmProfiles";
import { useRichTextRendererStore } from "@/tools/rich-text-renderer/stores/store";
import { parseModelCombo } from "@/utils/modelIdUtils";
import { useNodeManager } from "../useNodeManager";
import {
  TOPIC_NAMING_SYSTEM_PROMPT,
  TOPIC_NAMING_TOOL_SYSTEM_PROMPT,
  buildTopicNamingRequestOptions,
  extractTopicTitle,
  getTopicStructuredOutputMode,
  isLikelyResponseFormatError,
  isLikelyTopicToolError,
  sanitizeTopicContextContent,
} from "@/shared/chat/topic-naming-utils";

const logger = createModuleLogger("media-generator/ai-logic");
const unsupportedStructuredOutputModelKeys = new Set<string>();

export function useMediaGenAILogic(options: {
  settings: { value: MediaGeneratorSettings };
  getSession: (id: string) => Promise<GenerationSession | null>;
  updateSessionName: (
    id: string,
    name: string,
    expectedName: string
  ) => Promise<boolean>;
}) {
  const { settings, getSession, updateSessionName } = options;
  const { sendRequest } = useLlmRequest();
  const nodeManager = useNodeManager();

  const isNaming = ref(false);

  const canAutoName = (name: string, userMessageCount: number) => {
    const { enableAutoNaming, topicNaming } = settings.value;
    return (
      enableAutoNaming &&
      name.startsWith("新生成会话") &&
      !!topicNaming.modelCombo &&
      userMessageCount >= (topicNaming.autoTriggerThreshold || 1)
    );
  };

  const nameSession = async (
    sessionId: string,
    currentName: string,
    automatic = false
  ): Promise<boolean> => {
    if (isNaming.value) return false;

    isNaming.value = true;
    try {
      const session = await getSession(sessionId);
      if (!session || session.name !== currentName) return false;

      const activePath = nodeManager.getNodePath(session, session.activeLeafId);
      if (
        automatic &&
        !canAutoName(
          currentName,
          activePath.filter((node) => node.role === "user").length
        )
      ) {
        return false;
      }

      const namingConfig = normalizeTopicNamingConfig(
        settings.value.topicNaming
      );
      if (!namingConfig.modelCombo) {
        logger.warn("未配置话题命名模型，跳过命名");
        return false;
      }

      const [profileId, modelId] = parseModelCombo(namingConfig.modelCombo);

      const {
        getProfileById,
        loadProfiles,
        isLoaded: profilesLoaded,
      } = useLlmProfiles();
      if (!profilesLoaded.value) {
        await loadProfiles();
      }

      const profile = getProfileById(profileId);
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
      const richTextRendererStore = useRichTextRendererStore();
      const thinkTagNames = richTextRendererStore.llmThinkRules
        .map((rule) => rule.tagName)
        .filter(Boolean);

      const context = activePath
        .filter(
          (n) =>
            n.role === "user" ||
            (n.role === "assistant" && n.metadata?.isMediaTask)
        )
        .map((n) => {
          const rawContent =
            n.role === "user"
              ? getMessageText(n)
              : n.metadata?.taskSnapshot?.input?.prompt || getMessageText(n);
          const content = sanitizeTopicContextContent(
            rawContent,
            thinkTagNames
          );
          if (!content) return "";
          return n.role === "user"
            ? `用户输入: ${content}`
            : `生成任务: ${content}`;
        })
        .filter(Boolean)
        .slice(-(namingConfig.contextMessageCount || 5))
        .join("\n\n");

      if (!context) {
        logger.warn("提取上下文为空，跳过命名", { sessionId });
        return false;
      }

      const prompt = namingConfig.prompt.replace("{context}", context);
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

      let newName: string | null = null;
      let structuredOutputUnavailable = false;
      let toolOutputUnavailable = false;

      for (const attempt of attempts) {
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
            disableThinking: namingConfig.disableThinking,
            capabilities: modelCapabilities,
            useStructuredOutput,
            useToolOutput: attempt.useToolOutput,
            structuredOutputMode: useStructuredOutput
              ? structuredOutputMode || undefined
              : undefined,
            isRetry: attempt.isRetry,
          });
          requestOptions.maxTokens = limitOutputTokens(
            requestOptions.maxTokens,
            model?.tokenLimits?.output
          );

          const response = await sendRequest({
            ...requestOptions,
            suppressErrorLog: useStructuredOutput || attempt.useToolOutput,
            messages: [
              {
                role: "system",
                content: attempt.useToolOutput
                  ? TOPIC_NAMING_TOOL_SYSTEM_PROMPT
                  : TOPIC_NAMING_SYSTEM_PROMPT,
              },
              { role: "user", content: prompt },
            ],
            inspectorContext: {
              toolName: "media-generator",
              sessionId,
              purpose: "session-naming",
            },
          });

          newName = extractTopicTitle(response, { thinkTagNames });
          if (newName) break;

          logger.warn("媒体会话命名响应未通过解析，准备尝试兜底策略", {
            sessionId,
            useStructuredOutput,
            useToolOutput: attempt.useToolOutput,
            isRetry: attempt.isRetry,
            hasReasoningContent: !!response.reasoningContent,
            contentLength: response.content.length,
            finishReason: response.finishReason,
          });
        } catch (error) {
          if (attempt.useToolOutput && isLikelyTopicToolError(error)) {
            toolOutputUnavailable = true;
            logger.warn("媒体命名渠道不支持标题工具，降级为正文输出", {
              sessionId,
              error: error instanceof Error ? error.message : String(error),
            });
            continue;
          }

          if (useStructuredOutput && isLikelyResponseFormatError(error)) {
            structuredOutputUnavailable = true;
            unsupportedStructuredOutputModelKeys.add(structuredOutputModelKey);
            logger.warn("媒体命名模型不支持结构化输出，降级为文本解析", {
              sessionId,
              profileId,
              modelId,
              error: error instanceof Error ? error.message : String(error),
            });
            continue;
          }

          throw error;
        }
      }

      if (!newName) {
        logger.warn("AI 命名结果为空或包含脏内容，放弃更新", { sessionId });
        return false;
      }
      if (newName === currentName) return false;

      const saved = await updateSessionName(sessionId, newName, currentName);
      if (saved) logger.info("AI 命名成功", { sessionId, newName });
      return saved;
    } finally {
      isNaming.value = false;
    }
  };

  const generateSessionName = (sessionId: string, currentName: string) =>
    nameSession(sessionId, currentName);

  const scheduleAutoNaming = (
    id: string,
    name: string,
    userMessageCount: number
  ) => {
    if (isNaming.value || !canAutoName(name, userMessageCount)) return;

    setTimeout(() => {
      void nameSession(id, name, true).catch((error) => {
        logger.error("自动命名失败", error, { sessionId: id });
      });
    }, 1500);
  };

  return {
    isNaming,
    generateSessionName,
    scheduleAutoNaming,
  };
}
