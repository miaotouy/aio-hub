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
 * SillyTavern 格式解析器
 *
 * 负责解析 SillyTavern 的角色卡 (Character Card v2/v3) 和场景/提示文件，
 * 并将它们转换为本应用的 Agent 和 ChatMessageNode 格式。
 */

import { convertMacros } from "../../../shared/worldbooks/macros";
import { createModuleLogger } from "@/utils/logger";
import type {
  ChatMessageNode,
  InjectionStrategy,
} from "../../../shared/chat/types/message";
import type { MessageRole } from "../../../shared/chat/types/common";
import type { LlmParameters } from "../../../shared/chat/llm";
import { pick } from "lodash-es";

import {
  createPresetMessage,
  parseCharacterCard as parseCard,
  type SillyTavernCharacterCard,
} from "../../../shared/agents/tavern-card";

const logger = createModuleLogger("llm-chat/sillyTavernParser");

export {
  isCharacterCard,
  type SillyTavernCharacterCard,
  type ParsedCharacterCard,
} from "../../../shared/agents/tavern-card";
export function parseCharacterCard(card: SillyTavernCharacterCard) {
  return parseCard(card, (error) => logger.warn("解析正则脚本失败", { error }));
}
/**
 * SillyTavern 场景/提示文件格式 (通常是 settings.json 或导出的 preset)
 */
export interface SillyTavernPromptFile {
  prompts: SillyTavernPrompt[];
  prompt_order: {
    character_id: number;
    order: {
      identifier: string;
      enabled: boolean;
    }[];
  }[];
  // 其他可能存在的字段
  [key: string]: any;
}

export interface SillyTavernPrompt {
  identifier: string;
  name: string;
  role?: MessageRole;
  content?: string;
  system_prompt?: boolean;
  injection_depth?: number;
  injection_position?: number; // PromptManager: 0 relative, 1 absolute (in-chat)
  injection_order?: number;
  marker?: boolean;
  enabled?: boolean;
  forbid_overrides?: boolean;
}

// ==================== 解析结果类型 ====================

/**
 * 将 SillyTavern 的快捷宏 (如 <char>, <user>) 转换为本系统支持的格式 (如 {{char}}, {{user}})
 */
export { convertMacros } from "../../../shared/worldbooks/macros";

export interface ParsedPromptFile {
  /** 前置消息 (在 chatHistory 之前) */
  systemPrompts: ChatMessageNode[];
  /** 注入消息 (在 chatHistory 之后) */
  injectionPrompts: ChatMessageNode[];
  /** 未在 order 中配置的消息 (可选导入) */
  unorderedPrompts: ChatMessageNode[];
  /** 提取的模型参数 */
  parameters: Partial<LlmParameters>;
}

// ==================== 解析器实现 ====================

/**
 * 解析 SillyTavern 场景/提示文件
 * @param file 场景文件 JSON 对象
 * @param characterId 要使用的角色配置 ID (默认使用第一个)
 * @returns 解析后的预设消息列表
 */
export function parsePromptFile(
  file: SillyTavernPromptFile,
  characterId?: number
): ParsedPromptFile {
  const systemPrompts: ChatMessageNode[] = [];
  const injectionPrompts: ChatMessageNode[] = [];
  const unorderedPrompts: ChatMessageNode[] = [];
  const promptMap = new Map(file.prompts.map((p) => [p.identifier, p]));
  const processedIdentifiers = new Set<string>();

  // 查找指定的 order 配置。
  // 优先使用 characterId 查找，如果找不到或未提供，则默认使用最后一个配置
  // (根据用户反馈，最后一个通常是当前激活的)
  let orderConfig:
    SillyTavernPromptFile["prompt_order"][number]["order"] | undefined;

  if (characterId !== undefined) {
    orderConfig = file.prompt_order?.find(
      (po) => po.character_id === characterId
    )?.order;
  }

  if (!orderConfig && file.prompt_order && file.prompt_order.length > 0) {
    orderConfig = file.prompt_order[file.prompt_order.length - 1].order;
  }

  const emptyResult: ParsedPromptFile = {
    systemPrompts: [],
    injectionPrompts: [],
    unorderedPrompts: [],
    parameters: {},
  };

  if (!orderConfig) {
    logger.warn("场景文件中没有找到有效的 prompt_order 配置");
    return emptyResult;
  }

  // 以 chatHistory 为界，分离 system 和 injection prompts
  const historyIndex = orderConfig.findIndex(
    (item) => item.identifier === "chatHistory"
  );
  const splitIndex = historyIndex === -1 ? orderConfig.length : historyIndex;

  const preHistoryOrder = orderConfig.slice(0, splitIndex);
  const postHistoryOrder = orderConfig.slice(splitIndex + 1);

  // 解析前置消息
  for (const item of preHistoryOrder) {
    processedIdentifiers.add(item.identifier);
    const prompt = promptMap.get(item.identifier);
    if (!prompt || prompt.marker || !prompt.content?.trim()) {
      continue;
    }
    const message = createPresetMessage(
      prompt.role || "system",
      convertMacros(prompt.content),
      prompt.name, // 传入名称
      convertInjectionStrategy(prompt),
      item.enabled
    );
    systemPrompts.push(message);
  }

  // 解析后置消息
  for (const item of postHistoryOrder) {
    processedIdentifiers.add(item.identifier);
    const prompt = promptMap.get(item.identifier);
    if (!prompt || prompt.marker || !prompt.content?.trim()) {
      continue;
    }
    const injectionStrategy = convertInjectionStrategy(prompt);
    const message = createPresetMessage(
      prompt.role || "system",
      convertMacros(prompt.content),
      prompt.name,
      injectionStrategy,
      item.enabled
    );
    injectionPrompts.push(message);
  }

  // 解析未在 order 中配置的消息
  for (const prompt of file.prompts) {
    // 跳过已处理的、marker 类型的、或没有内容的 prompt
    if (
      processedIdentifiers.has(prompt.identifier) ||
      prompt.marker ||
      !prompt.content?.trim()
    ) {
      continue;
    }
    const injectionStrategy = convertInjectionStrategy(prompt);
    const message = createPresetMessage(
      prompt.role || "system",
      convertMacros(prompt.content),
      prompt.name,
      injectionStrategy,
      false // 默认禁用，让用户选择
    );
    unorderedPrompts.push(message);
  }

  // 提取模型参数
  const parameters = pick(file, [
    "temperature",
    "top_p",
    "top_k",
    "top_a",
    "min_p",
    "repetition_penalty",
    "presence_penalty",
    "frequency_penalty",
    "max_tokens",
  ]);

  logger.info("场景文件解析完成", {
    totalPrompts: file.prompts.length,
    systemPrompts: systemPrompts.length,
    injectionPrompts: injectionPrompts.length,
    unorderedPrompts: unorderedPrompts.length,
  });

  return { systemPrompts, injectionPrompts, unorderedPrompts, parameters };
}

/**
 * 判断一个 JSON 对象是否是 SillyTavern 场景/提示文件
 */
export function isPromptFile(obj: any): obj is SillyTavernPromptFile {
  return Array.isArray(obj.prompts) && Array.isArray(obj.prompt_order);
}

// ==================== 内部辅助函数 ====================

/**
 * 将 ST 的注入配置转换为我们的 InjectionStrategy
 */
function convertInjectionStrategy(
  prompt: SillyTavernPrompt
): InjectionStrategy | undefined {
  // PromptManager relative prompts follow prompt_order, even when stale depth
  // settings remain on the object. Absolute prompts use its default depth 4.
  if (prompt.injection_position === 1) {
    return {
      type: "depth",
      depth: prompt.injection_depth ?? 4,
      order: prompt.injection_order ?? 100,
    };
  }
  if (
    prompt.injection_position !== undefined &&
    prompt.injection_position !== 0
  ) {
    logger.warn("预设包含未知的 PromptManager 注入位置，已按列表顺序导入", {
      identifier: prompt.identifier,
      position: prompt.injection_position,
    });
  }
  return undefined;
}
