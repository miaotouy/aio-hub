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
 * 宏处理器核心算法
 * 负责创建宏上下文和处理宏的纯函数
 */

import { ContextDependencyError } from "../../../../shared/chat/context-errors";
import type {
  ChatSessionIndex,
  ChatSessionDetail,
} from "../../../../shared/chat/session";
import type { ChatAgent } from "../../../../shared/agents/types";
import type { UserProfile } from "../../../../shared/user-profiles/types";
import {
  createMacroContext,
  extractContextFromSession,
} from "../../../../shared/chat/macros/context";
import type { MacroProcessor } from "./processor";

import type { ContextServicePorts } from "../../../../shared/chat/pipeline/ports";

export interface MacroContextData {
  suppressTools?: "definitions" | "all";
  signal?: AbortSignal;
  index?: ChatSessionIndex;
  detail?: ChatSessionDetail;
  agent?: ChatAgent;
  userProfile?: UserProfile;
  input?: string;
  userName?: string;
  charName?: string;
  timestamp?: number;
  // 模型元数据
  modelId?: string;
  modelName?: string;
  profileId?: string;
  profileName?: string;
  providerType?: string;
}

export function createMacroProcessingFunctions({
  logger,
  errorHandler,
}: ContextServicePorts) {
  /**
   * 构建宏上下文
   * 这是一个纯函数，所有依赖都由外部传入
   */
  const buildMacroContext = (data: MacroContextData) => {
    const userName = data.userName || data.userProfile?.name || "User";
    const charName = data.charName || data.agent?.name || "Assistant";

    const baseContext = createMacroContext({
      userName,
      charName,
      agent: data.agent,
      userProfile: data.userProfile,
      index: data.index,
      detail: data.detail,
      timestamp: data.timestamp,
    });

    if (data.signal) baseContext.signal = data.signal;

    // 填充模型元数据
    if (data.modelId) baseContext.modelId = data.modelId;
    if (data.modelName) baseContext.modelName = data.modelName;
    if (data.profileId) baseContext.profileId = data.profileId;
    if (data.profileName) baseContext.profileName = data.profileName;
    if (data.providerType) baseContext.providerType = data.providerType;

    if (data.index && data.detail) {
      const extractedContext = extractContextFromSession(
        data.index,
        data.detail,
        data.agent,
        data.userProfile
      );
      Object.assign(baseContext, extractedContext);
    }

    baseContext.suppressTools = data.suppressTools;
    if (data.input !== undefined) {
      baseContext.input = data.input;
    }

    return baseContext;
  };

  /**
   * 处理文本中的宏（纯函数版本）
   * @param processor MacroProcessor 的实例
   * @param text 待处理的文本
   * @param context 宏上下文
   * @param options 处理选项
   * @returns 处理后的文本
   */
  const processMacros = async (
    processor: MacroProcessor,
    text: string,
    context: ReturnType<typeof buildMacroContext>,
    options?: {
      valueTransformer?: (value: string) => string;
      silent?: boolean;
      onExecution?: (
        execution: import("./processor").MacroExecution
      ) => void;
    }
  ): Promise<string> => {
    context.signal?.throwIfAborted();
    if (!text.includes("{{")) {
      return text;
    }

    if (!options?.silent) {
      logger.debug("处理宏", {
        hasAgent: !!context.agent,
        hasUserProfile: !!context.userProfile,
        hasSession: !!context.detail,
        hasInput: !!context.input,
        textLength: text.length,
      });
    }

    try {
      const result = await processor.process(text, context, {
        valueTransformer: options?.valueTransformer,
        silent: options?.silent,
        onExecution: options?.onExecution,
      });

      if (result.hasMacros && !options?.silent) {
        logger.debug("宏处理完成", {
          originalLength: text.length,
          processedLength: result.output.length,
          macroCount: result.macroCount,
        });
      }

      return result.output;
    } catch (error) {
      if (
        error instanceof ContextDependencyError ||
        (error instanceof Error && error.name === "AbortError")
      )
        throw error;
      context.signal?.throwIfAborted();
      errorHandler.handle(error as Error, {
        userMessage: "宏处理失败",
        showToUser: false,
        context: { textPreview: text.substring(0, 100) },
      });
      return text;
    }
  };

  /**
   * 批量处理多个文本中的宏（纯函数版本）
   * @param processor MacroProcessor 的实例
   * @param texts 待处理的文本数组
   * @param context 宏上下文
   * @param options 处理选项
   * @returns 处理后的文本数组
   */
  const processMacrosBatch = async (
    processor: MacroProcessor,
    texts: string[],
    context: ReturnType<typeof buildMacroContext>,
    options?: {
      valueTransformer?: (value: string) => string;
      silent?: boolean;
      onExecution?: (
        execution: import("./processor").MacroExecution
      ) => void;
    }
  ): Promise<string[]> => {
    context.signal?.throwIfAborted();
    const hasAnyMacros = texts.some((t) => t.includes("{{"));
    if (!hasAnyMacros) {
      return texts;
    }

    if (!options?.silent) {
      logger.debug("批量处理宏", {
        textCount: texts.length,
      });
    }

    try {
      const result = await processor.processBatch(texts, context, {
        valueTransformer: options?.valueTransformer,
      });

      if (!options?.silent) {
        logger.debug("批量宏处理完成", {
          totalCount: texts.length,
          processedCount: result.processedCount,
          skippedCount: result.skippedCount,
          totalMacroCount: result.totalMacroCount,
        });
      }

      return result.outputs;
    } catch (error) {
      if (
        error instanceof ContextDependencyError ||
        (error instanceof Error && error.name === "AbortError")
      )
        throw error;
      context.signal?.throwIfAborted();
      errorHandler.handle(error as Error, {
        userMessage: "批量宏处理失败",
        showToUser: false,
        context: { textCount: texts.length },
      });
      return texts;
    }
  };
  return { buildMacroContext, processMacros, processMacrosBatch };
}
