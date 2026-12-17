// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { action, group } from "../../shared/manual/builders";
import type { ManualOperationMap } from "../../shared/manual/types";
import definition from "./media-generator.definition";

const root = "src/tools/media-generator";
const components = `${root}/components`;
const composables = `${root}/composables`;

const workbench = group(
  "workbench",
  "工作台与生成输入",
  "选择顶部「工作台」。",
  [
    action(
      "workbench.mode",
      "选择创作会话或快速生成",
      "在工作台顶栏选择「创作会话」或「快速生成」。",
      "创作会话将提示词和结果记录在当前会话。「快速生成」把本次请求提交到任务队列，适合单次试验。"
    ),
    action(
      "workbench.model",
      "选择媒体类型与模型",
      "打开输入框下方的模型胶囊，切换「图片」「视频」「语音」或「音乐」，再从对应渠道选择模型。",
      "按媒体类型使用相应的模型和参数。显示「当前类型暂无可用模型」时，通过「前往模型渠道设置」检查渠道是否启用，并确认模型已配置对应的生成能力。",
      {
        sources: [
          `${components}/MediaModelPopover.vue`,
          "src/composables/useSelectableLlmModels.ts",
        ],
      }
    ),
    action(
      "workbench.parameters",
      "调整生成规格",
      "点击输入框下方的「生成规格」，也可展开左侧「参数面板」。",
      "修改所选模型提供的尺寸、时长、音色等参数；实际字段和选项由该模型的配置决定。规格面板可用「恢复默认」重设当前模型的参数。",
      {
        persistence: "模型和参数随当前会话自动保存。",
        sources: [
          `${components}/MediaParameterInputPanel.vue`,
          `${components}/ModelParameterFields.vue`,
          `${composables}/useMediaGenParameterState.ts`,
        ],
      }
    ),
    action(
      "workbench.reference",
      "添加参考素材",
      "点击输入框下方的「参考图」「参考素材」或「参考音频」，也可将文件拖到输入区。",
      "图片模式添加图片，视频模式可添加图片、视频或音频，语音和音乐模式添加音频。素材出现在输入框上方，发送前可移除。",
      {
        condition: "确认当前模型与渠道的生成接口支持所用的参考素材类型。",
        sources: [
          `${components}/MediaGenerationInput.vue`,
          `${composables}/useMediaGenerationManager.ts`,
        ],
      }
    ),
    action(
      "workbench.context",
      "沿用历史上下文或上一轮图片",
      "在创作会话模式中按需开启输入框下方的「上下文」「上一轮图」或「上一轮素材」。",
      "「上下文」在 Chat / Responses 路由带上会话历史。「上一轮图」和「上一轮素材」用于支持参考输入的模型，复用会话中上一轮可用的图片。",
      {
        condition: "开关随媒体类型和当前请求路由显示。",
        persistence: "开关立即作用于当前类型，并尝试保存到所选渠道模型的配置。",
        sources: [
          `${components}/MediaGenerationInput.vue`,
          `${composables}/useMediaGenParameterState.ts`,
          `${root}/utils/contextToggleUi.ts`,
        ],
      }
    ),
    action(
      "workbench.send",
      "提交生成",
      "在输入框描述要生成的图片、视频或音乐，或者输入要合成的语音文本，再点击「发送」或按 Ctrl+Enter。",
      "工作台显示任务状态。结果成功入库后，可从任务、生成历史或「画廊」打开成品。",
      {
        condition: "选定可用生成模型，填好提示词和该模型要求的素材或参数。",
        sources: [
          `${components}/MediaGenerationInput.vue`,
          `${components}/MediaWorkbench.vue`,
          `${root}/services/storeGeneratedMedia.ts`,
        ],
      }
    ),
    action(
      "workbench.history",
      "查看近期生成历史",
      "点击工作台顶栏右侧的「生成历史」图标展开右侧栏，按媒体类型筛选并点击结果。",
      "预览近期生成的图片、视频或音频。要查找较早的作品，可切到顶部「画廊」搜索。",
      { sources: [`${components}/AssetGallery.vue`] }
    ),
  ],
  { sources: [`${components}/MediaWorkbench.vue`] }
);

const workflowApps = group(
  "workflows",
  "ComfyUI 工作流应用",
  "选择顶部「工作流应用」，也可从 ComfyUI 的编辑器列表点「工作流应用」。",
  [
    action(
      "workflows.editor",
      "打开或切回编辑器窗口",
      "点「打开编辑器」并选择连接。要添加本机端口或编辑器网址，先点「管理连接」。",
      "相同连接和网址会回到已打开的画布。可以同时打开多个编辑器，运行位置单独选择。",
      {
        sources: [
          "src/tools/comfyui/ComfyEditorLauncher.vue",
          "src/tools/comfyui/ComfyConnectionDialog.vue",
        ],
      }
    ),
    action(
      "workflows.editor-image",
      "从资产库给编辑器选图",
      "在 ComfyUI 连接列表打开编辑器并启用 AIO 工具栏。选中一个加载图像（LoadImage）节点，点「从资产库选图」，在主窗口选择一张图片。",
      "图片上传到当前编辑器连接并填入原节点。需要生成时，在画布中手动运行。",
      {
        confirmation:
          "局域网和远程连接需核对图片、编辑器及上传地址，再点「确认上传 1 张图片」。",
        sources: ["src/tools/comfyui/ComfyEditorImageDialog.vue"],
      }
    ),
    action(
      "workflows.editor-outputs",
      "收录编辑器生成的图片",
      "先在 ComfyUI 连接列表启用 AIO 工具栏，再回到编辑器运行画布。点「收录输出」，在主窗口选择本页提交的任务。",
      "收录后点「查看画廊」，可按 ComfyUI 来源筛选。任务还在运行时，等完成后点「刷新」。",
      {
        confirmation: "核对服务地址、图片数量和文件名，点「收录到画廊」。",
        sources: ["src/tools/comfyui/ComfyEditorOutputsDialog.vue"],
      }
    ),
    action(
      "workflows.publish",
      "从编辑器发布应用或给旧应用关联画布",
      "在 ComfyUI 连接列表打开编辑器，画布就绪后点同一连接的「启用 AIO 工具栏」。回到编辑器点「发布到 AIO」。",
      "新应用保存可编辑的画布和执行图。执行图与缺少画布的应用一致时，可改选「关联画布」。在「我的应用」中选中已保存画布的应用即可导出画布 JSON。",
      {
        confirmation:
          "在主窗口核对来源和公开输入、输出，填写应用名称后点「确认发布」；给已有应用补画布时点「确认关联」。",
        sources: [
          "src/tools/comfyui/ComfyEditorLauncher.vue",
          "src/tools/comfyui/ComfyPublishDialog.vue",
        ],
      }
    ),
    action(
      "workflows.add",
      "添加工作流应用",
      "在「运行位置」选择来源，从「运行历史」收藏带 APP 配置的记录，或点「导入工作流」选择 JSON 或 PNG。",
      "应用出现在「我的应用」，选中后可调整公开参数。远程导入需要 API 格式 JSON 或带执行图的 PNG。"
    ),
    action(
      "workflows.run",
      "运行应用并取回图片",
      "选择应用和运行位置，填写参数与图片，点击「运行应用」。",
      "成品自动入库。点「用作参考图」可将当前结果带回工作台。已有任务号时可用「重取结果」恢复下载。",
      {
        confirmation:
          "远程运行前核对目标地址、图片数量和可能产生的费用，再点「确认运行」。",
      }
    ),
  ],
  { sources: ["src/tools/comfyui/ComfyWorkspace.vue"] }
);

const tasks = group(
  "tasks",
  "任务列表与失败恢复",
  "选择顶部「任务列表」。",
  [
    action(
      "tasks.find",
      "查找生成任务",
      "按提示词、模型、工作流名称、连接名称或地址搜索，也可按来源、类型和状态筛选。",
      "查看工作台、Agent、工作流应用和编辑器收录记录。"
    ),
    action(
      "tasks.workflow-results",
      "停止等待或重取工作流结果",
      "在工作流应用卡片点「停止等待」。已停止、回收失败或待核对时，点「重取结果」。",
      "停止等待后，服务端可能仍在运行。重取沿用原任务号，从提交时的地址读取结果。",
      {
        condition: "重取需要原服务返回的任务号。",
        sources: [
          `${components}/MediaTaskCard.vue`,
          `${composables}/useComfyTasks.ts`,
        ],
      }
    ),
    action(
      "tasks.error",
      "查看错误详情",
      "在失败任务卡片中点击错误提示。",
      "打开「错误详情」查看完整原因；显示「入库失败」时可查看来源链接和下载或保存错误。",
      {
        condition: "任务状态为失败。",
        sources: [`${components}/MediaTaskCard.vue`],
      }
    ),
    action(
      "tasks.retry-import",
      "重试入库",
      "在显示「入库失败」的任务上点击「重试入库」。",
      "重新获取并保存原任务已返回的媒体；入库成功后可在「画廊」查看。",
      {
        condition: "任务卡片显示「重试入库」，且原结果来源仍可访问。",
        sources: [
          `${components}/MediaTaskCard.vue`,
          `${root}/stores/mediaGenStore.ts`,
        ],
      }
    ),
    action(
      "tasks.regenerate",
      "修改任务输入后重新生成",
      "在任务卡片上点击「重新生成」，再切回顶部「工作台」。",
      "用原任务的提示词、模型、参数和可读取的参考素材填充输入区，替换原有草稿与附件。检查回填内容后点击「发送」提交新任务。",
      {
        condition:
          "任务卡片存在「重新生成」按钮；Agent 任务需有完整的输入记录。",
        sources: [
          `${components}/MediaTaskCard.vue`,
          `${components}/MediaTaskList.vue`,
          `${composables}/useMediaGenRestoreInput.ts`,
        ],
      }
    ),
    action(
      "tasks.cancel",
      "取消未结束的任务",
      "在排队中或生成中的任务卡片选择「取消任务」。",
      "向任务队列提交取消请求，在任务卡片查看更新后的状态。",
      {
        sources: [
          `${components}/MediaTaskCard.vue`,
          `${components}/MediaTaskList.vue`,
        ],
      }
    ),
    action(
      "tasks.cleanup",
      "删除单条任务或清空已结束任务",
      "在卡片点「删除」或「从列表移除」，也可在工具栏点「清空已结束任务」。",
      "清空操作移除全列表中已完成、失败和已取消的任务。Agent 和工作流的后台记录会保留。工作台任务若对应当前会话的一条消息，该消息及其后续分支也会被移除。已入库的成品仍可在画廊中查看。",
      {
        persistence: "点击后直接执行。",
        sources: [
          `${components}/MediaTaskList.vue`,
          `${root}/stores/mediaGenStore.ts`,
          `${composables}/useNodeManager.ts`,
        ],
      }
    ),
  ],
  { sources: [`${components}/MediaTaskList.vue`] }
);

const gallery = group(
  "gallery",
  "画廊与生成资产",
  "选择顶部「画廊」。",
  [
    action(
      "gallery.find",
      "查找和预览成品",
      "用「搜索提示词、模型…」查找作品，或按「图片」「视频」「音频」筛选，再点结果预览。",
      "在相应查看器查看图片或播放音视频。向下滚动可加载更多作品。"
    ),
    action(
      "gallery.parameters",
      "查看生成参数",
      "点击画廊卡片的「查看参数」。也可打开「资产管理器」，选中生成文件，从右键菜单打开「查看生成参数」。",
      "查看现有记录中的原始提示词、模型、参数和修订提示词。",
      {
        sources: [
          `${components}/MediaGallery.vue`,
          `${root}/media-generator.presentation.ts`,
        ],
      }
    ),
    action(
      "gallery.reuse",
      "复用已有结果",
      "在图片卡片点击「添加到参考图」，或在有生成记录的卡片点击「重新生成」。",
      "回到工作台继续编辑。「添加到参考图」加入当前图片；「重新生成」回填可读取的提示词、模型、参数及原参考素材。确认当前输入后手动发送。",
      {
        sources: [
          `${components}/MediaGallery.vue`,
          `${composables}/useMediaGenRestoreInput.ts`,
        ],
      }
    ),
    action(
      "gallery.workflow",
      "发送图片到工作流应用",
      "在图片卡片「更多操作」中选择「发送到工作流应用」，选择应用，有多个图片输入时再选目标字段。",
      "切到「工作流应用」并填入图片，保留同一应用的其他参数，检查后手动运行。",
      {
        condition: "已添加带公开图片输入的应用。",
        sources: [`${components}/WorkflowImagePicker.vue`],
      }
    ),
    action(
      "gallery.download",
      "保存或定位成品文件",
      "打开结果卡片的「更多操作」，选择「下载」或「打开文件所在位置」。",
      "「下载」通过另存为复制成品到选定位置。「打开文件所在位置」在系统文件管理器定位已入库文件。",
      {
        sources: [
          `${components}/MediaGallery.vue`,
          `${components}/MediaResultMoreMenu.vue`,
        ],
      }
    ),
    action(
      "gallery.send-to-chat",
      "把成品添加到聊天草稿",
      "打开卡片的「更多操作」，按需勾选「附带提示词」或「附带参考素材」，再点击「发送到 Chat」。",
      "切换到 LLM 对话，并将结果和所选内容加到输入框。检查聊天草稿后自行发送。",
      { sources: [`${components}/MediaResultMoreMenu.vue`] }
    ),
    action(
      "gallery.remove",
      "从画廊移除",
      "点击卡片上的「从画廊移除」。",
      "解除媒体生成中心对该资产的引用。没有其他引用时，文件一并删除。",
      { confirmation: "在「从画廊移除？」对话框点击「移除」。" }
    ),
  ],
  { sources: [`${components}/MediaGallery.vue`] }
);

const agent = group(
  "agent-models",
  "让智能体生成媒体",
  "选择顶部「Agent 模型」。",
  [
    action(
      "agent.bind",
      "绑定 Agent 可用模型",
      "在目标媒体类型下打开「选择模型…」或「添加模型…」，选取渠道和模型。可在其他模型旁点「设为默认」。",
      "同一类型可添加多个模型，首位是该类型的默认模型，智能体可查询并选用其他已绑定的模型。",
      {
        condition: "先在「渠道与模型」为该媒体类型配置可用模型。",
        persistence: "修改后自动保存，页面提示保存失败时可点「重试保存」。",
      }
    ),
    action(
      "agent.enable",
      "开启角色的媒体生成方法",
      "转到「智能体大厅」编辑目标角色。在「能力与执行 → 工具与方法」打开「工具调用 (Agent)」，展开「媒体生成」，启用本次需要的生成方法。",
      "角色可按自身工具与审批设置调用生成图片、视频、语音或音乐的方法。",
      {
        location: { path: "/agent-manager" },
        persistence: "点击智能体编辑器底部的「保存修改」。",
        sources: [
          "src/tools/agent-manager/components/agent-editor/sections/ToolCallingSection.vue",
          "src/backend/media-generation/tool.ts",
        ],
      }
    ),
    action(
      "agent.request",
      "从聊天提交媒体生成",
      "在「LLM 对话」选择配置过的角色并提出生成要求。出现工具审批时，核对参数后放行。",
      "聊天显示任务反馈，成品成功入库后可从「画廊」或「资产管理器」查看。角色也可用「查询生成任务」查看进度。",
      {
        location: { path: "/llm-chat" },
        condition: "角色已开启对应方法，且「Agent 模型」有相应绑定。",
        sources: ["src/backend/media-generation/tool.ts"],
      }
    ),
  ],
  { sources: [`${components}/AgentIntegrationSettings.vue`] }
);

export default {
  summary:
    "从工作台生成媒体或运行 ComfyUI 工作流应用，在任务列表查看模型生成进度与错误，在画廊预览、导出或复用成品，也可配置智能体生成媒体。",
  operations: [
    group(
      "media",
      "媒体生成中心",
      "从工具导航打开「媒体生成中心」。",
      [workbench, gallery, workflowApps, tasks, agent],
      {
        kind: "workspace",
        location: { path: definition.path },
        sources: [`${root}/views/MediaGeneratorView.vue`],
      }
    ),
  ],
  workflows: [
    {
      id: "generate-media",
      label: "从工作台生成一份媒体",
      goal: "选好渠道与模型，提交请求并打开成品。",
      steps: [
        {
          operation: "workbench.mode",
          instruction: "选择创作会话或快速生成。",
        },
        {
          operation: "workbench.model",
          instruction: "选择目标媒体类型及可用模型。",
        },
        {
          operation: "workbench.parameters",
          instruction: "按需要调整模型提供的生成规格。",
        },
        {
          operation: "workbench.send",
          instruction: "填写输入并提交，等待状态更新。",
        },
        { operation: "gallery.find", instruction: "完成后打开成品预览。" },
      ],
    },
    {
      id: "recover-failed-task",
      label: "定位并恢复生成失败",
      goal: "根据任务错误选择继续入库或编辑输入后提交新任务。",
      steps: [
        {
          operation: "tasks.find",
          instruction: "按模型或提示词定位失败任务。",
        },
        {
          operation: "tasks.error",
          instruction: "点击错误提示，查看错误详情。",
        },
        {
          operation: "tasks.retry-import",
          instruction: "出现入库失败且有重试入口时，尝试保存原任务结果。",
        },
        {
          operation: "tasks.regenerate",
          instruction:
            "若服务端生成失败，按错误修正模型或输入，在工作台再次发送。",
        },
      ],
    },
    {
      id: "reuse-generated-media",
      label: "把已有成品用于下一步",
      goal: "找到作品并带入聊天，或者保存到本机项目。",
      steps: [
        { operation: "gallery.find", instruction: "搜索作品并确认预览结果。" },
        {
          operation: "gallery.send-to-chat",
          instruction:
            "需要继续对话时，将作品和所需的提示词或参考素材加入草稿。",
        },
        {
          operation: "gallery.download",
          instruction: "需要在本机项目使用文件时，选择下载并指定目标位置。",
        },
      ],
    },
    {
      id: "generate-with-agent",
      label: "配置智能体生成媒体",
      goal: "让指定角色用已绑定的模型提交媒体生成请求。",
      steps: [
        { operation: "agent.bind", instruction: "为所需类型选好默认模型。" },
        {
          operation: "agent.enable",
          instruction: "打开目标角色的对应媒体生成方法并保存。",
        },
        {
          operation: "agent.request",
          instruction: "在聊天提出生成要求并查看任务反馈。",
        },
      ],
    },
  ],
} satisfies ManualOperationMap;
