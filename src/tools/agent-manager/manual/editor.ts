// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { action, field, group } from "../../../shared/manual/builders";

const section = (name: string) =>
  `src/tools/agent-manager/components/agent-editor/sections/${name}.vue`;
export const editing = group(
  "editing",
  "保存、定位与切换",
  "使用两级导航、顶部搜索框与底部操作栏。",
  [
    action(
      "editing.search",
      "搜索配置项",
      "输入模型、版本、资产、思考块等关键词，从建议中选中配置项。",
      "切换到对应页面并滚动高亮目标项。",
      { persistence: "只改变编辑器定位。" }
    ),
    action(
      "editing.save",
      "保存智能体",
      "点击底部保存按钮。",
      "校验并保存当前智能体，成功后关闭编辑器；失败时保留草稿。",
      { condition: "名称非空，已选择渠道与模型，且保存内容未被其他窗口更新。" }
    ),
    action(
      "editing.cancel",
      "取消编辑",
      "点击底部「取消」。",
      "关闭编辑器，当前未保存的编辑草稿随之结束。",
      { persistence: "已完成的独立资产或共享数据操作按各自保存规则保留。" }
    ),
    action(
      "editing.switch",
      "切换编辑的智能体",
      "点击底部「切换智能体」按钮，从列表选择目标。",
      "先保存当前智能体，成功后加载目标智能体；校验或保存失败时停留在当前对象。",
      { condition: "编辑已有智能体。" }
    ),
    action(
      "editing.reload",
      "处理其他窗口更新",
      "出现保存内容变化提示后保留需合并的内容，再点击「重新加载」。",
      "加载最新保存内容，替换当前编辑草稿。",
      {
        condition: "当前智能体被其他窗口更新或删除。",
        confirmation: "在提示中选择「重新加载」，或选择「保留草稿」。",
        persistence: "重新加载替换本地草稿；重新编辑并保存完成合并。",
      }
    ),
  ],
  {
    sources: [
      "src/tools/agent-manager/components/agent-editor/AgentEditor.vue",
      "src/tools/agent-manager/components/management/EditAgentDialog.vue",
    ],
  }
);

export const identity = group(
  "identity",
  "基础与角色设定",
  "在编辑器左侧选择「角色 → 身份与档案」或「角色 → 提示词与开场」。",
  [
    action(
      "identity.basic",
      "填写名称与分类",
      "选择「角色 → 身份与档案」，填写名称、显示名称、配置版本、头像、分类、标签与描述。",
      "设置智能体在大厅和聊天中的基本身份。",
      {
        sources: [section("BasicInfoSection")],
        inputs: [
          field("ID/名称", "必填。"),
          field("显示名称"),
          field("配置版本"),
          field("图标 / 头像"),
          field("分类 / 标签 / 描述"),
        ],
      }
    ),
    action(
      "identity.profile",
      "关联用户档案",
      "选择「角色 → 身份与档案」关联用户档案；快捷操作在「交互与呈现 → 输入与操作」中设置。",
      "设置该智能体使用的用户身份资料。",
      {
        sources: [section("UserProfileSection"), section("InputActionSection")],
      }
    ),
    action(
      "identity.worldbooks",
      "关联世界书",
      "在「知识与记忆 → 世界书」选择关联世界书，调整递归扫描与默认扫描深度。",
      "把共享世界书绑定到此智能体。",
      {
        sources: [section("WorldbookSection")],
        inputs: [
          field("关联世界书"),
          field("禁用递归扫描"),
          field("默认扫描深度"),
        ],
      }
    ),
    action(
      "identity.presets",
      "编辑预设消息",
      "在「角色 → 提示词与开场」的「预设消息」页新增或编辑预设，设置顺序、分组及组成内容。点击标题下的「开局消息」可编辑开场白。",
      "组织角色提示、预设消息与宏的位置；技能目录用 {{skill_list}}，知识目录用 {{knowledge_list}}。",
      {
        sources: [
          section("PromptSection"),
          "src/tools/agent-manager/components/assets/AgentPresetEditor.vue",
          "src/tools/agent-manager/components/editors/PresetCompositionEditor.vue",
        ],
        inputs: [field("预设消息"), field("预设显示数量")],
      }
    ),
  ],
  { sources: [section("PromptSection")] }
);

export const model = group(
  "model",
  "模型与上下文",
  "在编辑器左侧选择「模型与上下文 → 模型与生成」或「模型与上下文 → 上下文处理」。",
  [
    action(
      "model.select",
      "选择模型",
      "在「模型与上下文 → 模型与生成」的模型选择器选择渠道与模型。",
      "设置智能体显式使用的模型。",
      {
        inputs: [field("模型", "先在「渠道与模型」配置并启用所需渠道和模型。")],
        condition: "存在可用的聊天模型。",
      }
    ),
    action(
      "model.parameters",
      "调整模型参数",
      "在「模型与上下文 → 模型与生成」展开基础参数、高级参数、特殊功能或自定义参数。",
      "调整请求参数，具体显示项随模型能力和提供商变化。",
      {
        inputs: [
          field("基础 / 高级参数", "按当前模型支持情况设置。"),
          field("Gemini 安全设置", "适用模型显示。"),
          field("自定义参数", "按服务商接口要求填写。"),
        ],
        sources: [
          "src/tools/agent-manager/components/parameters/ModelParametersEditor.vue",
        ],
      }
    ),
    action(
      "model.context",
      "设置上下文管理与压缩",
      "选择「模型与上下文 → 上下文处理」，展开上下文管理、上下文压缩、后处理、缓存优化或图片压缩。",
      "设置消息上下文、压缩触发及处理方式。",
      {
        sources: [
          "src/tools/agent-manager/components/parameters/ModelParametersEditor.vue",
          "src/tools/agent-manager/components/parameters/ContextCompressionConfigPanel.vue",
        ],
      }
    ),
  ],
  { sources: [section("ModelConfigSection")] }
);

export const extensions = group(
  "extensions",
  "功能、变量与输出",
  "使用编辑器左侧对应配置页。",
  [
    action(
      "extensions.assets",
      "管理私有资产",
      "在「角色 → 角色资产」点击资产管理入口。",
      "打开当前智能体的资产工作区，管理图片、音频、分组、预设与开局内容。",
      {
        kind: "dialog",
        condition: "先保存智能体，创建模式下尚未开放资产管理弹窗。",
        sources: [
          section("AgentAssetsSection"),
          "src/tools/agent-manager/components/assets/AgentAssetsDialog.vue",
        ],
        persistence: "资产工作区按各自操作保存；返回后继续保存智能体配置。",
      }
    ),
    action(
      "extensions.sub-agent",
      "配置子智能体调用",
      "在「能力与执行 → 子智能体」设置调用配置。",
      "控制允许被调用、模型偏好、最大派发深度和仅子智能体可见。",
      { sources: [section("SubAgentSection")] }
    ),
    action(
      "extensions.time",
      "设置虚拟时间线",
      "在「场景状态 → 虚拟时间」开启虚拟时间，设置虚拟基准点、现实基准点和流速。",
      "按时间基准及倍率计算智能体的虚拟时间。",
      { sources: [section("VirtualTimeSection")] }
    ),
    action(
      "extensions.variables",
      "定义会话变量",
      "选择「场景状态 → 会话变量」，编辑变量定义。",
      "设置会话变量的结构与初始值。",
      {
        sources: [
          section("SessionVariableSection"),
          section("VariableTreeEditor"),
        ],
      }
    ),
    action(
      "extensions.recall",
      "绑定思绪",
      "选择「知识与记忆 → 思绪与记忆」，启用后添加集合与绑定，按需设置保底注入和注入位置。",
      "配置记忆召回与注入方式。",
      {
        sources: [section("RecallSection")],
        inputs: [
          field("保底注入"),
          field("注入位置", undefined, {
            options: ["上下文最前方", "最后用户消息之前"],
          }),
        ],
      }
    ),
    action(
      "extensions.environment",
      "配置环境增强",
      "选择「能力与执行 → 环境感知」，打开总开关，刷新目录，启用所需插件并配置对应项目。",
      "控制插件向当前智能体提供的上下文；暂时不可用的绑定可停用。",
      { sources: [section("EnvironmentSection")] }
    ),
    action(
      "extensions.output",
      "调整输出与显示",
      "选择「交互与呈现」下的「输入与操作」「回复呈现」或「视觉化输出」。",
      "调整分支发送模式、工具调用折叠、流式文字特效、媒体音量、文本替换规则、思考块规则、回复样式与视觉化输出指南。",
      {
        sources: [
          section("InputActionSection"),
          section("OutputDisplaySection"),
          "src/tools/agent-manager/components/agent-editor/components/VisualGuidelineEditor.vue",
        ],
        inputs: [
          field("分支发送模式 / 工具调用折叠"),
          field("流式文字特效 / 媒体音量"),
          field("文本替换规则 / 思考块规则"),
          field("回复样式 / 视觉化输出指南"),
        ],
      }
    ),
  ]
);
