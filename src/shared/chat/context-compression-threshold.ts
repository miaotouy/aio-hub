// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ContextCompressionConfig } from "./llm";
import { resolveChatInputBudget } from "./request-budget";

/** UI、常规维护和回合内交接共用的 Token 触发值。 */
export function resolveCompressionTokenThreshold(
  config: ContextCompressionConfig | undefined,
  inputBudget?: number
): number {
  if (config?.tokenThresholdMode === "percentage") {
    const percent = config.tokenThresholdPercent;
    const ratio =
      typeof percent === "number" && Number.isFinite(percent)
        ? Math.min(100, Math.max(1, percent))
        : 80;
    return Math.max(
      1,
      Math.floor((resolveChatInputBudget(undefined, inputBudget) * ratio) / 100)
    );
  }
  return config?.tokenThreshold && config.tokenThreshold > 0
    ? config.tokenThreshold
    : 80000;
}

/** 统计卡和输入区只标记实际启用的 Token 触发线。 */
export function activeCompressionThreshold(
  config: ContextCompressionConfig | undefined,
  inputBudget: number
) {
  if (
    !config?.enabled ||
    config.autoTrigger === false ||
    config.triggerMode === "count"
  )
    return undefined;
  return resolveCompressionTokenThreshold(config, inputBudget);
}
