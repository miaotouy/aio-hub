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

import { textMessageParts } from "../chat/content";
import { PRESET_SOURCE_ANCHORS } from "../chat/anchors";
import { convertMacros } from "../worldbooks/macros";
import type { ChatAgent, GreetingMessage } from "./types";
import type { ChatMessageNode, InjectionStrategy } from "../chat/types/message";
import type { MessageRole } from "../chat/types/common";
import type { ChatRegexConfig } from "../chat/chat-regex";
import {
  convertSillyTavernArrayToPreset,
  type SillyTavernRegexScript,
} from "./tavern-regex";
import type { STWorldbook } from "../worldbook/types";
/**
 * SillyTavern 角色卡 v2/v3 格式
 * 参考: https://github.com/malfoyslastname/character-card-spec-v2
 */
export interface SillyTavernCharacterCard {
  // v2 顶层字段
  name: string;
  description: string;
  first_mes: string;
  mes_example?: string;
  scenario?: string;
  personality?: string;
  tags?: string[];
  avatar?: string;
  creatorcomment?: string; // v2 creator notes
  regex_scripts?: SillyTavernRegexScript[]; // v2 regex scripts
  character_book?: STWorldbook; // Embedded character book
  // v3 spec 标识
  spec?: "chara_card_v2" | "chara_card_v3";
  spec_version?: string;
  // v3 data 对象 (包含所有核心数据)
  data?: {
    name: string;
    description: string;
    first_mes: string;
    mes_example?: string;
    scenario?: string;
    personality?: string;
    system_prompt?: string;
    post_history_instructions?: string;
    creator_notes?: string; // v3 creator notes
    tags?: string[];
    creator?: string;
    character_version?: string;
    alternate_greetings?: string[];
    character_book?: STWorldbook; // Embedded character book in v3 data
    extensions?: {
      talkativeness?: string;
      fav?: boolean;
      world?: string;
      depth_prompt?: {
        prompt: string;
        depth: number;
        role: MessageRole;
      };
      regex_scripts?: SillyTavernRegexScript[];
    };
    regex_scripts?: SillyTavernRegexScript[]; // v3 regex scripts
  };
}
/**
 * 标准化后的角色卡数据，用于统一处理 v2 和 v3 格式
 */
interface NormalizedCardData {
  name: string;
  description: string;
  first_mes: string;
  mes_example?: string;
  scenario?: string;
  personality?: string;
  system_prompt?: string;
  post_history_instructions?: string;
  creator_notes?: string;
  alternate_greetings?: string[];
  tags?: string[];
  extensions?: NonNullable<SillyTavernCharacterCard["data"]>["extensions"];
  regex_scripts?: SillyTavernRegexScript[];
}

export interface ParsedCharacterCard {
  agent: Partial<ChatAgent>;
  presetMessages: ChatMessageNode[];
  greetings: GreetingMessage[];
}

/**
 * 解析 SillyTavern 角色卡
 * @param card 角色卡 JSON 对象
 * @returns 解析后的 Agent 部分数据和预设消息
 */
export function parseCharacterCard(
  card: SillyTavernCharacterCard,
  onRegexError?: (error: unknown) => void
): ParsedCharacterCard {
  // 标准化数据，统一处理 v2 和 v3
  const data: NormalizedCardData = card.data
    ? { ...card, ...card.data }
    : { ...card, creator_notes: card.creatorcomment };

  const presetMessages: ChatMessageNode[] = [];
  const greetings: GreetingMessage[] = [];

  // 1. System Prompt (v3)
  if (data.system_prompt) {
    presetMessages.push(
      createPresetMessage(
        "system",
        convertMacros(data.system_prompt),
        "System Prompt"
      )
    );
  }

  // 2. Description
  if (data.description) {
    presetMessages.push({
      ...createPresetMessage(
        "system",
        `[角色描述]\n${convertMacros(data.description)}`,
        "Description"
      ),
      type: PRESET_SOURCE_ANCHORS.CHARACTER_DESCRIPTION,
    });
  }

  // 3. Personality
  if (data.personality) {
    presetMessages.push(
      createPresetMessage(
        "system",
        `[角色性格]\n${convertMacros(data.personality)}`,
        "Personality"
      )
    );
  }

  // 4. Scenario
  if (data.scenario) {
    presetMessages.push(
      createPresetMessage(
        "system",
        `[场景设定]\n${convertMacros(data.scenario)}`,
        "Scenario"
      )
    );
  }

  // 5. Example Messages
  if (data.mes_example) {
    presetMessages.push(
      createPresetMessage(
        "system",
        `[对话示例]\n${convertMacros(data.mes_example)}`,
        "Example Messages"
      )
    );
  }

  // 6. Post History Instructions (v3) - 通常作为深度注入
  if (data.post_history_instructions) {
    presetMessages.push(
      createPresetMessage(
        "system",
        convertMacros(data.post_history_instructions),
        "Post History Instructions",
        {
          depth: 0, // 紧跟最新消息
          order: 100,
        }
      )
    );
  }

  // 7. Depth Prompt (v3 extension) - 深度注入
  const depthPrompt = data.extensions?.depth_prompt;
  if (depthPrompt && depthPrompt.prompt) {
    presetMessages.push(
      createPresetMessage(
        depthPrompt.role || "system",
        convertMacros(depthPrompt.prompt),
        "Depth Prompt",
        {
          depth: depthPrompt.depth ?? 4,
          order: 100,
        }
      )
    );
  }

  // 8. First Message & Alternate Greetings (开场白)
  const rawGreetings = [
    data.first_mes,
    ...(data.alternate_greetings || []),
  ].filter((g) => typeof g === "string" && g.trim());

  if (rawGreetings.length > 0) {
    rawGreetings.forEach((greeting, index) => {
      greetings.push({
        id: `greeting-${Date.now()}-${index}-${Math.random().toString(36).substring(2, 8)}`,
        role: "assistant",
        content: convertMacros(greeting),
        name: index === 0 ? "First Message" : `Alternate Greeting ${index}`,
      });
    });
  }

  // 9. Regex Scripts
  let regexConfig: ChatRegexConfig | undefined;
  // 兼容性处理：regex_scripts 可能直接位于 data 下，也可能位于 extensions 下
  const rawRegexScripts = data.regex_scripts || data.extensions?.regex_scripts;

  if (
    rawRegexScripts &&
    Array.isArray(rawRegexScripts) &&
    rawRegexScripts.length > 0
  ) {
    try {
      // 将所有脚本合并为一个以角色名命名的预设
      const presetName = `${data.name} - 导入正则`;
      const preset = convertSillyTavernArrayToPreset(
        rawRegexScripts,
        presetName
      );
      regexConfig = { presets: [preset] };
    } catch (e) {
      onRegexError?.(e);
    }
  }

  const agent: Partial<ChatAgent> = {
    name: data.name,
    description: data.creator_notes, // 使用 creator_notes 作为 agent 的描述
    icon: card.avatar, // 直接从原始 card 中获取，因为 data 中没有 avatar
    tags: data.tags,
    greetings,
    displayPresetCount: 0,
    regexConfig: regexConfig, // 赋值正则配置
  };

  return { agent, presetMessages, greetings };
}
/**
 * 判断一个 JSON 对象是否是 SillyTavern 角色卡
 */
export function isCharacterCard(obj: any): obj is SillyTavernCharacterCard {
  // v3 检测
  if (obj.spec === "chara_card_v3" || obj.spec === "chara_card_v2") {
    return true;
  }
  // v2 检测 (通过必要字段判断)
  if (obj.name && obj.description && obj.first_mes !== undefined) {
    return true;
  }
  return false;
}

/**
 * 创建预设消息节点
 */
export function createPresetMessage(
  role: MessageRole,
  content: string,
  name?: string,
  injectionStrategy?: InjectionStrategy,
  isEnabled: boolean = true
): ChatMessageNode {
  const metadata = name ? { stPromptName: name } : undefined;
  return {
    id: `preset-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
    parentId: null,
    childrenIds: [],
    content: textMessageParts(content),
    name,
    role,
    status: "complete",
    type: "message",
    isEnabled,
    timestamp: new Date().toISOString(),
    injectionStrategy,
    metadata,
  };
}
