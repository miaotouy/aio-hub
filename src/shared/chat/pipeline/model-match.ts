// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { getPureModelId } from "../../../utils/modelIdUtils";
import type { ContextLogger } from "../../../tools/llm-chat/core/pipeline/ports";

/**
 * 模型匹配上下文
 */
export interface ModelMatchContext {
  /** 当前模型 ID（可能包含 profile 前缀） */
  modelId?: string;
  /** 模型显示名称 */
  modelName?: string;
  /** 渠道名称 */
  profileName?: string;
}

/**
 * 消息的 modelMatch 配置
 */
export interface ModelMatchConfig {
  enabled: boolean;
  mode?: "any" | "all";
  exclude?: boolean;
  patterns: string[];
  profilePatterns?: string[];
  matchProfileName?: boolean;
}

export function createModelMatchResolver({
  logger,
}: {
  logger: ContextLogger;
}) {
  /**
   * 判断消息的 modelMatch 规则是否匹配当前模型/渠道
   *
   * @returns true 表示消息应该生效（显示/注入），false 表示不应生效
   */
  function isModelMatchSatisfied(
    modelMatch: ModelMatchConfig,
    context: ModelMatchContext
  ): boolean {
    const {
      patterns = [],
      profilePatterns = [],
      mode = "any",
      exclude = false,
      matchProfileName = false,
    } = modelMatch;

    // 1. 检查模型是否匹配
    const modelIsMatched =
      patterns.length === 0 ||
      patterns.some((pattern) => {
        try {
          const regex = new RegExp(pattern, "i");
          // 匹配模型显示名称
          if (context.modelName && regex.test(context.modelName)) return true;
          // 匹配模型 ID
          const modelIdPart = context.modelId
            ? getPureModelId(context.modelId)
            : undefined;
          if (modelIdPart && regex.test(modelIdPart)) return true;
          // 匹配模型 ID 的最后一段
          if (modelIdPart) {
            const slashIndex = modelIdPart.lastIndexOf("/");
            if (slashIndex !== -1) {
              const pureModelNamePart = modelIdPart.substring(slashIndex + 1);
              if (pureModelNamePart && regex.test(pureModelNamePart))
                return true;
            }
          }
          return false;
        } catch (e) {
          logger.warn(`模型匹配正则表达式无效: ${pattern}`, e);
          return false;
        }
      });

    // 2. 检查渠道是否匹配
    const profileIsMatched =
      (profilePatterns.length === 0 && !matchProfileName) ||
      [...profilePatterns, ...(matchProfileName ? patterns : [])].some(
        (pattern) => {
          try {
            const regex = new RegExp(pattern, "i");
            if (context.profileName && regex.test(context.profileName))
              return true;
            return false;
          } catch (e) {
            logger.warn(`渠道匹配正则表达式无效: ${pattern}`, e);
            return false;
          }
        }
      );

    // 3. 根据模式组合结果
    const rawMatch =
      mode === "all"
        ? modelIsMatched && profileIsMatched
        : modelIsMatched || profileIsMatched;

    // 排除模式：反转匹配结果
    return exclude ? !rawMatch : rawMatch;
  }
  return isModelMatchSatisfied;
}
