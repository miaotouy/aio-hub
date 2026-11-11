// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { merge } from "lodash-es";
import type { EngineContext } from "../types";
import { resolveTranscriptionModelIdentifier } from "../../../shared/transcription/model-binding";

/**
 * 获取任务最终使用的配置（合并覆盖配置）
 */
export function getEffectiveConfig(ctx: EngineContext) {
  const { task, config } = ctx;
  return merge({}, config, task.overrideConfig || {});
}

/**
 * 获取模型配置
 */
export function getModelParams(
  ctx: EngineContext,
  type: "image" | "audio" | "video" | "document"
) {
  const config = getEffectiveConfig(ctx);
  const { task } = ctx;

  // 优先级逻辑：
  // 1. 任务级别的显式覆盖 (task.overrideConfig) -> 这里的 specific 字段 (如 task.overrideConfig.image.modelIdentifier)
  // 2. 任务级别的全局覆盖 (task.overrideConfig.modelIdentifier)
  // 3. 模块全局的分类型配置 (store.config[type].modelIdentifier)
  // 4. 模块全局的默认配置 (store.config.modelIdentifier)

  // 基础值来自全局配置
  let modelIdentifier = resolveTranscriptionModelIdentifier(config, type);
  let prompt = config.customPrompt;
  let temperature = config.temperature;
  let maxTokens = config.maxTokens;
  let enableRepetitionDetection = config.enableRepetitionDetection;
  let enableRefusalDetection = config.enableRefusalDetection;
  let refusalKeywords = config.refusalKeywords;

  // 1. 合并分类型特定配置 (specific)
  // 注意：这里的 config 已经是 store.config 和 task.overrideConfig 合并后的结果
  const specific = config[type];
  if (specific) {
    prompt = specific.customPrompt || prompt;
    temperature = specific.temperature ?? temperature;
    maxTokens = specific.maxTokens ?? maxTokens;
    enableRepetitionDetection =
      specific.enableRepetitionDetection ?? enableRepetitionDetection;
    enableRefusalDetection =
      specific.enableRefusalDetection ?? enableRefusalDetection;
  }

  // 2. 特殊处理：如果 overrideConfig 中显式提供了针对该类型的模型，则它具有最高优先级
  // 这是为了解决 llm-chat 等适配层传入的配置被全局配置覆盖的问题
  const taskSpecific = task.overrideConfig?.[type] as any;
  if (taskSpecific?.modelIdentifier) {
    modelIdentifier = taskSpecific.modelIdentifier;
  }

  // 3. 处理 additionalPrompt 追加逻辑 (集中分发)
  // 优先级: 任务覆盖配置中的 additionalPrompt > 分类型配置中的 additionalPrompt > 全局配置中的 additionalPrompt
  const additionalPrompt =
    task.overrideConfig?.additionalPrompt ||
    specific?.additionalPrompt ||
    config.additionalPrompt;
  if (additionalPrompt) {
    prompt = `${prompt}\n\n${additionalPrompt}`;
  }

  const timeout = config.timeout || 120; // 默认 120s

  return {
    modelIdentifier,
    prompt,
    temperature,
    maxTokens,
    timeout,
    /** 最终生效的复读检测开关 */
    enableRepetitionDetection,
    /** 最终生效的模型拒绝/异常检测开关 */
    enableRefusalDetection,
    /** 模型拒绝检测自定义关键词 */
    refusalKeywords,
  };
}
