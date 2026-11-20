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

import {
  UserCircle,
  Bot,
  Zap,
  Settings2,
  Wrench,
  Variable,
  Sparkles,
  SlidersHorizontal,
  FileStack,
  BookOpen,
} from "lucide-vue-next";
import { KnowledgeBaseIcon, RecallIcon } from "@aiohub/tool-icons";
import type { Component } from "vue";
import type { LlmParameters } from "@/shared/chat/llm";
import {
  modelParameterSearchItems,
  contextParameterSearchItems,
} from "../parameters/parameterEditorConfig";

export interface AgentEditItem {
  id: string;
  label: string;
  keywords: string;
  parameterKey?: keyof LlmParameters;
}

export interface AgentEditTab {
  id: string;
  label: string;
  icon: Component;
  items: AgentEditItem[];
}

export const agentEditTabs: AgentEditTab[] = [
  {
    id: "basic",
    label: "基础设定",
    icon: Bot,
    items: [
      { id: "name", label: "ID/名称", keywords: "name id 名称" },
      {
        id: "displayName",
        label: "显示名称",
        keywords: "display name 显示名称",
      },
      { id: "agentVersion", label: "配置版本", keywords: "version 版本" },
      { id: "icon", label: "图标", keywords: "icon avatar 图标 头像" },
      { id: "category", label: "分类", keywords: "category 分类" },
      { id: "tags", label: "标签", keywords: "tags 标签" },
      { id: "description", label: "描述", keywords: "description 描述" },
    ],
  },
  {
    id: "personality",
    label: "角色设定",
    icon: UserCircle,
    items: [
      {
        id: "userProfile",
        label: "关联用户档案",
        keywords: "user profile 用户 档案",
      },
      {
        id: "quickActionSetIds",
        label: "快捷操作",
        keywords: "quick action 快捷操作",
      },
      { id: "worldbook", label: "关联世界书", keywords: "worldbook 世界书" },
      {
        id: "wbDisableRecursion",
        label: "禁用递归扫描",
        keywords: "worldbook recursion 递归",
      },
      {
        id: "wbScanDepth",
        label: "默认扫描深度",
        keywords: "worldbook depth 深度",
      },
      {
        id: "displayPresetCount",
        label: "显示数量",
        keywords: "preset count 数量",
      },
      {
        id: "presetMessages",
        label: "预设消息",
        keywords: "preset messages 预设消息",
      },
    ],
  },
  {
    id: "model",
    label: "模型参数",
    icon: SlidersHorizontal,
    items: [
      { id: "model", label: "模型", keywords: "model 模型 渠道" },
      ...modelParameterSearchItems,
    ],
  },
  {
    id: "context",
    label: "上下文",
    icon: FileStack,
    items: contextParameterSearchItems,
  },
  {
    id: "capabilities",
    label: "功能扩展",
    icon: Zap,
    items: [
      { id: "assets", label: "资产管理", keywords: "assets 资产 图片 音频" },
      {
        id: "virtualTime",
        label: "虚拟时间线",
        keywords: "virtual time 虚拟时间",
      },
      {
        id: "subAgent",
        label: "子智能体调用",
        keywords: "sub agent sub-agent 协作 后台调用",
      },
    ],
  },
  {
    id: "variables",
    label: "会话变量",
    icon: Variable,
    items: [
      {
        id: "sessionVariables",
        label: "变量定义",
        keywords: "session variable 会话 变量",
      },
    ],
  },
  {
    id: "recall",
    label: "思绪",
    icon: RecallIcon,
    items: [
      {
        id: "recall",
        label: "思绪设置",
        keywords: "recall 思绪 召回 记忆",
      },
    ],
  },
  {
    id: "knowledge",
    label: "知识库",
    icon: KnowledgeBaseIcon,
    items: [
      {
        id: "knowledgeBase",
        label: "Knowledge 资料访问权限",
        keywords: "knowledge access 资料库 权限 搜索 阅读 研究",
      },
    ],
  },
  {
    id: "skills",
    label: "技能",
    icon: BookOpen,
    items: [
      {
        id: "skillAccess",
        label: "技能绑定",
        keywords: "skill 技能 绑定 脚本",
      },
    ],
  },
  {
    id: "tool-calling",
    label: "工具调用",
    icon: Wrench,
    items: [
      {
        id: "toolCalling",
        label: "工具调用 (Agent)",
        keywords: "tool calling agent 工具 调用",
      },
    ],
  },
  {
    id: "environment-enhancement",
    label: "环境增强",
    icon: Sparkles,
    items: [
      {
        id: "environmentEnhancement",
        label: "环境增强 (Context)",
        keywords: "context environment extension 环境 增强 上下文 插件",
      },
    ],
  },
  {
    id: "output",
    label: "输出与显示",
    icon: Settings2,
    items: [
      {
        id: "sendButtonCreateBranch",
        label: "分支发送模式",
        keywords: "branch rpg interaction 分支 交互",
      },
      {
        id: "defaultToolCallCollapsed",
        label: "工具调用折叠",
        keywords: "tool call collapse 工具调用 折叠",
      },
      {
        id: "streamEffect",
        label: "流式文字特效",
        keywords: "streaming animation particles 流式 动画 粒子 星屑 字幕",
      },
      {
        id: "defaultMediaVolume",
        label: "媒体音量",
        keywords: "volume media audio 音量 媒体 音频",
      },
      {
        id: "regexConfig",
        label: "文本替换规则",
        keywords: "regex replace 文本替换 正则",
      },
      {
        id: "llmThinkRules",
        label: "思考块规则配置",
        keywords: "think rules 思考块 规则",
      },
      {
        id: "richTextStyleOptions",
        label: "回复样式自定义",
        keywords: "style markdown css 样式 渲染",
      },
      {
        id: "visualGuideline",
        label: "视觉化输出指南",
        keywords: "visual guideline html css js 视觉化 渲染 规范",
      },
    ],
  },
];
