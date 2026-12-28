// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { action, field, group } from "../../../shared/manual/builders";

const section = (name: string) =>
  `src/tools/agent-manager/components/agent-editor/sections/${name}.vue`;
export const editing = group(
  "editing",
  "打开、搜索与保存",
  "先选定要编辑的智能体，再使用弹窗的左侧菜单、顶部「搜索全部设置」和底部操作栏。",
  [
    action(
      "editing.open",
      "打开智能体编辑器",
      "在「LLM 对话」还可打开右侧「Agent 参数」，点击智能体头像和简介右侧的「编辑智能体」。也可以在左侧「智能体」页签打开目标卡片的三点菜单，选择「编辑」。",
      "进入「编辑智能体」或「创建智能体」弹窗。顶栏和「Agent 参数」打开聊天当前选中的智能体，左侧卡片菜单打开该卡片对应的智能体。",
      {
        sources: [
          "src/tools/agent-manager/AgentManager.vue",
          "src/tools/agent-manager/components/selectors/QuickAgentSwitch.vue",
          "src/tools/llm-chat/components/ChatAreaHeader.vue",
          "src/tools/llm-chat/components/sidebar/ParametersSidebar.vue",
          "src/tools/llm-chat/components/sidebar/AgentsSidebar.vue",
        ],
      }
    ),
    action(
      "editing.navigate",
      "查看编辑器菜单",
      "点击左侧分组展开子页。窄窗口改用顶部两个下拉框选择分组和子页。",
      "在不同子页查看和修改当前智能体，切换页面期间保留草稿。",
      {
        inputs: [
          field("角色", "身份与档案、提示词与开场、角色资产"),
          field("模型与上下文", "模型与生成、上下文处理"),
          field("知识与记忆", "世界书、资料访问、思绪与记忆"),
          field(
            "能力与执行",
            "工具与方法、投递与编排、审批与限制、技能、子智能体、环境感知"
          ),
          field("场景状态", "会话变量、虚拟时间"),
          field("交互与呈现", "输入与操作、回复呈现、视觉化输出"),
        ],
        sources: [
          "src/tools/agent-manager/components/agent-editor/agentEditConfig.ts",
          "src/tools/agent-manager/components/agent-editor/AgentEditor.vue",
        ],
      }
    ),
    action(
      "editing.search",
      "搜索配置项",
      "在顶部「搜索全部设置」输入模型、版本、资产、思考块等关键词，从建议中选择配置项。",
      "切换到对应页面并滚动高亮目标项。",
      { persistence: "只改变编辑器定位。" }
    ),
    action(
      "editing.save",
      "保存智能体",
      "编辑已有智能体时点「关闭」、右上角叉号或按 Esc。新建时点「立即创建」。",
      "关闭或切换角色时保存本次修改和文件待办；保存失败可在原处重试。",
      { condition: "名称非空，已选择渠道与模型，且保存内容未被其他窗口更新。" }
    ),
    action(
      "editing.cancel",
      "取消局部编辑与撤销",
      "编辑消息时点「取消」放弃本次输入。回到角色设置或资产管理可点「撤销」「重做」。",
      "预设消息点保存后成为一步修改。Ctrl+S 将当前内容加入角色草稿，留在消息窗口继续编辑。",
      {
        persistence:
          "撤销历史保留到关闭或切换角色。新建时点「取消」放弃整个新角色。",
      }
    ),
    action(
      "editing.switch",
      "切换编辑的智能体",
      "查看底部左侧「正在编辑」后面的名称。点击它旁边的「切换智能体」按钮，从列表选择目标。",
      "先保存当前智能体，成功后加载目标智能体。校验或保存失败时停留在当前对象。从聊天顶栏或右侧「Agent 参数」进入时，聊天也会切换到所选智能体。",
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
      "选择「角色 → 身份与档案」，填写「ID/名称」「显示名称」「配置版本」「图标」「分类」「标签」「描述」。",
      "设置智能体在大厅和聊天中的基本身份。",
      {
        sources: [section("BasicInfoSection")],
        inputs: [
          field("ID/名称", "必填。用于 {{char}} 等宏的替换。"),
          field("显示名称", "界面优先显示此名称。留空时显示「ID/名称」。"),
          field("配置版本", "识别配置和对比升级版本。"),
          field("图标", "可用 Emoji、预设图标、本地路径引用、上传或粘贴图片。"),
          field("分类", "用于侧栏分组。"),
          field("标签", "用于筛选和搜索。输入后按 Enter 可创建新标签。"),
          field("描述", "填写智能体简介。"),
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
        inputs: [
          field(
            "预设消息",
            "跨智能体复制单条消息时，在原消息卡片上点「复制消息配置」，再到目标智能体选择「粘贴 → 粘贴为新消息」。"
          ),
          field("开局消息"),
          field("预设显示数量", "控制聊天列表顶部显示的预设数量。0 表示隐藏。"),
        ],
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
      "管理图片、音频和分组。在「引用其他角色的素材」按角色名或短 ID 添加来源库，再选择允许读取的分组。预设附件默认固定到原素材，选择「跟随当前角色」后，复制角色会改用副本里的同名素材。",
      {
        kind: "dialog",
        sources: [
          section("AgentAssetsSection"),
          section("AgentAssetLibraries"),
          "src/tools/agent-manager/components/assets/AgentAssetsDialog.vue",
        ],
        persistence:
          "点「文件待办」可撤回添加或恢复移除的文件。关闭资产管理后可继续编辑角色，关闭角色设置、切换角色或确认创建时处理文件。",
      }
    ),
    action(
      "extensions.sub-agent",
      "配置子智能体调用",
      "在「能力与执行 → 子智能体」设置「允许被调用」和「在主聊天列表隐藏」；要启用派发方法，点「调用其他角色」。",
      "展开「接收任务设置」可预配模型偏好和最大接收深度。深度为 1 时只接收主会话直接派发的任务。",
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
      "选择「知识与记忆 → 思绪与记忆」，启用思绪并添加集合，按需选择默认注入位置。",
      "空标签或待选范围的集合暂停召回。轮次间隔默认是 1。静态注入会完整加载范围内的启用条目。",
      {
        sources: [section("RecallSection"), section("RecallBindingItem")],
        inputs: [
          field("激活模式", "切换模式时清空上一种模式的参数。", {
            options: ["总是检索", "标签门控", "轮次常驻", "静态注入"],
          }),
          field("注入范围", "静态注入时选择。", {
            options: ["全部启用条目", "指定条目"],
          }),
          field("默认注入位置", undefined, {
            options: ["对话历史之前", "本轮用户消息之前"],
          }),
        ],
      }
    ),
    action(
      "extensions.environment",
      "配置环境增强",
      "选择「能力与执行 → 环境感知」，刷新目录并选择所需插件。打开「环境增强」后，所选插件可向当前智能体提供上下文。",
      "关闭环境增强时仍可预选插件、调整默认值或停用失效绑定。",
      { sources: [section("EnvironmentSection")] }
    ),
    action(
      "extensions.input",
      "配置快捷操作与分支发送",
      "在「交互与呈现 → 输入与操作」关联快捷操作组，或点击「管理快捷操作」编辑操作组。按需设置「分支发送模式」。",
      "关联的操作组会显示在当前智能体的输入框工具栏。开启分支发送后，点击回复中生成的交互按钮会从该消息创建分支。",
      { sources: [section("InputActionSection")] }
    ),
    action(
      "extensions.output",
      "调整输出与显示",
      "选择「交互与呈现 → 回复呈现」。",
      "在「工具与记录展示」分别设置工具调用详情、独立记录卡片和失败展示。每项都可跟随全局。此页还可调整流式文字特效、媒体音量、文本替换规则、思考块规则和回复样式。",
      {
        sources: [section("OutputDisplaySection")],
        inputs: [
          field("工具调用详情 / 独立记录卡片 / 失败展示"),
          field("流式文字特效 / 媒体音量"),
          field("文本替换规则 / 思考块规则"),
          field("回复样式"),
        ],
      }
    ),
    action(
      "extensions.visual",
      "设置视觉化输出指南",
      "在「交互与呈现 → 视觉化输出」查看默认指南或编辑自定义指南，再在预设提示词中加入 {{visual_guideline}}。",
      "指导智能体在聊天里排版图文、引用图片、提供工作区文件链接和制作交互作品。",
      {
        sources: [
          "src/tools/agent-manager/components/agent-editor/components/VisualGuidelineEditor.vue",
        ],
      }
    ),
  ]
);
