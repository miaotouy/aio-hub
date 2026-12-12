// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { action, group } from "../../../shared/manual/builders";
import type { ManualWorkflow } from "../../../shared/manual/types";

const chat = "src/tools/llm-chat";
const components = `${chat}/components/message`;
const treeMutations = "src/shared/chat/treeMutations.ts";
const generation = `${chat}/stores/session/sessionGenerationManager.ts`;

export const messages = group(
  "message-actions",
  "消息操作与分支版本",
  "在「对话视图」悬停目标消息，使用消息操作栏或三点「更多消息操作」。也可以右键点击消息内未选中文字的空白处打开操作菜单。",
  [
    action(
      "message.edit",
      "编辑",
      "点击「编辑」，在消息内修改正文或附件。",
      "点击「保存」更新当前消息。同一条消息后面的对话仍沿用已有回复。需要保留原文时，使用旁边的「保存到分支」。",
      {
        condition:
          "选择已停止生成的普通用户或助手消息。附件仍在处理时，等处理完成再保存。若提示上传失败，可移除失败的附件或重新添加。",
        persistence: "点击「保存」应用修改。点击「取消」放弃此次编辑。",
        sources: [`${components}/MessageContent.vue`, treeMutations],
      }
    ),
    action(
      "message.save-to-branch",
      "保存到分支",
      "进入消息的「编辑」，修改内容后点击编辑区下方的「保存到分支」。",
      "在同一位置新增并切换到编辑后的版本。原消息和原有后续对话仍在旧版本，新版本可从这条消息继续。",
      {
        persistence: "点击「保存到分支」即保存新版本。",
        sources: [
          `${components}/MessageContent.vue`,
          `${chat}/composables/storage/useChatStorageSeparated.ts`,
          treeMutations,
        ],
      }
    ),
    action(
      "message.create-branch",
      "创建分支",
      "在目标消息的操作栏或三点菜单点击「创建分支」。",
      "以这条消息的内容创建并切换到一个并列版本，从该版本继续发消息可展开新的对话路线。",
      {
        condition: "选择已停止生成的普通用户或助手消息。",
        persistence: "点击后保存新版本，原有后续对话保留在旧版本。",
        sources: [
          `${components}/messageToolbarActions.ts`,
          `${chat}/composables/storage/useChatStorageSeparated.ts`,
          treeMutations,
        ],
      }
    ),
    action(
      "message.switch-version",
      "查看分支列表",
      "在有多个版本的消息操作栏，点击形如「1 / 2」的编号，在「选择分支版本」中点击目标。也可用左右箭头切换到相邻版本。",
      "从列表选择时，查看到所选版本为止。用左右箭头切换时，会沿目标版本继续显示后续对话。",
      {
        condition: "同一位置已有两个或更多版本时显示。",
        sources: [
          `${components}/MessageMenubar.vue`,
          `${components}/BranchSelector.vue`,
          `${chat}/composables/session/useBranchManager.ts`,
          `${chat}/utils/BranchNavigator.ts`,
        ],
      }
    ),
    action(
      "message.regenerate",
      "重新生成",
      "在普通助手回复上选「重新生成」。也可以回到对应用户消息，点「重新生成回复」。",
      "从这轮已有的上文重新请求模型，生成另一版回复。可用分支列表回看原版本。",
      {
        condition: "已选智能体且模型可用。预设消息的重试按钮为禁用态。",
        sources: [generation],
      }
    ),
    action(
      "message.regenerate-with-model",
      "切换模型重新生成",
      "在目标消息的操作栏或三点菜单选「切换模型重新生成」，再选择渠道和模型。",
      "用指定模型重新请求这一轮回复。",
      { persistence: "所选模型仅用于此次请求。", sources: [generation] }
    ),
    action(
      "message.continue",
      "续写消息",
      "在助手回复的操作栏或三点菜单选「续写消息」。需要临时换模型时，选择「选择模型续写」。",
      "以原回复为开头生成续写版本，可从分支列表切回原回复。",
      {
        condition: "用于已经停止生成的助手回复。",
        sources: [generation, "src/backend/chat/generation-runtime.ts"],
      }
    ),
    action(
      "message.toggle-enabled",
      "禁用此消息或启用此消息",
      "点击消息的眼睛图标，或从三点菜单选择「禁用此消息」。恢复时选择「启用此消息」。",
      "禁用后，消息仍保留在对话中，后续请求组装上下文时跳过这条消息。",
      {
        persistence: "点击即切换状态。已经发送的请求保留当时的上下文。",
        sources: [treeMutations, "src/backend/chat/context-runtime.ts"],
      }
    ),
    action(
      "message.delete",
      "删除",
      "在普通消息的操作栏或三点菜单点击「删除」。如果消息后面还有需要保留的对话，可先选「禁用此消息」。",
      "移除该消息以及从它继续展开的所有后续回复和分支。",
      {
        condition: "选择已停止生成的普通消息。预设消息从智能体设置管理。",
        confirmation: "确认提示中的删除范围，再点击「确定删除」。",
        persistence:
          "确认后立即应用。误删时尽快在同一会话的「树图视图」检查「操作历史」并撤销。发送新消息或重新生成后的历史重置会结束这次撤销机会。",
        sources: [
          `${components}/MessageMenubar.vue`,
          treeMutations,
          "src/shared/chat/history.ts",
        ],
      }
    ),
    action(
      "message.inspect-context",
      "上下文分析",
      "选择目标消息的「上下文分析」。",
      "以这条历史消息为检查位置，查看消息、附件和其他上下文来源。查实发请求时，在「上下文轨迹」选择已有记录。",
      { sources: [`${components}/MessageList.vue`] }
    ),
    action(
      "message.export-branch",
      "导出分支",
      "在要导出的位置选「导出分支」，在「导出对话」中检查消息范围和格式，再点「导出」。",
      "导出从分支开头到所选消息这段路径中的内容。需要包含后续回复时，从要保留的最后一条消息打开导出。",
      {
        sources: [
          `${chat}/components/export/ExportBranchDialog.vue`,
          "src/shared/chat/export-content.ts",
        ],
      }
    ),
    action(
      "message.customize-toolbar",
      "自定义消息工具栏",
      "打开三点「更多消息操作」，点「自定义工具栏…」。用「常驻」和「收纳」移动操作，在左侧拖动排序或使用上下箭头。",
      "保存常用操作的位置和顺序。编辑前可以通过「搜索操作」定位按钮。",
      {
        persistence:
          "点击「保存」应用布局。「恢复默认」先重置当前草稿，保存后生效。",
        sources: [`${components}/MessageToolbarCustomizeDialog.vue`],
      }
    ),
  ],
  {
    sources: [
      `${components}/MessageMenubar.vue`,
      `${components}/MessageRow.vue`,
    ],
  }
);

export const messageWorkflows: ManualWorkflow[] = [
  {
    id: "edit-message-keep-original",
    label: "修改历史提问并保留原对话",
    goal: "沿用此前的对话，用修改后的提问探索另一条路线。",
    steps: [
      {
        operation: "message.edit",
        instruction: "打开原提问的编辑区，修改正文或附件。",
      },
      {
        operation: "message.save-to-branch",
        instruction: "点「保存到分支」进入新版本。",
      },
      {
        operation: "message.regenerate",
        instruction: "在修改后的提问上选「重新生成回复」。",
      },
      {
        operation: "message.switch-version",
        instruction:
          "要回看原提问及后续回复时，用提问旁的「上一个版本」箭头切回原版本。",
      },
    ],
  },
  {
    id: "retry-message-with-model",
    label: "用另一个模型重试回复",
    goal: "用现有对话上下文比较不同模型的回复。",
    steps: [
      {
        operation: "message.regenerate-with-model",
        instruction:
          "在要重试的回复上选「切换模型重新生成」，选择要比较的模型。",
      },
      {
        operation: "message.switch-version",
        instruction: "在两个回复版本之间切换查看。",
      },
    ],
  },
  {
    id: "exclude-message-from-context",
    label: "保留消息并从后续请求中排除",
    goal: "让一条消息继续留在对话记录里，同时跳过它的正文和附件。",
    steps: [
      {
        operation: "message.toggle-enabled",
        instruction: "对目标消息选择「禁用此消息」。",
      },
      {
        operation: "input.analyze-context",
        instruction:
          "准备下一轮草稿，在输入框打开「分析当前上下文」，核对这条消息已从待发送内容中排除。",
      },
    ],
  },
];
