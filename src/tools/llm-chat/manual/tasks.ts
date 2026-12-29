// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { action, group } from "../../../shared/manual/builders";
import type { ManualWorkflow } from "../../../shared/manual/types";

const chat = "src/tools/llm-chat";
const components = `${chat}/components`;
const input = `${components}/message-input`;
const subAgent = "src/tools/sub-agent/components";

export const toolCalling = group(
  "tool-calling",
  "工具调用设置、审批与结果",
  "在 LLM 对话中操作当前智能体或会话。",
  [
    action(
      "tools.configure",
      "开启 AIO 工具和所需方法",
      "在输入框工具栏点扳手「工具调用设置」，未固定时从「更多工具」进入。搜索工具、设置或方法名，点工具行的齿轮可调整当前角色的工具设置。展开后选择按需或常驻，桥接方法使用电源按钮。预配后再打开工具及总开关。",
      "为当前智能体提供选定的方法。工具本身和目标方法都需要启用，依赖技能、模型或其他绑定的方法还需完成对应配置。",
      {
        condition: "先选择要配置的智能体。",
        persistence: "面板开关直接保存到当前智能体。",
        sources: [`${input}/MiniToolCallingSettings.vue`],
      }
    ),
    action(
      "tools.orchestration",
      "打开 JS 编排",
      "在扳手面板标题栏打开「JS 编排」。点击顶部齿轮，再切到「投递与编排」查看角色投递方式和编排是否可用，也可搜索「JS 编排」或「QuickJS」定位。",
      "使用原生投递且已加载支持编排的 AIO 方法时，模型可以用 JavaScript 串联这些方法。",
      {
        persistence: "扳手面板开关直接保存到当前智能体。",
        sources: [
          `${input}/MiniToolCallingSettings.vue`,
          "src/tools/agent-manager/components/agent-editor/sections/DeliverySection.vue",
        ],
      }
    ),
    action(
      "tools.approval-settings",
      "设置工具审批模式",
      "在标题栏选择手动、规则自动或不审批。点击工具或方法旁的闪电可预设放行规则。顶部齿轮直达「工具与方法」，切到「审批与限制」可调整 AI 审批、迭代、超时和请求间隔设置。",
      "手动模式逐次确认，规则自动使用放行规则与角色的 AI 审批配置，不审批会跳过人工与 AI 确认。三档均保留底层拒绝规则。",
      {
        persistence:
          "快捷面板改动自动保存。编辑已有角色时关闭编辑器保存，公共审批模型在独立弹窗保存。",
        sources: [
          `${input}/MiniToolCallingSettings.vue`,
          "src/tools/agent-manager/components/agent-editor/sections/ExecutionSection.vue",
        ],
      }
    ),
    action(
      "tools.review",
      "查看工具调用申请",
      "在输入框上方的「工具调用申请」展开「请求详情」。画布文件变更可点「查看差异」。出现 AI 审核建议时可展开「LLM 审核详情」或「Jev 审核详情」。",
      "核对工具、操作参数、目标及审核原因。Jev 审核详情会标出未达标的分数，展开可对照风险上限、意图一致性和裁决置信度的最低要求。仍显示正在审核时，等待人工审批入口出现。",
      {
        condition:
          "当前聊天有待人工处理的工具申请。子智能体的申请可到任务详情处理。",
        sources: [
          `${input}/ToolCallingApprovalBar.vue`,
          `${input}/ToolCallingApprovalPanel.vue`,
          `${input}/ApprovalRequestDetails.vue`,
        ],
      }
    ),
    action(
      "tools.decide",
      "允许或拒绝工具调用",
      "核对请求后逐项点「允许」或「拒绝」；需要统一处理当前待审批列表时，用「全部允许」或「全部拒绝」。有「常规循环／静默执行」开关时，先选择工具完成后的处理方式。",
      "常规循环可继续生成后续回复；静默执行在获准工具执行完后停止本轮循环。拒绝会将拒绝结果反馈给智能体。",
      {
        confirmation: "审批按钮会直接提交所选决定。",
        sources: [
          `${input}/ToolCallingApprovalBar.vue`,
          `${input}/ToolCallingApprovalPanel.vue`,
        ],
      }
    ),
    action(
      "tools.inspect-result",
      "查看工具参数、状态和结果",
      "在对话里展开工具消息或过程步骤，查看工具名、请求参数、状态及「执行结果」。需要查看已受理的工具任务时，打开「工具调用测试 → 后台任务」。",
      "定位任务在等待审批、执行还是失败，并分别查看聊天里的结果与工具任务记录。若失败出现在模型请求阶段，可用「AI 调用日志」按时间和来源查渠道尝试。",
      {
        sources: [
          `${components}/message/ToolCallMessage.vue`,
          "src/tools/tool-calling/ToolCallingTester.vue",
        ],
      }
    ),
  ],
  { sources: [`${components}/ChatArea.vue`] }
);

export const branchQueue = group(
  "branch-queue",
  "当前分支的待发送消息",
  "在当前分支有回复进行时继续发送。已进入队列的消息显示在输入区上方。",
  [
    action(
      "queue.send",
      "回复进行中发送下一条消息",
      "在当前分支写好内容或添加附件，点「发送」或按 Ctrl/Cmd+Enter。",
      "新输入进入当前分支的发送队列。检查队列卡片上的「待发送」「正在接续」等状态。",
      { sources: [`${chat}/stores/session/sessionGenerationManager.ts`] }
    ),
    action(
      "queue.timing",
      "选择本轮结束或下个工具后插话",
      "在排队卡片的「发送时机」选择「本轮结束后」或「下个工具后插话」。",
      "保留本轮回复直至结束，或在下一处可交接的工具边界接入排队消息。",
      {
        condition: "队首仍待发送，且当前回复支持工具边界交接时显示。",
        sources: [
          `${input}/BranchQueuePanel.vue`,
          "src/backend/chat/generation-session-runtime.ts",
        ],
      }
    ),
    action(
      "queue.edit",
      "撤回修改或删除待发送消息",
      "在目标消息旁点「撤回修改」或「删除」。",
      "撤回会把内容及附件并入当前草稿供修改，删除则移除该条排队内容。排队项可能包含多条消息，操作作用于所选条目。",
      { condition: "排队消息尚未被接续，或其发送已经失败或中断。" }
    ),
    action(
      "queue.recover",
      "恢复暂停的排队回复",
      "看到「启动排队回复」时先检查上一轮是否停止，再点击启动。看到「发送失败」或「发送已中断」时可用「撤回修改」把内容带回草稿，检查后重新发送。",
      "在当前分支继续处理待发送内容。提示服务端未确认停止时，先核对上一轮实际状态。",
      { sources: [`${input}/BranchQueuePanel.vue`] }
    ),
  ],
  { sources: [`${input}/BranchQueueDock.vue`] }
);

export const backgroundTasks = group(
  "background-tasks",
  "后台任务、审批与子会话",
  "从对话顶栏打开「功能区 → 后台任务」。主窗口有活动任务时，也可点标题栏的后台任务胶囊。",
  [
    action(
      "background.find",
      "查看任务进度、错误和历史",
      "在后台任务列表点任务行，打开「任务与子智能体中心」的任务详情。要浏览全部已加载任务，可点「任务中心」；需要旧记录时点「加载更早任务」。",
      "在详情中查看当前状态、执行结果、错误和最近活动。聊天里的派遣卡片也提供对应任务的入口。",
      {
        sources: [
          `${components}/workspace/BackgroundTaskPanePanel.vue`,
          `${subAgent}/BackgroundTaskCenter.vue`,
          `${subAgent}/BackgroundTaskDispatchLink.vue`,
          "src/components/TitleBar.vue",
        ],
      }
    ),
    action(
      "background.inspect-child",
      "在聊天中查看或透视子会话",
      "在任务详情点「侧栏透视」「悬浮透视」或「在聊天中查看」。也可从功能区起始页打开当前会话的子任务。",
      "透视以只读方式查看子会话。「在聊天中查看」会打开来源会话并在它的右侧功能区定位该子会话。",
      {
        condition: "任务已有子会话；从任务中心回到聊天时还需来源会话可用。",
        sources: [
          `${subAgent}/BackgroundTaskCenter.vue`,
          `${components}/workspace/ChatSidePaneStartPage.vue`,
        ],
      }
    ),
    action(
      "background.approve",
      "处理后台任务的工具审批",
      "打开该任务详情的「工具审批」，阅读参数、差异和审核建议，再选「允许」或「拒绝」。",
      "处理子智能体请求，并可在同一区域查看已处理的审批记录。",
      { condition: "任务进入待人工审批时才显示处理按钮。" }
    ),
    action(
      "background.guide",
      "追加指导或取消后台任务",
      "点「追加指导」，写下补充要求后点「追加」或按 Ctrl+Enter。要结束任务则点「取消任务」。",
      "追加指导写入子会话，供后续对话读取。派遣卡片也可用「插话」追加或用「叫停」中止子会话生成。",
      {
        condition: "这些按钮在任务仍处于活动状态时显示。",
        confirmation: "取消需要确认。",
      }
    ),
    action(
      "background.clear-result",
      "清除已完成任务的结果摘要",
      "打开任务详情，在「执行结果」点击「清除结果摘要」。",
      "清除保存的结果摘要和活动中的同一摘要。任务记录、子会话消息和工具结果仍从各自入口查阅。",
      {
        condition: "任务已结束且有保存的结果摘要。",
        confirmation: "核对范围后点「确认清除」。",
      }
    ),
    action(
      "background.manage-agents",
      "管理可供调度的子智能体",
      "在「任务与子智能体中心」切到「子智能体管理」，找到角色后设置「允许调度」或「主聊天隐藏」。需要恢复缺失的内置角色时，点「补全内置预置」。",
      "修改所选角色的调度资格和主聊天可见性。补全仅添加缺失的内置角色。",
      {
        persistence: "开关直接保存到角色配置。",
        sources: [`${subAgent}/SubagentControlPanel.vue`],
      }
    ),
    action(
      "background.dispatch",
      "让当前智能体派发子任务",
      "在当前智能体的工具调用设置中启用「子智能体交互」和「询问子智能体」。回到对话，说明要交给哪个角色、要完成什么，以及是否在后台运行。",
      "工具调用受理后会创建子任务，后台派发会返回任务入口。可用「列出可调用智能体」查询当前候选。",
      {
        condition:
          "目标角色已允许调度，且主智能体具备相应工具权限。工具申请可能需要审批。",
        sources: [
          "src/backend/sub-agents/tool.ts",
          "src/tools/agent-manager/components/agent-editor/sections/SubAgentSection.vue",
          `${subAgent}/BackgroundTaskDispatchLink.vue`,
        ],
      }
    ),
  ],
  { sources: [`${subAgent}/BackgroundTaskDetail.vue`] }
);

export const taskWorkflows: ManualWorkflow[] = [
  {
    id: "review-chat-tool-call",
    label: "核对参数后处理一项工具申请",
    goal: "处理当前对话里待审批的请求，并找到执行结果。",
    steps: [
      { operation: "tools.review", instruction: "展开申请的请求详情或差异。" },
      {
        operation: "tools.decide",
        instruction: "核对目标后允许或拒绝这条申请。",
      },
      {
        operation: "tools.inspect-result",
        instruction: "回到工具消息查看结果或失败原因。",
      },
    ],
  },
  {
    id: "queue-a-follow-up",
    label: "当前回复进行中补充一条消息",
    goal: "把追加内容放入同一分支，选择继续生成的时机。",
    steps: [
      {
        operation: "queue.send",
        instruction: "发送补充内容，在输入区查看待发送卡片。",
      },
      {
        operation: "queue.timing",
        instruction: "有时机选项时，按需要选择本轮结束或工具结束后插话。",
      },
      {
        operation: "queue.edit",
        instruction: "发送前若需修改，把目标条目撤回到草稿。",
      },
    ],
  },
  {
    id: "follow-subagent-task",
    label: "追踪子智能体任务并查看子会话",
    goal: "从聊天定位派发的任务，处理暂停原因并查看结果。",
    steps: [
      {
        operation: "background.find",
        instruction: "从派遣卡片或功能区找到目标任务。",
      },
      {
        operation: "background.approve",
        instruction: "若任务在等待人工审批，查看参数并处理对应请求。",
      },
      {
        operation: "background.inspect-child",
        instruction: "查看子会话，回到任务详情核对结果或错误。",
      },
    ],
  },
  {
    id: "delegate-a-chat-task",
    label: "让聊天智能体把任务交给子智能体",
    goal: "让当前智能体将一项工作提交给有调度资格的角色并观察结果。",
    steps: [
      {
        operation: "background.manage-agents",
        instruction: "确认目标角色的「允许调度」已开启。",
      },
      {
        operation: "background.dispatch",
        instruction: "为主智能体启用对应方法，在对话中说明工作内容与目标角色。",
      },
      {
        operation: "background.find",
        instruction: "派发成功后在任务详情查看进度。",
      },
    ],
  },
];
