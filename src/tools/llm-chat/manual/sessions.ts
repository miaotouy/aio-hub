// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { action, group } from "../../../shared/manual/builders";
import type { ManualWorkflow } from "../../../shared/manual/types";

const chat = "src/tools/llm-chat";
const sidebar = `${chat}/components/sidebar`;
const lifecycle = `${chat}/stores/session/sessionLifecycleManager.ts`;
const graph = `${chat}/components/conversation-tree-graph/flow`;
const treeMutations = "src/shared/chat/treeMutations.ts";

export const sessionSidebar = group(
  "sessions",
  "会话侧栏与历史管理",
  "展开左侧栏并切到「会话」。",
  [
    action(
      "session.new",
      "从侧栏新建对话",
      "点击「搜索会话…」右侧的加号「新建对话」。",
      "打开空白草稿，沿用当前智能体，未选择时使用默认智能体。",
      {
        condition: "至少有一个可用智能体。没有时去「智能体」选择或创建。",
        persistence: "发送第一条消息后，新会话才会进入历史列表。",
        sources: [
          `${chat}/composables/sidebar/useSessionsSidebarLogic.ts`,
          `${chat}/LlmChat.vue`,
        ],
      }
    ),
    action(
      "session.search",
      "搜索和筛选历史会话",
      "输入会话名称或记得的消息片段。用搜索框旁的「精确」「全部」「任一」切换匹配方式，用「排序与筛选」缩小范围。",
      "一个字符按会话名称筛选，两个字符起可检索名称和历史消息。筛选可按时间范围、智能体和收藏状态组合使用。",
      {
        sources: [
          `${sidebar}/FilterPanel.vue`,
          `${chat}/composables/sidebar/useSessionsSidebarLogic.ts`,
        ],
      }
    ),
    action(
      "session.mention",
      "在消息里提及其他会话",
      "输入 @ 和会话标题，按方向键和回车选中。也可以从同一窗口的会话列表拖入输入框。悬停查看末尾几句，点击标签可指定分支。",
      "模型可以在本轮查阅所选分支。发送或排队时固定阅读位置。发出后点击标题可打开来源，下一轮需要继续查阅时再次提及。",
      {
        condition: "请使用支持 AIO 本地工具的智能体和模型。想手动挑选几条消息时，可在来源会话里使用「导出分支 → 复制内容」。",
        sources: [
          `${chat}/components/message-input/MessageInput.vue`,
          `${chat}/components/message-input/SessionMentionPreview.vue`,
        ],
      }
    ),
    action(
      "session.open",
      "打开会话和子会话",
      "在列表点击会话。查看子会话时，点主会话左侧的箭头展开，也可从子会话的「更多操作」选择「打开完整会话」。",
      "主会话打开在中间对话区；关联任务的子会话通常先在右侧功能区打开。列表工具栏的「定位当前会话」可回到当前条目。",
      {
        sources: [
          `${sidebar}/SessionItem.vue`,
          `${sidebar}/SessionsSidebar.vue`,
        ],
      }
    ),
    action(
      "session.rename",
      "重命名会话",
      "右键点击条目或打开「更多操作」，选择「重命名」。输入新标题并确认。",
      "更新会话名称。也可从同一菜单选择「生成标题」，用话题命名模型起名。",
      { sources: [`${sidebar}/SessionActionDialogs.vue`] }
    ),
    action(
      "session.favorite",
      "收藏会话与整理收藏夹",
      "点击条目右侧的星标收藏会话。要分类，打开条目的「更多操作 → 移动到收藏夹」，选已有收藏夹或新建一个，再点「确定」。",
      "在侧栏工具栏的「我的收藏夹」查看分类、修改收藏夹名称或取消收藏。删除收藏夹时，其中会话转入「未分类收藏」。",
      {
        persistence: "星标点击后即保存，移动到收藏夹在点击「确定」后保存。",
        confirmation: "删除收藏夹需确认。",
        sources: [
          `${sidebar}/SessionActionDialogs.vue`,
          `${sidebar}/FavoriteManagerDialog.vue`,
        ],
      }
    ),
    action(
      "session.backup-export",
      "批量导出会话备份",
      "打开「批量管理会话」，筛选并勾选会话，点击底部「导出」，选择 ZIP 保存位置。",
      "生成可导回 AIO Hub 的会话备份。提交后可在「工具任务」查看进度和结果。",
      {
        condition: "先保存要导出的会话。列表状态过期时，可重新加载后再选。",
        sources: [`${sidebar}/BatchManagerDialog.vue`],
      }
    ),
    action(
      "session.backup-import",
      "从备份导入会话",
      "打开「批量管理会话」，点击顶部「导入」，选择备份 ZIP 或备份 JSON。在「导入冲突策略」输入选项，点击「继续导入」。",
      "导入的会话进入历史列表。提交后可在「工具任务」查看进度和结果。",
      {
        confirmation:
          "会话 ID 冲突时，默认 keep 保留原会话并另存导入项，skip 跳过冲突项，overwrite 用备份替换本地同 ID 会话。",
        sources: [
          `${sidebar}/BatchManagerDialog.vue`,
          "src/backend/chat/transfers.ts",
        ],
      }
    ),
    action(
      "session.reload",
      "重新加载单条会话",
      "右键点击条目或打开「更多操作」，选择「重新加载会话」。",
      "重新读取已保存的消息树和标题，导入外部编辑的内容。仅列表信息有误时，使用侧栏的「刷新会话列表索引」。",
      {
        condition: "先停止该会话的生成和排队任务，等待保存完成。",
        confirmation:
          "点击「重新加载」后，当前会话的未保存修改和撤销记录会清除。",
        sources: [`${sidebar}/SessionActionDialogs.vue`, lifecycle],
      }
    ),
    action(
      "session.delete",
      "删除单条或多条会话",
      "单条会话用「更多操作 → 删除会话」。批量删除时，打开「批量管理会话」，筛选并勾选要删除的会话，再点底部「删除」。",
      "移除选中的会话及其消息树，包括会话内的全部分支。",
      {
        confirmation:
          "单条和批量删除均需确认，删除后无法撤销。需要留存时先导出备份。",
        sources: [
          `${sidebar}/SessionActionDialogs.vue`,
          `${sidebar}/BatchManagerDialog.vue`,
          lifecycle,
        ],
      }
    ),
    action(
      "session.clear-empty",
      "清理空会话",
      "点击侧栏工具栏的垃圾桶「清理空会话」。",
      "清理历史列表中零条消息的主会话，范围覆盖整个列表，包括被筛选隐藏的空会话。",
      {
        condition: "列表有可清理的空会话时可用。",
        confirmation: "确认对话框显示数量，点击「清理」执行。",
        sources: [
          `${chat}/composables/sidebar/useSessionsSidebarLogic.ts`,
          lifecycle,
        ],
      }
    ),
  ],
  { sources: [`${sidebar}/SessionsSidebar.vue`] }
);

export const sessionTree = group(
  "session-tree",
  "树图、分支与操作历史",
  "打开会话，在对话顶栏的视图菜单选择「树图视图」。",
  [
    action(
      "tree.read",
      "查看树图节点与切换阅读分支",
      "悬停或聚焦卡片，使用「查看详情」打开消息。要切换分支，双击目标节点，或右键选择「设为当前分支」。",
      "双击后以目标消息作为当前阅读路径的末端。回到「对话视图」可沿该路径阅读或继续对话。",
      {
        persistence: "切换阅读分支会记住本地窗口的选择。",
        sources: [
          `${graph}/components/GraphNodeToolbar.vue`,
          `${graph}/composables/useFlowTreeGraph.ts`,
          `${graph}/composables/useGraphNodeActions.ts`,
          `${chat}/composables/visualization/useGraphActions.ts`,
        ],
      }
    ),
    action(
      "tree.branch",
      "从消息创建分支",
      "悬停或选中用户或助手消息，在操作栏点击「创建分支」。同链成组时先选对应分段。",
      "在同一父节点下复制所选消息形成新分支，原路径和原路径上的后续消息仍可浏览。",
      {
        condition: "会话可编辑，所选消息未在生成。",
        persistence: "创建后自动保存新分支。",
        sources: [`${graph}/components/GraphNodeMenubar.vue`, treeMutations],
      }
    ),
    action(
      "tree.graft",
      "移动节点或嫁接子树",
      "从新父节点底部的连接点拖线到要移动的节点顶部。移动整条子树时，按住子树嫁接修饰键再连线，默认是 Alt。",
      "直接连线只移动目标节点，原有子节点接回旧父节点。按住修饰键时，目标及其后续分支一起迁移。多成员组卡需用子树嫁接移动。",
      {
        condition: "会话可编辑，连线预览显示目标有效。",
        persistence: "连线成功后自动保存新的父子关系。",
        sources: [
          `${graph}/composables/useGraphConnectionPreview.ts`,
          treeMutations,
        ],
      }
    ),
    action(
      "tree.prune",
      "剪掉分支或禁用消息",
      "右键目标消息，选择「剪掉这个分支」或「禁用此节点」。禁用后可从同一菜单选择「启用此节点」。",
      "剪掉普通消息会移除它及后续分支。剪掉压缩节点时，其子节点接回父节点。禁用节点会保留消息，生成时跳过该节点。",
      {
        condition: "会话可编辑，根节点不可剪掉。",
        persistence: "剪枝和启用状态调整会自动保存，可从「操作历史」回退。",
        confirmation:
          "右键的「剪掉这个分支」会直接执行。使用节点操作栏的「删除节点」时，应用会要求确认。",
        sources: [
          `${graph}/composables/useGraphNodeActions.ts`,
          `${graph}/components/GraphNodeMenubar.vue`,
          treeMutations,
        ],
      }
    ),
    action(
      "tree.history",
      "撤销、重做和查看操作历史",
      "在树图工具栏点击「撤销」「重做」，或点击时钟「查看操作历史」并选择要回到的记录。",
      "回退或恢复会话中仍有记录的树图修改，例如创建分支、移动节点和剪枝。",
      {
        condition: "会话可编辑，且相关记录仍在操作历史中。",
        sources: [
          `${graph}/components/HistoryPanel.vue`,
          "src/shared/chat/history.ts",
        ],
      }
    ),
  ],
  { sources: [`${graph}/FlowTreeGraph.vue`] }
);

export const sessionWorkflows: ManualWorkflow[] = [
  {
    id: "find-chat-session",
    label: "按一段对话找回会话",
    goal: "只记得消息片段时，从历史列表找到原会话。",
    steps: [
      {
        operation: "session.search",
        instruction:
          "输入至少两个字符。记得完整片段就先用「精确」；只记得多个词可改用「全部」或「任一」。需要时按智能体或时间筛选。",
      },
      {
        operation: "session.open",
        instruction:
          "对照结果里的匹配片段，点击会话打开。若要定位会话内的原消息，打开后再用输入框工具栏的「搜索聊天记录」。",
      },
    ],
  },
  {
    id: "back-up-chat-sessions",
    label: "导出会话备份并恢复",
    goal: "保存一批会话，在同一设备或另一台设备恢复。",
    steps: [
      {
        operation: "session.backup-export",
        instruction:
          "在「批量管理会话」勾选要留存的项目，导出 ZIP 并记下保存位置。",
      },
      {
        operation: "session.backup-import",
        instruction:
          "在目标设备的同一入口导入 ZIP；遇到同 ID 会话时按需保留两份、跳过或替换，再核对导入结果。",
      },
    ],
  },
  {
    id: "continue-on-chat-branch",
    label: "从之前的消息另开一条分支",
    goal: "保留原来的对话路径，从同一条消息探索另一种后续。",
    steps: [
      {
        operation: "workspace.view",
        instruction: "打开该会话，切到「树图视图」并找到要复制的消息卡片。",
      },
      {
        operation: "tree.branch",
        instruction:
          "在这条消息的操作栏点击「创建分支」。沿父节点的连线可找到原卡片和新卡片。",
      },
      {
        operation: "tree.read",
        instruction:
          "双击新卡片，把它设为当前分支。从顶栏切回「对话视图」，继续发送消息。",
      },
    ],
  },
];
