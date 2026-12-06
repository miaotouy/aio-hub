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

import { useChatSettings } from "../settings/useChatSettings";
import { useLlmRequest } from "@/composables/useLlmRequest";
import { useRichTextRendererStore } from "@/tools/rich-text-renderer/stores/store";
import { createModuleLogger } from "@/utils/logger";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { customMessage } from "@/utils/customMessage";
import { formatLlmErrorMessage } from "@/llm-apis/error-diagnostics";

const logger = createModuleLogger("useTranslation");
const errorHandler = createModuleErrorHandler("useTranslation");

export function useTranslation() {
  const { settings } = useChatSettings();
  const { sendRequest } = useLlmRequest();
  const richTextRendererStore = useRichTextRendererStore();

  /**
   * 翻译文本
   * @param text 待翻译的文本
   * @param onStream 流式输出回调（可选）
   * @param abortSignal AbortSignal（可选）
   * @returns 翻译后的文本
   */
  const translateText = async (
    text: string,
    onStream?: (chunk: string) => void,
    abortSignal?: AbortSignal,
    targetLang?: string
  ): Promise<string> => {
    const config = settings.value.translation;

    if (!config.enabled) {
      customMessage.warning("翻译功能未启用，请在设置中开启");
      return "";
    }

    // 确定使用的模型：优先使用配置的翻译模型，否则回退到默认模型
    let modelIdentifier = config.modelIdentifier;
    if (!modelIdentifier) {
      // 尝试使用全局默认模型
      const defaultModel = settings.value.modelPreferences.defaultModel;
      if (defaultModel) {
        modelIdentifier = defaultModel;
        logger.info("未配置翻译模型，使用全局默认模型", { modelIdentifier });
      } else {
        customMessage.warning("未配置翻译模型，请在设置中选择");
        return "";
      }
    }

    const firstColonIndex = modelIdentifier.indexOf(":");
    const profileId = modelIdentifier.substring(0, firstColonIndex);
    const modelId = modelIdentifier.substring(firstColonIndex + 1);

    if (!profileId || !modelId) {
      errorHandler.error(
        new Error(`翻译模型配置无效: ${modelIdentifier}`),
        "翻译模型配置无效"
      );
      return "";
    }

    // 构建 Prompt
    let prompt =
      config.prompt ||
      "Please translate the following text to {targetLang}.\n\nImportant: If the text contains any of the following XML-style tag blocks: {thinkTags}, please keep the XML tags themselves unchanged, but translate the text content inside the tags.\n\n{text}";
    // 优先使用传入的目标语言，否则回退到消息默认语言（作为兜底）
    const finalTargetLang = targetLang || config.messageTargetLang || "Chinese";

    // 获取思考块标签列表
    const thinkTags = richTextRendererStore.llmThinkRules
      .map((rule: any) => `<${rule.tagName}>...<${rule.tagName}>`)
      .join(", ");

    // 处理 {thinkTags} 占位符
    if (prompt.includes("{thinkTags}")) {
      prompt = prompt
        .split("{thinkTags}")
        .join(thinkTags || "<think>...</think>");
    }

    // 使用全局替换，支持提示词中多次出现占位符
    prompt = prompt.split("{targetLang}").join(finalTargetLang);
    prompt = prompt.split("{text}").join(text);

    try {
      logger.info("开始翻译任务", {
        profileId,
        modelId,
        textLength: text.length,
        targetLang: finalTargetLang,
      });

      const response = await sendRequest({
        textResult: {
          name: "translation",
          field: "translation",
          description: "按任务要求完成的译文正文，保留原文格式和需要保留的标签",
        },
        profileId,
        modelId,
        messages: [{ role: "user", content: prompt }],
        inspectorContext: {
          toolName: "llm-chat",
          purpose: "translate",
        },
        temperature: config.temperature,
        maxTokens: config.maxTokens,
        stream: !!onStream,
        onStream: onStream,
        signal: abortSignal,
      });

      return response.content;
    } catch (error) {
      if (abortSignal?.aborted) throw error;
      errorHandler.handle(error, {
        userMessage: "翻译失败",
        formatDisplayMessage: () => formatLlmErrorMessage(error),
      });
      throw error;
    }
  };

  return {
    translateText,
  };
}
