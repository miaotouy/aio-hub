// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { action, group } from "../../../shared/manual/builders";
import type { ManualWorkflow } from "../../../shared/manual/types";

const components = "src/tools/llm-chat/components";
const exports = `${components}/export`;
const screenshots = `${components}/screenshot`;
const exportOptions = `${exports}/ExportOptionsPanel.vue`;

export const sharing = group(
  "sharing",
  "导出对话与创建分享长图",
  "在当前对话的消息工具栏，或左侧「会话」列表中找到导出入口。",
  [
    action(
      "sharing.export-session",
      "导出整个会话",
      "在左侧「会话」右键点击目标条目，或打开其「更多操作」，点「导出会话」。",
      "按分支顺序浏览已保存的消息，在「消息范围」里筛选角色、设置起止编号或逐条勾选。Markdown (树状) 或纯文本适合阅读，JSON 和 Raw (JSON) 适合查看结构；要导回 AIO Hub，选择「备份 JSON」，多条会话则从「批量管理会话」导出 ZIP。备份保存会话记录和附件引用，跨设备迁移时另行保留所需的源资产。",
      {
        condition: "目标会话已保存。",
        persistence:
          "确认预览后点「导出」，选择保存位置。可在「工具任务」查看进度。",
        sources: [
          `${components}/sidebar/SessionItem.vue`,
          `${exports}/ExportSessionDialog.vue`,
          exportOptions,
          "src/shared/chat/session-backup.ts",
        ],
      }
    ),
    action(
      "sharing.export-branch",
      "导出单条分支或指定消息范围",
      "在要保留的最后一条消息上开启「导出分支」。选 Markdown、纯文本、JSON 或 Raw (JSON)，在「消息范围」里先筛选角色，再调整起止编号。比如点「仅助手」后，编号 2 指助手的第 2 条消息。展开「逐条选择」可以搜索正文或工具名、勾选相隔的消息。拖动滑块后，区间内部跳过的消息仍保留原来的勾选状态。点「补齐区间」可选中整段。",
      "导出的路径从分支起点延伸至打开导出时选中的消息。预览工具栏可「复制内容」，也可点「导出」选位置保存。",
      {
        persistence: "复制只写入剪贴板，导出需在保存窗口选择文件。",
        sources: [
          `${exports}/ExportBranchDialog.vue`,
          `${exports}/ExportPreviewSection.vue`,
          exportOptions,
        ],
      }
    ),
    action(
      "sharing.filter-export",
      "调整导出内容和可见信息",
      "Markdown 和 TXT 可选「仅对话正文」及「保留说话人」。要保留消息信息，在「无正文步骤」选「逐条保留」「仅留摘要」或「省略」。Markdown 默认「合并折叠」，点开摘要查看，复制和保存仍包含明细。按需勾选预设消息、用户档案、模型、附件、思考和错误信息。",
      "分支导出开启「使用上下文管道处理」后，范围由管道管理，可查看宏、世界书等参与组装后的内容。准备分享时检查正文及保留的各类信息。用于恢复的「备份 JSON」保留全部角色和思考内容。",
      {
        sources: [
          exportOptions,
          `${exports}/ExportPreviewSection.vue`,
          `${exports}/ExportBranchDialog.vue`,
        ],
      }
    ),
    action(
      "sharing.screenshot-range",
      "从一条消息创建截图选区",
      "悬停目标消息，选「创建消息截图」，或在「导出分支」窗口底部点击「生成分享长图」。用「消息范围」滑块或「逐条选择」调整要展示的消息。",
      "直接截图时默认选中当前消息所在组及前一组。从分支导出进入时沿用所选角色和消息，长图按截图窗口的显示设置排版。",
      {
        condition: "当前对话分支有可选消息。",
        sources: [
          `${components}/ChatArea.vue`,
          `${exports}/ExportBranchDialog.vue`,
          `${screenshots}/MessageRangePanel.vue`,
          `${screenshots}/screenshotSelection.ts`,
        ],
      }
    ),
    action(
      "sharing.screenshot-style",
      "设置长图版式和可见信息",
      "在「创建消息截图」调整布局、渲染尺寸、背景和间距。想隐藏头像、时间、模型信息或工具细节时，检查「显示元素」和「折叠策略」。",
      "预览按当前选项更新。修改消息选择或配置之后，需要点「生成截图」重新出图。",
      {
        sources: [
          `${screenshots}/ScreenshotConfigPanel.vue`,
          `${screenshots}/ShareScreenshotDialog.vue`,
        ],
      }
    ),
    action(
      "sharing.save-screenshot",
      "复制或保存截图",
      "核对选区和右侧预览后点击「生成截图」。成功后选择「复制到剪贴板」或「保存图片」。",
      "保存时选择本机位置，成品是 PNG。选区为空时先选消息；图片还没生成或设置刚改过时，重新生成后再保存。",
      {
        persistence: "生成截图只留在弹窗中。要保留成品，复制或保存后再关闭。",
        sources: [
          `${screenshots}/ScreenshotPreviewPanel.vue`,
          `${screenshots}/ShareScreenshotDialog.vue`,
          "src/tools/llm-chat/composables/features/useScreenshotGenerator.ts",
        ],
      }
    ),
  ],
  {
    sources: [
      `${exports}/ExportSessionDialog.vue`,
      `${screenshots}/ShareScreenshotDialog.vue`,
    ],
  }
);

export const sharingWorkflows: ManualWorkflow[] = [
  {
    id: "share-chat-excerpt",
    label: "分享一段对话为文字或长图",
    goal: "选择要分享的几条消息，检查显示内容，再保存成文字或图片。",
    steps: [
      {
        operation: "sharing.export-branch",
        instruction: "要分享文字时，从选段末尾的消息打开分支导出，设置范围。",
      },
      {
        operation: "sharing.filter-export",
        instruction: "核对预览，去掉不必要的附加信息，再复制或导出。",
      },
      {
        operation: "sharing.screenshot-range",
        instruction: "要分享长图时，打开截图窗口，选择对应消息。",
      },
      {
        operation: "sharing.screenshot-style",
        instruction: "检查长图中出现的头像、模型名称和工具内容。",
      },
      {
        operation: "sharing.save-screenshot",
        instruction: "生成截图后复制或保存 PNG。",
      },
    ],
  },
];
