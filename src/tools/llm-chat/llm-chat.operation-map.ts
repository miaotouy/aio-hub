// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { action, group } from "../../shared/manual/builders";
import type { ManualOperationMap } from "../../shared/manual/types";
import { attachments, attachmentWorkflows } from "./manual/attachments";
import { chatTools, chatToolWorkflows } from "./manual/chat-tools";
import {
  chatWorldbook,
  chatMacros,
  chatQuickActions,
  chatKnowledge,
  chatContentWorkflows,
} from "./manual/content";
import { messages, messageWorkflows } from "./manual/messages";
import {
  sessionSidebar,
  sessionTree,
  sessionWorkflows,
} from "./manual/sessions";
import {
  chatSettings,
  contextManagement,
  chatSettingsWorkflows,
} from "./manual/settings";
import { sharing, sharingWorkflows } from "./manual/sharing";
import {
  toolCalling,
  branchQueue,
  backgroundTasks,
  taskWorkflows,
} from "./manual/tasks";

const components = "src/tools/llm-chat/components";
const input = `${components}/message-input`;

function toolbarAction(
  id: string,
  label: string,
  result: string,
  condition?: string
) {
  return action(`input.${id}`, label, `选择「${label}」。`, result, {
    condition,
  });
}

const workspace = group(
  "chat-workspace",
  "对话顶栏、功能区与会话侧栏",
  "进入聊天工作区。",
  [
    action(
      "workspace.agent",
      "切换智能体",
      "右键或长按对话顶栏的智能体头像或名称，选择「切换智能体…」，再选一个智能体。",
      "切换当前绑定的智能体。",
      { condition: "顶栏已显示当前智能体。首次选择可用左侧「智能体」。" }
    ),
    action(
      "workspace.edit-current-agent",
      "从顶栏编辑当前智能体",
      "点击或轻触顶栏的智能体头像或名称即可编辑。右键或长按打开操作菜单，可另开会话、编辑聊天外观或管理智能体。",
      "在当前聊天窗口打开「编辑智能体」。",
      {
        condition: "顶栏已显示当前智能体。",
        persistence: "点击编辑器底部的「关闭」保存修改。",
        sources: [
          `${components}/ChatAreaHeader.vue`,
          `${components}/ChatAgentActionDialogs.vue`,
          "src/tools/agent-manager/components/selectors/QuickAgentSwitch.vue",
        ],
      }
    ),
    action(
      "workspace.edit-sidebar-agent",
      "从左侧智能体列表编辑",
      "左侧栏已收起时，用对话区左边缘的箭头展开。切到「智能体」，悬停目标卡片，再点右侧三点菜单里的「编辑」。",
      "打开这张卡片对应的「编辑智能体」，可直接编辑列表中的其他智能体。",
      {
        persistence: "点击编辑器底部的「关闭」保存修改。",
        sources: [
          `${components}/sidebar/AgentsSidebar.vue`,
          "src/tools/agent-manager/components/management/AgentActionMenuItems.vue",
        ],
      }
    ),
    action(
      "workspace.model",
      "选择智能体模型",
      "点击对话顶栏当前模型的图标或名称，再选择渠道和模型。",
      "更新智能体绑定的模型。",
      { condition: "已选择智能体，并在聊天界面偏好中显示模型选择器。" }
    ),
    action(
      "workspace.profile",
      "编辑用户档案",
      "点击对话顶栏的用户档案名称或头像。右键或长按可直达「我的资产」、新建或管理档案，在「当前智能体的档案绑定」下选择档案或跟随全局。",
      "点击直接打开生效档案。绑定对该智能体的所有会话生效；「将当前档案设为全局」影响跟随全局的智能体。",
      { condition: "当前对话使用了用户档案。" }
    ),
    action(
      "workspace.view",
      "对话视图与树图视图",
      "打开对话顶栏的视图菜单，选择「对话视图」或「树图视图」。",
      "在当前分支消息列表与整个会话的分支图之间切换。"
    ),
    action(
      "workspace.settings",
      "聊天设置",
      "点击对话顶栏的「聊天设置」。",
      "打开聊天配置。"
    ),
    action(
      "workspace.pane",
      "功能区",
      "点击对话顶栏右侧的「功能区」。",
      "打开或收起右侧面板。起始页提供「Agent 参数」「后台任务」和当前会话关联的子会话。"
    ),
    action(
      "workspace.transfer",
      "会话导入导出",
      "在左侧「会话」点击「批量管理会话」。也可从单条会话的「更多操作」选择「导出会话」。",
      "打开批量导入导出界面或单会话导出对话框。",
      {
        sources: [
          `${components}/sidebar/SessionsSidebar.vue`,
          `${components}/sidebar/SessionItem.vue`,
        ],
      }
    ),
    action(
      "workspace.detach",
      "把对话移到悬浮窗",
      "拖动对话区左上角的四向手柄，或在手柄旁的菜单点「悬浮窗化」。在分离窗口选择「回归主窗口」可移回。",
      "将对话与右侧功能区一起移到独立窗口。手柄隐藏时，可到「聊天设置 → 界面偏好」检查相关选项。",
      {
        sources: [
          `${components}/ChatWorkspace.vue`,
          "src/components/ComponentHeader.vue",
        ],
      }
    ),
  ],
  { sources: [`${components}/ChatAreaHeader.vue`] }
);

const parameters = group(
  "agent-parameters",
  "右侧功能区 · Agent 参数",
  "在右侧功能区起始页选择「Agent 参数」，也可点击输入框工具栏的同名滑块按钮。工具栏左侧找不到时，打开三点「更多工具」。",
  [
    action(
      "parameters.edit-agent",
      "编辑智能体",
      "点击面板顶部智能体名称和描述右侧的编辑图标，悬停提示为「编辑智能体」。",
      "打开完整编辑器，可修改角色、提示词、技能、知识和工具权限等配置。",
      { persistence: "点击编辑器底部的「关闭」保存修改。" }
    ),
    action(
      "parameters.refresh-agent",
      "从配置文件刷新智能体",
      "点击面板顶部编辑图标旁的圆形箭头，或右键点击对话顶栏的智能体，选择「从配置文件刷新」。",
      "重新读取当前智能体的配置文件，适合文件已在外部更新时使用。"
    ),
    action(
      "parameters.select-model",
      "选择模型",
      "打开「模型」下拉框，选择渠道和模型。",
      "更新当前智能体绑定的模型。",
      { persistence: "选择后自动保存到当前智能体。" }
    ),
    action(
      "parameters.edit-channel-model",
      "编辑模型配置",
      "点击「模型」下拉框右侧的齿轮，悬停提示为「编辑模型配置」。",
      "打开渠道中该模型的配置。同一个渠道模型可被多个智能体使用。",
      {
        condition: "当前绑定的模型可用。",
        persistence: "在模型编辑弹窗内保存后更新渠道模型配置。",
      }
    ),
    action(
      "parameters.presets",
      "切换或编辑预设消息",
      "展开「预设消息」。在「消息组」切换组或组内消息，单选组和多选组按标记操作。点开预设消息可编辑内容。",
      "调整当前智能体预设消息的启用状态和内容。",
      {
        persistence: "启停设置自动保存，编辑消息正文后在消息编辑界面保存。",
        sources: [
          `${components}/sidebar/ParametersSidebar.vue`,
          "src/tools/agent-manager/components/assets/AgentPresetEditor.vue",
        ],
      }
    ),
    action(
      "parameters.generation",
      "调整当前智能体的生成参数",
      "展开「生成参数」或「上下文管理」。点「全部参数」进入「模型与生成」，点「压缩与处理」进入「上下文处理」。",
      "侧栏可调整输出上限、温度、思考和上下文上限等。随机种子、停止序列和压缩策略在智能体编辑器中配置。可见选项随模型能力变化。",
      {
        persistence: "侧栏改动自动保存，弹窗内的改动点「关闭」保存。",
        sources: [
          `${components}/sidebar/ParametersSidebar.vue`,
          "src/tools/agent-manager/components/parameters/ModelParametersEditor.vue",
        ],
      }
    ),
  ],
  {
    condition: "先选择一个智能体。未选择时，面板显示「请先选择智能体」。",
    sources: [
      `${components}/workspace/ChatSidePaneStartPage.vue`,
      `${components}/sidebar/ParametersSidebar.vue`,
    ],
  }
);

const toolbar = group(
  "input-toolbar",
  "输入框工具栏",
  "在输入框下方找同名按钮。左侧找不到时，打开三点「更多工具」。",
  [
    toolbarAction("attachment", "添加附件", "选择本地文件并附到当前草稿。"),
    toolbarAction(
      "text-attachment",
      "新建文本附件",
      "在草稿里添加可编辑的文本附件。"
    ),
    toolbarAction(
      "temporary-model",
      "临时指定模型",
      "用 @ 图标为当前输入选择临时模型，可在右侧模型胶囊上清除。"
    ),
    toolbarAction(
      "knowledge",
      "引用 Knowledge 资料库",
      "在输入区上方的面板选择资料库。发送后先检索所选库，再把结果交给智能体。",
      "已选择智能体，资料库已授权且索引就绪。"
    ),
    toolbarAction(
      "macro",
      "添加宏变量",
      "在宏面板选择条目，将宏插入当前输入。"
    ),
    toolbarAction(
      "tool-settings",
      "工具调用设置",
      "用扳手打开输入区上方的工具调用面板。VCP 渠道显示对应的工具选项。"
    ),
    toolbarAction(
      "analyze-context",
      "分析当前上下文",
      "打开上下文分析器，预览当前分支和待发送草稿。"
    ),
    toolbarAction("new-session", "新建会话", "加号气泡打开新对话。"),
    toolbarAction(
      "sessions",
      "切换会话",
      "气泡打开输入区上方的会话面板，在底部「搜索会话…」筛选，再点击目标会话。底部加号可新建对话。"
    ),
    toolbarAction("streaming", "流式输出", "切换实时显示与等待完整响应。"),
    toolbarAction(
      "search",
      "搜索聊天记录",
      "放大镜或 Ctrl+F 打开当前会话的消息搜索。",
      "在提供聊天搜索的对话窗口中。"
    ),
    toolbarAction(
      "agent-parameters",
      "Agent 参数",
      "滑块打开右侧功能区的「Agent 参数」页。顶部可编辑或刷新智能体，下方可换模型、切换预设消息和调整生成参数。"
    ),
    toolbarAction(
      "expand",
      "展开输入框",
      "用四角箭头展开输入框，再用「收起输入框」返回。",
      "在完整对话区使用。"
    ),
    toolbarAction(
      "unlock-height",
      "解除高度锁定",
      "恢复输入框高度自动调整。",
      "输入框高度已锁定。"
    ),
    toolbarAction(
      "input-settings",
      "输入设置",
      "用齿轮打开输入区上方的设置面板。"
    ),
    group(
      "input-processing",
      "输入处理",
      "在「更多工具」中查看「输入处理」，也可将常用项固定到左侧。",
      [
        toolbarAction(
          "complete",
          "智能补全",
          "根据现有草稿生成续写。",
          "草稿有文字，当前可输入且没有发送或补全任务进行中。"
        ),
        toolbarAction(
          "continuation-model",
          "指定补全模型",
          "选择用于智能补全的模型。",
          "草稿有文字，当前可输入且没有发送或补全任务进行中。"
        ),
        toolbarAction(
          "translate",
          "翻译输入",
          "将当前输入翻译为设置中的输入目标语言。",
          "已开启翻译且草稿有文字。"
        ),
        toolbarAction(
          "compress",
          "压缩上下文",
          "发起当前会话的上下文压缩，可在工具栏取消。",
          "已启用上下文压缩。"
        ),
        toolbarAction(
          "convert-paths",
          "路径转附件",
          "直接转换输入或文本附件中的本地路径，完成后显示成功与失败数量。",
          "已有输入文字或文本附件。"
        ),
        toolbarAction(
          "cleanup-placeholders",
          "清理无效占位符",
          "移除输入中没有对应附件的占位符。",
          "草稿有文字。"
        ),
        toolbarAction(
          "cut-draft",
          "剪切输入草稿",
          "剪切草稿及其附件，供切换会话后粘贴。",
          "草稿有文字或附件。"
        ),
        toolbarAction(
          "paste-draft",
          "粘贴输入草稿",
          "把已剪切的草稿粘贴到当前输入框。",
          "有可粘贴的输入草稿。"
        ),
      ]
    ),
  ],
  {
    sources: [
      `${input}/toolbar/inputToolbarActions.ts`,
      `${input}/MessageInputToolbar.vue`,
    ],
  }
);

const controls = group(
  "input-status",
  "输入框状态、发送与自定义",
  "查看输入框下方的按钮和状态。",
  [
    action(
      "status.tokens",
      "上下文 Token 与输入 Token",
      "悬停右侧数字查看统计名称和明细。窄窗口也可查看「更多工具」中的统计摘要。",
      "查看历史上下文与当前草稿的用量。VCP 有实发输入用量时显示「VCP 输入」，带 ~ 的数值为估算。"
    ),
    action(
      "status.thinking",
      "思考强度",
      "使用发送按钮旁的思考控件。根据模型可看到开关、强度档位（如「极高」）或思考预算。",
      "调整当前模型的思考设置。",
      {
        condition: "当前模型支持思考控制，且工具栏显示该状态。",
        persistence:
          "普通模型保存到当前智能体。临时模型的思考设置跟随该临时选择。自定义参数生效时，去「模型与生成」或渠道模型设置调整。",
      }
    ),
    action(
      "status.models",
      "临时模型与续写模型",
      "在右侧找到相应模型胶囊，点击其清除按钮。",
      "清除对应的临时选择。",
      { condition: "已选相应模型，且工具栏显示该状态。" }
    ),
    action(
      "status.canvas",
      "画布状态",
      "点击右侧画布胶囊打开「画布管理」。",
      "查看或管理智能体绑定的画布。",
      { condition: "当前智能体已启用画布工具，且工具栏显示该状态。" }
    ),
    action(
      "status.send",
      "发送与停止生成",
      "点击右下角上箭头或按 Ctrl/Cmd + Enter 发送。生成时点击方块「停止生成」。",
      "发送草稿和附件，或停止正在进行的生成。"
    ),
    action(
      "status.quick-actions",
      "快捷操作",
      "点击工具栏上方的文字按钮。打开「更多工具 → 管理快捷操作…」编辑操作组。",
      "按模板处理输入，配置了自动发送的按钮会直接发起请求。",
      { condition: "启用并适用于当前对话的操作组才会显示文字按钮。" }
    ),
    action(
      "status.customize",
      "自定义工具栏",
      "打开「更多工具 → 自定义工具栏…」，也可右键点击左侧工具栏空白处。",
      "在「左侧操作」固定和排序图标，在「右侧状态」选择要显示的状态，在「快捷操作」设置是否按组分行。",
      { persistence: "点击「保存」应用布局。" }
    ),
    action(
      "status.input-preferences",
      "切换原生输入框或面板行为",
      "在输入框下方打开齿轮「输入设置」，查找「使用原生输入框」或「再次点击面板图标」。",
      "原生输入框采用纯文本，可用于排查中文输入问题。再次点击面板图标的行为可设为折叠或关闭。",
      { sources: [`${input}/toolbar/InputSettingsPanel.vue`] }
    ),
  ],
  {
    sources: [
      `${input}/MessageInputToolbar.vue`,
      `${input}/toolbar/ToolbarThinkingControl.vue`,
      `${input}/toolbar/ToolbarStatusCapsules.vue`,
      `${input}/toolbar/ToolbarCustomizeDialog.vue`,
    ],
  }
);

const analyzer = group(
  "context-analyzer",
  "上下文分析器",
  "在输入框下方选择「分析当前上下文」，按会话顶栏选中的智能体和本轮临时模型预览草稿。查看原回复时，使用该消息的「上下文分析」。",
  [
    action(
      "analyzer.structured",
      "结构化视图",
      "在「结构化视图」悬停占比条查看来源用量，点击进入内容分析。点击编号标签定位消息。可多选角色，再搜索正文，点「全部」恢复所有角色。",
      "按来源核对消息顺序、附件、世界书注入与本轮工具。"
    ),
    action(
      "analyzer.request",
      "请求预览",
      "点击「请求预览」，可用工具栏的「复制内容」或「下载文件」。",
      "查看本地预览组装的模型、消息、参数与工具声明，渠道适配器负责最终请求编码。"
    ),
    action(
      "analyzer.usage",
      "内容分析",
      "点击「内容分析」，切换 Token 或字符并展开「详细统计」。",
      "定位占用较大的消息、世界书条目或工具声明。"
    ),
    action(
      "analyzer.trajectory",
      "上下文轨迹",
      "打开「上下文轨迹」，选择本次请求和对照请求。在「记录管理」中查看快照占用或清空当前会话的请求记录。",
      "定位请求变化位置，查看服务端上报的缓存和用量。",
      {
        condition: "对比需要已记录的实发请求。",
        persistence: "发送消息时自动记录请求摘要和正文预览，随会话一起备份。",
      }
    ),
    action(
      "analyzer.macro",
      "宏调试",
      "点击「宏调试」，展开宏或查看「宏替换结果对比」。",
      "检查宏识别与展开后的文字。"
    ),
    action(
      "analyzer.variables",
      "变量状态",
      "点击「变量状态」。",
      "查看预览中可用的会话变量快照。"
    ),
  ],
  {
    kind: "dialog",
    sources: [`${components}/context-analyzer/ContextAnalyzerDialog.vue`],
  }
);

export default {
  summary:
    "管理会话、消息、附件与分支，查找聊天设置、上下文和知识入口，处理工具审批、队列与后台任务，或导出和分享对话。",
  operations: [
    group(
      "chat",
      "LLM 对话工作区",
      "从工具导航打开「LLM 对话」。",
      [
        workspace,
        sessionSidebar,
        messages,
        sessionTree,
        toolbar,
        controls,
        attachments,
        sharing,
        parameters,
        chatTools,
        toolCalling,
        branchQueue,
        backgroundTasks,
        contextManagement,
        analyzer,
        chatKnowledge,
        chatWorldbook,
        chatMacros,
        chatQuickActions,
        chatSettings,
      ],
      {
        kind: "workspace",
        location: { path: "/llm-chat" },
      }
    ),
  ],
  workflows: [
    ...sessionWorkflows,
    ...messageWorkflows,
    ...attachmentWorkflows,
    ...sharingWorkflows,
    ...chatToolWorkflows,
    ...taskWorkflows,
    ...chatSettingsWorkflows,
    ...chatContentWorkflows,
    {
      id: "inspect-draft-context",
      label: "发送前检查草稿上下文",
      goal: "确认草稿、附件和历史消息如何进入请求，定位 Token 占用。",
      steps: [
        {
          operation: "input.analyze-context",
          instruction:
            "打开要检查的会话，准备草稿和附件，从输入框工具栏进入分析器。",
        },
        {
          operation: "analyzer.structured",
          instruction: "在默认页签检查待发送消息、附件和来源。",
        },
        {
          operation: "analyzer.usage",
          instruction:
            "在内容分析中查看占比，需要字段细节时再切换到「请求预览」。",
        },
      ],
    },
    {
      id: "compare-sent-requests",
      label: "对比实发请求的上下文变化",
      goal: "检查相邻请求从哪里开始变化，以及服务端报告的缓存用量。",
      steps: [
        {
          operation: "input.analyze-context",
          instruction:
            "进入当前会话的上下文分析器。针对指定历史消息也可以从该消息打开。",
        },
        {
          operation: "analyzer.trajectory",
          instruction:
            "选择已有记录和对照请求，查看变化诊断与「服务端缓存与用量」。没有记录时按页内提示开启，发送新消息后再查看。",
        },
      ],
    },
    {
      id: "customize-input-toolbar",
      label: "把常用操作固定到输入栏",
      goal: "调整输入栏按钮顺序和右侧显示项。",
      steps: [
        {
          operation: "status.customize",
          instruction:
            "在「左侧操作」固定所需按钮并调整顺序，在「右侧状态」设置 Token 和思考强度等显示项，然后保存。",
        },
      ],
    },
  ],
} satisfies ManualOperationMap;
