// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { action, group } from "../../../shared/manual/builders";
import type { ManualWorkflow } from "../../../shared/manual/types";

const chat = "src/tools/llm-chat";
const input = `${chat}/components/message-input`;

export const chatTools = group(
  "chat-tools",
  "斜杠命令、用户档案与协作画布",
  "在当前聊天工作区选择相应入口。",
  [
    action(
      "chat-tools.workspace",
      "打开工作区",
      "点聊天顶栏的「功能区」→「工作区」，选择「当前会话」或「全局工作区」。新对话发送第一条消息后可查看会话目录。",
      "点击文件夹逐层浏览，点击文档、图片或音视频可预览。将鼠标移到文件行，点击右侧的定位图标即可在系统文件管理器中选中文件。其他格式也可直接点击文件名定位。预设消息可用 {{sessionWorkspace}} 和 {{globalWorkspace}} 引用对应路径。删除会话后磁盘文件仍会保留。",
      { sources: [`${chat}/components/workspace/WorkspaceFoldersPanel.vue`] }
    ),
    action(
      "chat-tools.slash",
      "用斜杠查找输入工具",
      "在草稿行首或空格之后输入 /。可继续输入名称或别名缩小范围，用鼠标或方向键选择命令。",
      "选中后执行对应操作。系统候选包括「翻译输入内容」「分析当前上下文」「临时模型」等，也可能出现已关联的快捷操作。发送类快捷操作按其自身设置执行。",
      {
        sources: [
          `${input}/ChatTextareaEditor.vue`,
          `${input}/ChatCodeMirrorEditor.vue`,
          `${chat}/services/slashCommandService.ts`,
        ],
      }
    ),
    action(
      "chat-tools.profile",
      "选择当前智能体的用户档案",
      "编辑智能体，在「角色 → 身份与档案」使用「关联用户档案」，再点「保存修改」。需要建新档案时，可从同一分区打开「管理用户档案」，或打开独立的「用户档案中心」。",
      "所选档案优先于全局默认档案。顶栏显示当前生效档案时，点其名称或头像即可编辑该档案。",
      {
        sources: [
          `${chat}/components/ChatAreaHeader.vue`,
          "src/tools/agent-manager/components/agent-editor/sections/UserProfileSection.vue",
          "src/tools/user-profile-manager/UserProfileManager.vue",
        ],
      }
    ),
    action(
      "chat-tools.canvas-bind",
      "给智能体绑定协作画布",
      "点击输入工具栏右侧的画布胶囊，在「绑定画布」选择项目，或点「新建」创建并绑定。",
      "修改当前智能体的画布绑定。需要取消时点「解除画布绑定」，已有项目仍可在 Web Canvas 中查看。",
      {
        condition:
          "为当前智能体启用画布工具。如果右侧没有胶囊，检查工具栏状态项是否显示「画布状态」。",
        persistence: "绑定或解除后自动保存到当前智能体。",
        sources: [
          `${input}/MiniCanvasControl.vue`,
          `${input}/toolbar/ToolbarStatusCapsules.vue`,
        ],
      }
    ),
    action(
      "chat-tools.canvas-open",
      "预览或打开画布管理",
      "点画布胶囊后选「预览」或「管理」。",
      "预览打开当前绑定项目的独立窗口。管理打开 Web Canvas 工作区，可以查看项目文件和修改状态。",
      { sources: [`${input}/MiniCanvasControl.vue`] }
    ),
  ]
);

export const chatToolWorkflows: ManualWorkflow[] = [
  {
    id: "bind-a-canvas-in-chat",
    label: "从聊天绑定并打开画布",
    goal: "让当前智能体与目标画布关联，并打开预览核对项目。",
    steps: [
      {
        operation: "chat-tools.canvas-bind",
        instruction: "在画布管理中选择正确项目，或创建一个新项目。",
      },
      {
        operation: "chat-tools.canvas-open",
        instruction: "点「预览」检查当前项目，需要处理文件时点「管理」。",
      },
    ],
  },
];
