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
 * 核心宏集合
 * 提供基础的值替换宏（如 {{user}}, {{char}} 等）
 */

import type { MacroRegistry } from "../runtime/registry";
import {
  MacroPhase,
  MacroType,
} from "../../../../shared/chat/macros/definitions";
import type { MacroDefinition } from "../../../../shared/chat/macros/definitions";
import {
  DEFAULT_VISUAL_GUIDELINE,
  RENDER_PREVIEW_GUIDE,
} from "../../../../shared/chat/visual-guideline-presets";

/**
 * 注册核心宏
 */
export function registerCoreMacros(
  registry: MacroRegistry,
  canPreview = () => false
): void {
  const coreMacros: MacroDefinition[] = [
    // 用户名称
    {
      name: "user",
      type: MacroType.VALUE,
      phase: MacroPhase.SUBSTITUTE,
      description: "当前用户的名称。可指定缺省称呼，例如 {{user::主人}}",
      example: "{{user}}",
      acceptsArgs: true,
      argsOptional: true,
      argCount: 1,
      priority: 200,
      supported: true,
      contextFree: false,
      execute: (context, args) => context.userName || args?.[0] || "User",
    },

    // 智能体名称
    {
      name: "agent",
      type: MacroType.VALUE,
      phase: MacroPhase.SUBSTITUTE,
      description: "当前智能体的名称",
      example: "{{agent}}",
      acceptsArgs: false,
      priority: 200,
      supported: true,
      contextFree: false,
      execute: (context) => context.charName || "Assistant",
    },

    // 角色名称 (agent宏的酒馆兼容别名)
    {
      name: "char",
      type: MacroType.VALUE,
      phase: MacroPhase.SUBSTITUTE,
      description: "当前角色（智能体）的名称 (同 {{agent}})",
      example: "{{char}}",
      acceptsArgs: false,
      priority: 200,
      supported: true,
      contextFree: false,
      execute: (context) => context.charName || "Assistant",
    },

    // 用户档案
    {
      name: "persona",
      type: MacroType.VALUE,
      phase: MacroPhase.SUBSTITUTE,
      description: "当前用户档案的内容",
      example: "{{persona}}",
      acceptsArgs: false,
      priority: 80,
      supported: true,
      contextFree: false,
      execute: (context) => context.userProfile || "",
    },

    // 角色描述
    {
      name: "description",
      type: MacroType.VALUE,
      phase: MacroPhase.SUBSTITUTE,
      description: "角色的描述信息",
      example: "{{description}}",
      acceptsArgs: false,
      priority: 70,
      supported: true,
      contextFree: false,
      execute: (context) => context.charDescription || "",
    },

    // 角色性格（未实现）
    {
      name: "personality",
      type: MacroType.VALUE,
      phase: MacroPhase.SUBSTITUTE,
      description: "角色的性格特征（尚未实现）",
      example: "{{personality}}",
      acceptsArgs: false,
      priority: 70,
      supported: false,
      contextFree: false,
      execute: (context) => context.charPersonality || "",
    },

    // 场景（未实现）
    {
      name: "scenario",
      type: MacroType.VALUE,
      phase: MacroPhase.SUBSTITUTE,
      description: "当前对话场景（尚未实现）",
      example: "{{scenario}}",
      acceptsArgs: false,
      priority: 60,
      supported: false,
      contextFree: false,
      execute: (context) => context.scenario || "",
    },

    // 对话示例（未实现）
    {
      name: "mesExamples",
      type: MacroType.VALUE,
      phase: MacroPhase.SUBSTITUTE,
      description: "角色的对话示例（尚未实现）",
      example: "{{mesExamples}}",
      acceptsArgs: false,
      priority: 50,
      supported: false,
      contextFree: false,
      execute: (context) => context.mesExamples || "",
    },

    // 最后一条消息
    {
      name: "lastMessage",
      dynamic: true,
      type: MacroType.VALUE,
      phase: MacroPhase.POST_PROCESS,
      description: "会话中的最后一条消息",
      example: "{{lastMessage}}",
      acceptsArgs: false,
      priority: 105,
      supported: true,
      contextFree: false,
      execute: (context) => context.lastMessage || "",
    },

    // 最后一条用户消息
    {
      name: "lastUserMessage",
      dynamic: true,
      type: MacroType.VALUE,
      phase: MacroPhase.POST_PROCESS,
      description: "会话中的最后一条用户消息",
      example: "{{lastUserMessage}}",
      acceptsArgs: false,
      priority: 105,
      supported: true,
      contextFree: false,
      execute: (context) => context.lastUserMessage || "",
    },

    // 最后一条角色消息
    {
      name: "lastCharMessage",
      dynamic: true,
      type: MacroType.VALUE,
      phase: MacroPhase.POST_PROCESS,
      description: "会话中的最后一条角色消息",
      example: "{{lastCharMessage}}",
      acceptsArgs: false,
      priority: 105,
      supported: true,
      contextFree: false,
      execute: (context) => context.lastCharMessage || "",
    },

    // 当前输入
    {
      name: "input",
      dynamic: true,
      type: MacroType.VALUE,
      phase: MacroPhase.POST_PROCESS,
      description: "当前输入内容（或选中的内容）",
      example: "{{input}}",
      acceptsArgs: false,
      priority: 75,
      supported: true,
      contextFree: false,
      execute: (context) => context.input || "",
    },

    // ==================== LLM 模型元数据宏 ====================

    // 模型 ID
    {
      name: "modelId",
      type: MacroType.VALUE,
      phase: MacroPhase.SUBSTITUTE,
      description: "当前使用的完整模型 ID（例如: openai:gpt-4o）",
      example: "{{modelId}}",
      acceptsArgs: false,
      priority: 150,
      supported: true,
      contextFree: false,
      execute: (context) => context.modelId || context.agent?.modelId || "",
    },

    // 模型名称（显示名称）
    {
      name: "modelName",
      type: MacroType.VALUE,
      phase: MacroPhase.SUBSTITUTE,
      description: "当前使用的模型显示名称（例如: GPT-4o）",
      example: "{{modelName}}",
      acceptsArgs: false,
      priority: 150,
      supported: true,
      contextFree: false,
      execute: (context) => context.modelName || context.modelId || "",
    },

    // 配置文件 ID
    {
      name: "profileId",
      type: MacroType.VALUE,
      phase: MacroPhase.SUBSTITUTE,
      description: "当前使用的 LLM 配置文件 ID",
      example: "{{profileId}}",
      acceptsArgs: false,
      priority: 150,
      supported: true,
      contextFree: false,
      execute: (context) => context.profileId || context.agent?.profileId || "",
    },

    // 配置文件名称
    {
      name: "profileName",
      type: MacroType.VALUE,
      phase: MacroPhase.SUBSTITUTE,
      description: "当前使用的 LLM 配置文件名称（例如: 我的 OpenAI）",
      example: "{{profileName}}",
      acceptsArgs: false,
      priority: 150,
      supported: true,
      contextFree: false,
      execute: (context) => context.profileName || context.profileId || "",
    },

    // 模型提供商类型
    {
      name: "provider",
      type: MacroType.VALUE,
      phase: MacroPhase.SUBSTITUTE,
      description: "当前使用的模型提供商类型（例如: openai）",
      example: "{{provider}}",
      acceptsArgs: false,
      priority: 150,
      supported: true,
      contextFree: false,
      execute: (context) => context.providerType || "",
    },

    // 智能体版本号
    {
      name: "agentVersion",
      type: MacroType.VALUE,
      phase: MacroPhase.SUBSTITUTE,
      description: "当前智能体的版本号（agentVersion 字段）",
      example: "{{agentVersion}}",
      acceptsArgs: false,
      priority: 150,
      supported: true,
      contextFree: false,
      execute: (context) => context.agent?.agentVersion || "",
    },

    // 视觉化输出指南
    {
      name: "visual_guideline",
      type: MacroType.VALUE,
      // 放在预处理阶段，以便展开后的内容中包含的宏（如 {{char}}）能在后续阶段被解析
      phase: MacroPhase.PRE_PROCESS,
      description:
        "AIO Hub 视觉化输出指南（图文排版、文件链接、聊天选项与交互作品）",
      example: "{{visual_guideline}}",
      acceptsArgs: false,
      priority: 10,
      supported: true,
      contextFree: false,
      execute: (context) => {
        // 优先使用 Agent 自定义的指南，否则使用默认值
        const agentGuideline = context.agent?.visualGuideline;
        const guide = agentGuideline || DEFAULT_VISUAL_GUIDELINE;
        return canPreview() ? guide + "\n\n" + RENDER_PREVIEW_GUIDE : guide;
      },
    },
  ];

  registry.registerMany(coreMacros);
}
