// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { action, group } from "../../../shared/manual/builders";
import type { ManualWorkflow } from "../../../shared/manual/types";

const components = "src/tools/llm-chat/components";
const settings = `${components}/settings`;

export const chatSettings = group(
  "chat-settings",
  "全局聊天设置",
  "点击对话顶栏的「聊天设置」，用侧栏分页或标题栏的「搜索设置项」定位选项。窗口很窄时，点击标题栏左侧的分页按钮。",
  [
    action(
      "settings.save",
      "自动保存、重新加载与恢复默认",
      "修改设置后查看弹窗底部的保存状态。保存失败可点「重试保存」。",
      "「重新加载」读回已保存配置并替换当前编辑。「恢复默认」重置整份聊天设置。上下文管道等独立管理的内容使用各自面板的操作。",
      { confirmation: "重新加载和恢复默认都需要确认。" }
    ),
    action(
      "settings.default-model",
      "设置全局默认聊天模型",
      "在「模型与请求 → 默认模型」选择渠道和模型。",
      "作为新建智能体或会话的兜底模型，由当前智能体绑定及本次临时选模进一步决定实际请求。"
    ),
    action(
      "settings.general",
      "通用的附件与搜索行为",
      "在「附件发送」调整长图切分和占位文本，在「会话管理」调整会话搜索最大结果。",
      "控制长图发出前的切分、仅发送附件时请求中补充的文本，以及跨会话搜索最多显示多少条结果。"
    ),
    action(
      "settings.requests",
      "请求超时、重试与生成中自动保存",
      "进入「请求设置」，调整「请求超时」「最大重试次数」和「生成中自动保存」。需要时调整重试方式、状态码或工具后回复落空的处理。",
      "流式聊天的超时计到收到响应，普通请求按总时长。虚拟渠道仍受自身的尝试和总时长设置限制。最大重试次数为 0 时只提示失败。"
    ),
    action(
      "settings.interface",
      "显示模型选择器与消息信息",
      "在「界面偏好」调整模型选择器和上下文用量。悬停查看输入占用、自动压缩线，以及工具声明和调用回执的用量。关闭「简化上下文用量详情」可进一步查看 VCP 记忆、世界书等分项。消息信息在「消息外观 → 头部与统计」选择。",
      "在顶栏恢复选模入口，或在消息上查看模型、Token、生成耗时和状态。"
    ),
    action(
      "settings.layout",
      "切换卡片、气泡与整轮过程展示",
      "在「消息外观 → 布局模式」选择「卡片」或「气泡」，需要更紧凑时开启「连续紧凑」。",
      "连续回复可共用头像和名称；紧凑模式下还可调整「自动折叠整轮过程」，决定生成结束后是否收起过程。",
      { sources: [`${settings}/MessageLayoutControl.vue`] }
    ),
    action(
      "settings.image-width",
      "调整消息图片宽度",
      "在「消息外观」调整「图片宽度上限（px）」。",
      "未指定宽度的正文图片默认最多显示到 640 px。设为 0 时，图片随消息宽度显示。"
    ),
    action(
      "settings.rendering",
      "调整长回复渲染和代码块展示",
      "在「渲染设置」查找「启用渲染节流」「代码块默认展开」或「自动渲染 HTML」。",
      "控制流式刷新与消息正文的显示方式。排查页面内容缺失时，可查看原始代码块和 HTML 预览相关设置。"
    ),
    action(
      "settings.tool-display",
      "调整工具调用、独立记录卡片和失败展示",
      "在「工具与记录展示」分别选择「工具调用详情」「独立记录卡片」和「失败展示」的展开方式。",
      "独立记录卡片可以跟随工具推荐，也可以设为书写时展开。失败默认显示错误摘要，可改为展开或折叠。想恢复默认行为时，选择对应的跟随选项。"
    ),
    action(
      "settings.message-management",
      "查找消息管理选项",
      "进入「会话管理」查看删除确认相关选项；执行删除时，按具体入口弹出的提示核对范围。",
      "消息删除可能包含后续分支，会话侧栏还分别提供清理空会话和批量删除。"
    ),
    action(
      "settings.shortcuts",
      "切换发送键和树图快捷键",
      "在「快捷键 → 发送消息」选择 Ctrl/Cmd + Enter 或 Enter。树图的撤销、重做、拖拽子树和嫁接子树修饰键也在此修改。",
      "发送键为 Ctrl/Cmd + Enter 时按 Enter 换行；发送键为 Enter 时按 Shift + Enter 换行。"
    ),
    action(
      "settings.topic-naming",
      "自动生成会话标题",
      "在「话题命名」开启「自动生成话题标题」，按需选择「命名模型」和「自动触发阈值」。",
      "当前分支达到设定轮数时生成标题。也可从会话菜单手动「生成标题」。"
    ),
    action(
      "settings.translation",
      "配置翻译助手",
      "在「翻译助手」开启「启用翻译功能」，选择「翻译模型」，在「常用语言列表」加入目标语言，再分别设定「输入目标语言」和「消息目标语言」。",
      "草稿通过输入工具栏「翻译输入」翻译，已有回复通过它的消息操作菜单翻译。翻译模型留空时使用全局默认模型。"
    ),
    action(
      "settings.transcription",
      "配置附件转写",
      "在「附件转写」开启「启用转写功能」，根据文件类型展开图片、音频、视频或文档配置，选对应的模型或识别方式。",
      "设置附件何时保留原媒体输入、何时转换为文本。转写策略、原媒体支持情况与转写结果会影响最终发送的内容。"
    ),
    action(
      "settings.text-processing",
      "配置 HTML 转 Markdown 和全局正则",
      "在「文本处理」查看「HTML 转 MD」「全局文本替换」和「正则规则绑定模式」。",
      "HTML 转换用于较早的历史上下文。正则可按规则配置影响显示或请求；绑定模式决定沿用消息生成时的配置，还是用当前会话的配置。",
      {
        sources: [
          `${settings}/settingsConfig.ts`,
          `${components}/common/ChatRegexEditor.vue`,
        ],
      }
    ),
    action(
      "settings.linked-content",
      "查找思绪、世界书和快捷操作的全局设置",
      "进入「思绪设置」查看当前 Embedding 模型，进入「世界书」管理全局关联与扫描，进入「快捷操作」选择全局关联的操作组。",
      "世界书和快捷操作的全局关联可作用于多个会话。只需要特定智能体使用时，在智能体配置里绑定。"
    ),
    action(
      "settings.styling",
      "调整全局消息样式",
      "在「聊天体验 → 样式设置」点选预览中的标题、引用或正文并调整属性。只想改一套预设时，到「聊天外观 → 管理预设与壁纸 → 正文排版」编辑。",
      "全局设置跨预设保留。智能体可以单独调整自己的回复。"
    ),
    action(
      "settings.pipeline",
      "调整上下文管道处理器",
      "在「上下文管道」展开「上下文管道配置」，用拖拽手柄排序，用开关启停处理器。",
      "顺序与启用状态在这个面板自动保存。「重置为默认」在确认后恢复处理器的默认顺序及状态。用上下文分析器检查变动后的请求。",
      { sources: [`${settings}/PipelineConfig.vue`] }
    ),
    action(
      "settings.continuation",
      "配置助手回复的续写方式",
      "在「续写设置」的「续写方式」选择「自动选择」或「始终使用提示词」。也可调整「去除开头重复内容」。",
      "自动选择优先使用模型支持的原生续写。接缝异常时可试提示词接续。这组设置作用于助手消息的续写。"
    ),
    action(
      "settings.developer",
      "开启聊天调试信息",
      "在「开发者选项」开启「启用调试模式」。",
      "在树图等相应界面多显示调试操作与信息。要核对某一轮发给模型的内容，可打开上下文分析器。"
    ),
  ],
  {
    kind: "dialog",
    persistence: "更改自动保存，底部显示保存状态。",
    sources: [
      `${settings}/ChatSettingsDialog.vue`,
      `${settings}/settingsConfig.ts`,
    ],
  }
);

export const contextManagement = group(
  "context-management",
  "上下文预算与压缩",
  "打开右侧功能区的「Agent 参数」，或从对话顶栏进入当前智能体的完整编辑器。",
  [
    action(
      "context.budget",
      "调整当前智能体的上下文预算",
      "在「Agent 参数」展开「上下文管理」，调整上下文上限和自动裁剪历史，再用输入框的「分析当前上下文」看实际占用。",
      "调整本角色后续请求使用的历史范围与预算。对照上下文分析器的「内容分析」检查长消息、附件和工具声明的占用。",
      {
        sources: [
          "src/tools/agent-manager/components/parameters/ModelParametersEditor.vue",
        ],
      }
    ),
    action(
      "context.compression-config",
      "开启压缩并选择摘要模型",
      "在「上下文管理」右侧点「压缩与处理」，在弹窗中开启「上下文压缩」，按需选择跟随对话模型或指定摘要模型，设置自动触发及保留最近历史的范围。",
      "自动触发时先在后台整理，摘要就绪后接入后续请求。平行分支仍可各自查看原历史。",
      {
        sources: [
          "src/tools/agent-manager/components/parameters/ModelParametersEditor.vue",
        ],
      }
    ),
    action(
      "context.compression-run",
      "发起手动压缩或压缩到指定消息",
      "在输入工具栏的「更多工具 → 输入处理」选「压缩上下文」。需要指定边界时，在可用的历史消息菜单选「压缩至此」。",
      "压缩任务运行中可取消。失败时卡片直接显示原因，展开可查看全文。若指定的模型已失效，在「上下文压缩 → 摘要模型」中重新选择或改为「跟随当前对话模型」，保存后再手动压缩。",
      {
        condition: "当前智能体已启用上下文压缩，且当前会话有可压缩的历史。",
        sources: [
          `${components}/message-input/toolbar/inputToolbarActions.ts`,
          `${components}/message/MessageMenubar.vue`,
          `${components}/message/ContextCompressionTask.vue`,
        ],
      }
    ),
    action(
      "context.compression-summary",
      "编辑摘要或恢复使用原始历史",
      "展开聊天里的压缩摘要。可用「编辑摘要」修改文本并保存，或关闭「使用压缩摘要」。",
      "关闭摘要后，后续请求恢复相应原始历史。原消息仍可从会话内查看。",
      { sources: [`${components}/message/CompressionMessage.vue`] }
    ),
  ],
  { sources: [`${components}/sidebar/ParametersSidebar.vue`] }
);

export const chatSettingsWorkflows: ManualWorkflow[] = [
  {
    id: "switch-chat-model",
    label: "区分默认模型、角色模型和本次临时模型",
    goal: "按想要的生效范围更换模型。",
    steps: [
      {
        operation: "settings.default-model",
        instruction: "配置没有明确选模时的全局兜底。",
      },
      {
        operation: "parameters.select-model",
        instruction:
          "希望同一角色以后继续使用该模型时，在「Agent 参数」选择。输出上限、温度等可在「生成参数」里调整。点「全部参数」进入「模型与生成」，可设置随机种子、停止序列等高级参数。",
      },
      {
        operation: "input.temporary-model",
        instruction:
          "只想在当前输入临时换模型时，从输入工具栏选择；需要恢复时清除模型胶囊。",
      },
    ],
  },
  {
    id: "translate-chat-draft",
    label: "用聊天翻译助手翻译草稿",
    goal: "检查译文后再决定是否发送。",
    steps: [
      {
        operation: "settings.translation",
        instruction: "开启翻译并检查输入目标语言与模型。",
      },
      {
        operation: "input.translate",
        instruction:
          "输入文字，从输入工具栏选择「翻译输入」，核对回填到草稿中的译文。",
      },
    ],
  },
  {
    id: "manage-long-chat-context",
    label: "查长对话的用量并压缩历史",
    goal: "确认上下文里的大项，把早期历史整理为可查看和停用的摘要。",
    steps: [
      {
        operation: "analyzer.usage",
        instruction: "在上下文分析器的「内容分析」检查各部分的 Token 用量。",
      },
      {
        operation: "context.compression-config",
        instruction: "为当前智能体开启压缩，选择摘要模型和保留最近历史的范围。",
      },
      {
        operation: "context.compression-run",
        instruction: "需要立即整理时手动发起，注意任务卡的状态。",
      },
      {
        operation: "context.compression-summary",
        instruction: "展开摘要核对覆盖范围和内容；需要恢复原始历史时关闭摘要。",
      },
    ],
  },
];
