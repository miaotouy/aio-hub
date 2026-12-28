// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  UserCircle,
  SlidersHorizontal,
  BookOpen,
  Wrench,
  Variable,
  Settings2,
} from "lucide-vue-next";
import type { Component } from "vue";
import type { LlmParameters } from "@/shared/chat/llm";
import type { AgentEditorSectionId } from "@/presentation/agent-editor";
import {
  modelParameterSearchItems,
  contextParameterSearchItems,
} from "../parameters/parameterEditorConfig";
import type { SettingItem } from "@/types/settings-renderer";

export interface AgentEditItem {
  id: string;
  label: string;
  keywords: string;
  parameterKey?: keyof LlmParameters;
}
export interface AgentEditSection {
  id: AgentEditorSectionId;
  label: string;
  items: AgentEditItem[];
}
export interface AgentEditWorkspace {
  id: string;
  label: string;
  icon: Component;
}
export const agentEditWorkspaces: AgentEditWorkspace[] = [
  { id: "character", label: "角色", icon: UserCircle },
  { id: "model", label: "模型与上下文", icon: SlidersHorizontal },
  { id: "memory", label: "知识与记忆", icon: BookOpen },
  { id: "abilities", label: "能力与执行", icon: Wrench },
  { id: "scene", label: "场景状态", icon: Variable },
  { id: "interaction", label: "交互与呈现", icon: Settings2 },
];
export const agentEditSections: AgentEditSection[] = [
  {
    id: "character.identity",
    label: "身份与档案",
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
      {
        id: "userProfile",
        label: "关联用户档案",
        keywords: "user profile 用户 档案",
      },
    ],
  },
  {
    id: "character.prompts",
    label: "提示词与开场",
    items: [
      {
        id: "presetMessages",
        label: "预设消息",
        keywords: "preset messages 预设消息",
      },
      {
        id: "greetings",
        label: "开局消息",
        keywords: "greetings 开局 开场 greeting",
      },
      {
        id: "displayPresetCount",
        label: "预设显示数量",
        keywords: "preset count 数量",
      },
    ],
  },
  {
    id: "character.assets",
    label: "角色资产",
    items: [
      { id: "assets", label: "资产管理", keywords: "assets 资产 图片 音频" },
      {
        id: "assetLibraries",
        label: "引用其他角色的素材",
        keywords: "授权 分组 素材库 跨角色 短 ID",
      },
    ],
  },
  {
    id: "model.generation",
    label: "模型与生成",
    items: [
      { id: "model", label: "模型", keywords: "model 模型 渠道" },
      ...modelParameterSearchItems,
    ],
  },
  {
    id: "model.context",
    label: "上下文处理",
    items: [...contextParameterSearchItems],
  },
  {
    id: "memory.worldbooks",
    label: "世界书",
    items: [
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
    ],
  },
  {
    id: "memory.knowledge",
    label: "资料访问",
    items: [
      {
        id: "knowledge",
        label: "Knowledge 资料访问权限",
        keywords: "knowledge 知识库 资料 搜索 阅读 研究",
      },
    ],
  },
  {
    id: "memory.recall",
    label: "思绪与记忆",
    items: [
      {
        id: "recall",
        label: "思绪设置",
        keywords: "recall 思绪 召回 记忆 默认注入位置",
      },
      {
        id: "recallDefaultPreset",
        label: "默认召回配置",
        keywords: "recall preset 思绪 召回 预设",
      },
      {
        id: "recallDefaultLimit",
        label: "召回上限",
        keywords: "recall limit 思绪 召回 上限",
      },
      {
        id: "recallDefaultMinScore",
        label: "最低分数阈值",
        keywords: "recall score 思绪 分数 阈值 截断",
      },
      {
        id: "recallMaxChars",
        label: "召回字数上限",
        keywords: "recall char 思绪 字数",
      },
      {
        id: "recallGateScanDepth",
        label: "门控扫描深度",
        keywords: "recall gate 思绪 深度",
      },
      {
        id: "recallEnableCache",
        label: "启用检索缓存",
        keywords: "recall cache 思绪 缓存",
      },
      {
        id: "recallResultTemplate",
        label: "结果模板",
        keywords: "recall template 思绪 模板",
      },
      {
        id: "recallEmptyText",
        label: "空结果提示",
        keywords: "recall empty 思绪 提示",
      },
      {
        id: "recallPreview",
        label: "召回能力预览",
        keywords: "recall preview 召回 预览 能力",
      },
    ],
  },
  {
    id: "abilities.tools",
    label: "工具与方法",
    items: [
      {
        id: "toolCalling",
        label: "AIO 工具调用",
        keywords:
          "tool calling agent 工具 调用 方法 展示方式 覆盖 工具宏 tool_prompt",
      },
    ],
  },
  {
    id: "abilities.delivery",
    label: "投递与编排",
    items: [
      {
        id: "toolDeliveryMode",
        label: "工具投递",
        keywords: "tool delivery format mode VCP 文本 模型原生 按需 常驻",
      },
      {
        id: "execution.semanticSearch",
        label: "合并搜索",
        keywords: "semantic search 网页 资料库 合并搜索",
      },
      {
        id: "execution.nativeOrchestration",
        label: "JS 工具编排",
        keywords:
          "JS编排 JS 编排 JavaScript QuickJS 编排 orchestrate nativeOrchestration",
      },
      {
        id: "delivery.branchHistory",
        label: "当前分支原文回读",
        keywords:
          "branchHistory search_sessions read_session 会话 历史 聊天记录 原文 回读",
      },
      {
        id: "delivery.convertRole",
        label: "角色转换",
        keywords: "VCP 文本 convertToolRoleToUser 工具结果 用户",
      },
    ],
  },
  {
    id: "abilities.execution",
    label: "审批与限制",
    items: [
      {
        id: "execution.mode",
        label: "审批模式",
        keywords:
          "approval mode auto approve 自动批准 全部通过 手动 规则自动 不审批",
      },
      {
        id: "execution.iterations",
        label: "最大迭代",
        keywords: "iterations 迭代 轮次",
      },
      {
        id: "execution.timeout",
        label: "默认超时",
        keywords: "timeout 执行超时 毫秒",
      },
      {
        id: "execution.rate",
        label: "请求最小间隔",
        keywords: "rate 频率限制 限速",
      },
      {
        id: "execution.rateEnabled",
        label: "间隔起算点",
        keywords: "rate 结束时限速 请求开始 流结束",
      },
      {
        id: "decisionArbitration",
        label: "AI 自动审批",
        keywords: "approval 仲裁 审批",
      },
      {
        id: "execution.policy",
        label: "审批策略与阈值",
        keywords: "AI 自动审批策略 JEV 仲裁模式 风险 外部来源",
      },
      {
        id: "execution.playground",
        label: "审批策略试验（JEV）",
        keywords: "playground 试验",
      },
    ],
  },
  {
    id: "abilities.skills",
    label: "技能",
    items: [
      {
        id: "skillAccess",
        label: "技能绑定",
        keywords: "skill 技能 绑定 脚本 技能目录 skill_list",
      },
      {
        id: "skillAccess.read",
        label: "技能读取审批",
        keywords: "skill_get 读取说明 免审批",
      },
      {
        id: "skillAccess.create",
        label: "创建技能",
        keywords: "skill_create 允许创建 共享技能",
      },
      {
        id: "skillAccess.update",
        label: "修改技能",
        keywords: "skill_update 允许修改 共享技能",
      },
    ],
  },
  {
    id: "abilities.delegation",
    label: "子智能体",
    items: [
      {
        id: "subAgent",
        label: "调用其他角色与允许被调用",
        keywords: "sub agent sub-agent 协作 后台调用 子智能体调用",
      },
      {
        id: "subAgent.hidden",
        label: "在主聊天列表隐藏",
        keywords: "onlySubVisible 可见性",
      },
      {
        id: "subAgent.receive",
        label: "接收任务设置",
        keywords: "模型偏好 最大接收深度 调用深度",
      },
    ],
  },
  {
    id: "abilities.perception",
    label: "环境感知",
    items: [
      {
        id: "environmentEnhancement",
        label: "环境增强",
        keywords: "context environment extension 环境 增强 上下文 插件",
      },
    ],
  },
  {
    id: "scene.variables",
    label: "会话变量",
    items: [
      {
        id: "sessionVariables",
        label: "变量定义",
        keywords: "session variable 会话 变量",
      },
    ],
  },
  {
    id: "scene.timeline",
    label: "虚拟时间",
    items: [
      {
        id: "virtualTime",
        label: "虚拟时间线",
        keywords: "virtual time 虚拟时间",
      },
    ],
  },
  {
    id: "interaction.actions",
    label: "输入与操作",
    items: [
      {
        id: "quickActionSetIds",
        label: "快捷操作",
        keywords: "quick action 快捷操作",
      },
      {
        id: "sendButtonCreateBranch",
        label: "分支发送模式",
        keywords: "branch rpg interaction 分支 交互",
      },
    ],
  },
  {
    id: "interaction.rendering",
    label: "回复呈现",
    items: [
      {
        id: "toolDisplay.tool",
        label: "工具调用详情",
        keywords:
          "tool call collapse 工具与记录展示 工具调用折叠 工具调用默认折叠 展开 跟随全局",
      },
      {
        id: "toolDisplay.record",
        label: "独立记录卡片",
        keywords:
          "record writing 工具与记录展示 日记 思绪 书写时展开 折叠 跟随全局",
      },
      {
        id: "toolDisplay.failure",
        label: "失败展示",
        keywords: "failure summary 工具与记录展示 错误 摘要 折叠 展开 跟随全局",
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
    ],
  },
  {
    id: "interaction.appearance",
    label: "聊天外观",
    items: [
      {
        id: "chatAppearance",
        label: "聊天外观",
        keywords: "主题 预设 外观 立绘 背景 图层 CSS 装饰",
      },
    ],
  },
  {
    id: "interaction.visual",
    label: "视觉化输出",
    items: [
      {
        id: "visualGuideline",
        label: "视觉化输出指南",
        keywords: "visual guideline html css js 视觉化 渲染 规范",
      },
    ],
  },
];

/** Renderer fields and search share labels and keywords without loading the section editors. */
export function withAgentSettingMetadata(
  sectionId: AgentEditorSectionId,
  items: (Omit<SettingItem, "label" | "keywords"> &
    Partial<Pick<SettingItem, "label" | "keywords">>)[]
): SettingItem[] {
  const metadata = agentEditSections.find(
    (section) => section.id === sectionId
  )!.items;
  return items.map((item) => {
    const entry = metadata.find((entry) => entry.id === item.id)!;
    return { ...entry, ...item };
  });
}
