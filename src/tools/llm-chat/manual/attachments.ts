// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { action, group } from "../../../shared/manual/builders";
import type { ManualWorkflow } from "../../../shared/manual/types";

const chat = "src/tools/llm-chat";
const components = `${chat}/components`;
const input = `${components}/message-input`;
const inputManager = `${chat}/composables/input/useChatInputManager.ts`;
const inputStore = `${chat}/stores/messageInputStore.ts`;
const attachmentManager = `${chat}/composables/features/useAttachmentManager.ts`;
const transcriptionManager = `${chat}/composables/features/useTranscriptionManager.ts`;

export const attachments = group(
  "attachments",
  "聊天附件、文本材料与转写",
  "在对话输入框准备要发送的材料，附件卡片会出现在输入框上方。",
  [
    action(
      "attachment.add-files",
      "从本机添加文件",
      "在输入框下方点击「添加附件」。按钮未固定时，从三点「更多工具」打开。也可把文件拖进输入框，或在输入框粘贴剪贴板中的文件、图片。",
      "导入后的文件出现在当前草稿的附件栏。等卡片处理完成再发送；出现导入失败时，按提示检查文件大小、路径或读取权限，再移除失败卡片并重新添加。",
      {
        condition:
          "选择本机可读取的文件。文件选择器或拖入路径每个文件最多 50 MiB；输入框的附件计数会显示当前数量和上限。",
        sources: [
          `${input}/MessageInputToolbar.vue`,
          `${input}/MessageInput.vue`,
          attachmentManager,
          inputManager,
        ],
      }
    ),
    action(
      "attachment.reuse-asset",
      "复用资产管理器里的文件",
      "在「资产管理器」打开目标文件的更多菜单，点「发送到聊天」。",
      "切换到 LLM 对话，文件会尝试添加到现有草稿。检查附件栏后自行发送。已经添加的同一文件会去重。",
      {
        location: { path: "/asset-manager" },
        sources: [
          "src/tools/asset-manager/components/AssetGridView.vue",
          "src/tools/asset-manager/components/AssetListView.vue",
          attachmentManager,
        ],
      }
    ),
    action(
      "attachment.text",
      "新建或编辑文本附件",
      "打开「新建文本附件」，填写标题和正文后点「保存」。点击附件卡片可在「源码」与「预览」之间切换，还可复制全文或另存为 TXT。",
      "把长材料折叠在附件卡片中随消息发送。若想改回正文，在草稿的文本附件中点击「插入正文」，材料会移至输入框并从附件栏移除。",
      {
        persistence:
          "草稿内点「保存」应用。可编辑的已发消息可用「保存到消息」更新材料，或用「保存到新分支」保留原版；原有回复不会因材料更新重跑。",
        sources: [
          `${input}/MessageInput.vue`,
          `${components}/VirtualTextAttachments.vue`,
          `${components}/message/MessageContent.vue`,
        ],
      }
    ),
    action(
      "attachment.long-paste",
      "粘贴长文本时自动转为附件",
      "打开输入框齿轮「输入设置」，开启「长文本自动转为附件」，设置「转换阈值（字符）」。回到输入框粘贴材料。",
      "达到阈值时将粘贴内容折叠成文本附件。较大的文本会出现选择提示，可选「添加文本附件」或「直接粘贴文本」。刚转换的卡片也可能显示「直接粘贴文本」按钮。",
      {
        condition:
          "设置的阈值为 500 至 100000 字符，单份文本附件上限为 16 MiB。超出附件上限时粘贴到正文。",
        sources: [
          `${input}/toolbar/InputSettingsPanel.vue`,
          inputStore,
          `${components}/VirtualTextAttachments.vue`,
        ],
      }
    ),
    action(
      "attachment.local-paths",
      "把本地文件路径转为附件",
      "按住 Alt 将文件拖到输入框可插入本地路径。草稿正文或文本附件里已有路径时，打开「更多工具 → 路径转附件」。",
      "成功项变成附件占位符并出现在附件栏，失败项保留原文。根据提示修正路径或访问权限后可重试。",
      {
        condition:
          "使用本机可访问的 `file://` 链接、Windows 绝对路径或放在行首的 Unix/macOS 绝对路径。只接受文件。",
        sources: [
          `${input}/MessageInput.vue`,
          inputStore,
          inputManager,
          attachmentManager,
        ],
      }
    ),
    action(
      "attachment.remove",
      "移除草稿附件与残留占位符",
      "用卡片上的叉号移除单项。要一并移除文件和文本附件，打开附件计数菜单的「清空所有附件」并确认。正文里还有失效标记时，可用「更多工具 → 清理无效占位符」。",
      "移除草稿附件时会取消相应文件的转写，资产库和其他会话保留原文件。编辑已发送的消息时，也可点叉移除粘贴文本；保存后生效，选择「保存到分支」只修改新分支。",
      {
        sources: [
          `${input}/MessageInput.vue`,
          `${input}/MessageInputAttachments.vue`,
          inputManager,
          attachmentManager,
        ],
      }
    ),
    group(
      "attachment-transcription",
      "附件转写与模型能力排查",
      "在附件卡片查看导入、转写和模型能力状态。转写配置从对话顶栏的「聊天设置 → 附件转写」进入。",
      [
        action(
          "attachment.transcription-settings",
          "设置何时转写与使用的引擎",
          "打开「启用转写功能」，选择「转写触发策略」。再展开相应的图片、音频、视频或文档转写配置，选用可处理本类附件的模型或引擎。",
          "「智能判断」按当前聊天模型能力决定，已有转写可由「智能模式优先使用转写」优先采用。「总是转写」对支持转写的附件提取文本。开启「导入时自动开始」会按策略在导入后排队。",
          {
            persistence: "聊天设置自动保存，等保存状态完成再返回对话。",
            inputs: [
              {
                label: "图片转写模式",
                description:
                  "视觉模型用于理解图片内容。选「纯文字提取 (OCR)」可改用所选 OCR 引擎。",
              },
              {
                label: "文档转写模式",
                options: ["智能解析 (LLM)", "纯文字提取 (OCR)"],
                description: "扫描版 PDF 的文字提取可选 OCR。",
              },
              {
                label: "音频转写模型与视频转写模型",
                description:
                  "为媒体类型指派支持相应输入的模型；未指定专用模型时会按兜底配置和上下文选择。",
              },
            ],
            sources: [
              `${components}/settings/ChatSettingsDialog.vue`,
              `${components}/settings/settingsConfig.ts`,
              "src/shared/chat/transcription-policy.ts",
            ],
          }
        ),
        action(
          "attachment.transcribe-file",
          "转写单个附件并检查正文",
          "等文件导入完成，在卡片右键菜单点「开始转写」。有结果时点「查看/编辑转写」核对或修改文字。失败时可点击状态图标重试；需要更换配置时先查看错误。",
          "完成后可在卡片查看转写文本及是否按本轮策略作为文本发送。修改后保存的是该资产的转写结果，原文件仍可预览。",
          {
            condition:
              "支持转写的附件有图片、音频、视频、PDF 和 DOCX。先启用附件转写，并配置该类型所需的模型或 OCR 引擎。",
            sources: [
              `${components}/AttachmentCard.vue`,
              transcriptionManager,
              "src/shared/chat/transcription-policy.ts",
            ],
          }
        ),
        action(
          "attachment.transcribe-batch",
          "批量转写或停止转写",
          "展开输入框上方的附件计数菜单，按需点「一键转写未转写」「智能转写未转写」或「强制重新转写所有」。要取消草稿附件的排队或运行任务，点「停止所有任务」。",
          "「一键」处理可转写且尚无结果或失败的文件；「智能」额外检查本轮使用策略；「强制」也会重新处理已有结果的附件。",
          {
            sources: [
              `${input}/MessageInputAttachments.vue`,
              inputStore,
              transcriptionManager,
            ],
          }
        ),
        action(
          "attachment.delete-transcription",
          "删除资产的转写结果",
          "在附件卡片选择「查看/编辑转写」，点击「删除转写」并确认。",
          "移除这个资产保存的转写文件。原附件可继续预览，同一资产在其他会话中也无法再使用这份转写。需要时可重新转写。",
          {
            condition: "查看器内已有保存的转写结果。",
            confirmation: "删除转写文件无法撤销。",
            sources: [
              `${components}/AttachmentCard.vue`,
              "src/components/common/TranscriptionDialog.vue",
            ],
          }
        ),
        action(
          "attachment.check-before-send",
          "确认本轮发送的是附件还是文本",
          "看附件卡片的状态提示。需要发送原图或原媒体时，选支持相应输入的模型，并检查转写策略。需要按文字发送时，先核对转写内容，再用「分析当前上下文」检查草稿。",
          "在上下文分析器的「结构化视图」选择标有「待发送」的用户消息，核对附件或提取的文字。卡片有错误时，先重试转写、换模型，或移除该文件后改用文本附件。",
          {
            sources: [
              `${components}/AttachmentCard.vue`,
              `${components}/context-analyzer/ContextAnalyzerDialog.vue`,
              "src/shared/chat/transcription-policy.ts",
            ],
          }
        ),
      ],
      {
        sources: [
          `${components}/AttachmentCard.vue`,
          `${components}/settings/settingsConfig.ts`,
        ],
      }
    ),
  ],
  {
    sources: [
      `${input}/MessageInput.vue`,
      `${input}/MessageInputAttachments.vue`,
    ],
  }
);

export const attachmentWorkflows: ManualWorkflow[] = [
  {
    id: "send-chat-material",
    label: "把本地材料加入聊天",
    goal: "核对当前草稿中的文件和文本材料，再提交给智能体。",
    steps: [
      {
        operation: "attachment.add-files",
        instruction: "选择文件，等附件卡片显示就绪。",
      },
      {
        operation: "attachment.text",
        instruction: "另有长段文字时，可新建文本附件或粘贴并保留为文本附件。",
      },
      {
        operation: "attachment.check-before-send",
        instruction: "核对模型能力和实际发送形式，按需打开上下文分析。",
      },
      { operation: "status.send", instruction: "检查草稿后发送。" },
    ],
  },
  {
    id: "transcribe-chat-attachment",
    label: "让文字模型读取截图或录音内容",
    goal: "先把支持转写的附件提取为文本，再用当前智能体处理。",
    steps: [
      {
        operation: "attachment.transcription-settings",
        instruction:
          "打开转写。截图提取文字可选 OCR，录音请选择可处理音频的模型。",
      },
      {
        operation: "attachment.transcribe-file",
        instruction: "在草稿卡片上开始转写并核对提取内容。",
      },
      {
        operation: "attachment.check-before-send",
        instruction: "检查待发送内容中是否有需要的文本。",
      },
    ],
  },
];
