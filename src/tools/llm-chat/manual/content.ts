// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { action, group } from "../../../shared/manual/builders";
import type { ManualWorkflow } from "../../../shared/manual/types";

const chat = "src/tools/llm-chat";
const components = `${chat}/components`;
const input = `${components}/message-input`;
const settings = `${components}/settings/settingsConfig.ts`;
const editor = "src/tools/agent-manager/components/agent-editor/sections";
const profile =
  "src/tools/user-profile-manager/components/user-profile/UserProfileForm.vue";
const worldbook = "src/tools/st-worldbook-manager/components";
const quickAction = `${components}/quick-action`;
const savedAgent = "点击智能体编辑器底部的「保存修改」。";
const savedSettings = "聊天设置自动保存，关闭前可确认保存状态。";

export const chatWorldbook = group(
  "worldbook",
  "世界书条目、关联与触发检查",
  "在对话顶栏打开「聊天设置 → 世界书」，或从当前智能体编辑器进入世界书配置。",
  [
    action(
      "worldbook.manage",
      "创建或导入世界书",
      "在「聊天设置 → 世界书」的「世界书库管理」点击「管理库」。也可打开「ST 世界书管理器」。在库中点击「新建」或「导入」。",
      "添加可供关联的世界书。导入支持世界书 JSON、Lorebook 和含世界书的兼容 PNG 文件。",
      {
        sources: [
          `${worldbook}/WorldbookOverview.vue`,
          `${worldbook}/WorldbookFullManager.vue`,
        ],
      }
    ),
    action(
      "worldbook.entry",
      "添加条目并配置触发关键词",
      "在管理库选择世界书，点击「搜索条目…」旁的加号。选中条目后填写备注、内容和「触发关键词」，每个关键词用回车确认。",
      "启用的「关键词」条目在匹配时注入内容。「永久」条目无需关键词即可进入注入流程。可在「插入策略」设置位置、深度和权重。",
      {
        persistence: "条目修改自动保存。保存失败时可点「重试保存」。",
        sources: [
          `${worldbook}/WorldbookDetail.vue`,
          "src/backend/chat/pipeline/processors/worldbook-processor.ts",
        ],
      }
    ),
    action(
      "worldbook.bind",
      "选择世界书的生效范围",
      "所有对话共用时，在「聊天设置 → 世界书」选择「全局关联世界书」。只用于某个智能体时，打开其编辑器的「知识与记忆 → 世界书」，在「关联世界书」选择。也可在用户档案编辑器关联。",
      "聊天请求合并全局、当前智能体和当前生效档案关联的世界书。仅在管理库中创建或导入后，还需在合适的范围关联。",
      {
        persistence: "聊天设置自动保存。智能体与用户档案分别在各自编辑器保存。",
        sources: [
          settings,
          `${editor}/WorldbookSection.vue`,
          profile,
          "src/backend/chat/execution/single-node-executor.ts",
        ],
      }
    ),
    action(
      "worldbook.scan",
      "调整关键词扫描范围",
      "在「聊天设置 → 世界书」调整「默认扫描深度」或「禁用递归扫描」。要覆盖单个智能体，在其「知识与记忆 → 世界书」展开「世界书高级设置」修改对应选项。",
      "扫描深度控制回看多少条消息。开启「禁用递归扫描」后，已经触发的条目正文不会继续触发其他条目。智能体有配置时优先使用其配置。",
      {
        persistence: "聊天设置自动保存。智能体选项通过「保存修改」应用。",
        sources: [
          settings,
          `${editor}/WorldbookSection.vue`,
          "src/backend/chat/pipeline/processors/worldbook-processor.ts",
        ],
      }
    ),
    action(
      "worldbook.inspect",
      "确认条目是否注入",
      "在当前对话准备带关键词的草稿，打开输入框工具栏的「分析当前上下文」。在「结构化视图」展开「激活的世界书条目」。",
      "核对条目、匹配词和插入位置。没有找到时，先查关联范围、条目是否启用、扫描深度和关键词；必要时再检查次要关键词与触发概率。",
      {
        sources: [
          `${components}/context-analyzer/StructuredView.vue`,
          "src/backend/chat/pipeline/processors/worldbook-processor.ts",
        ],
      }
    ),
  ],
  { sources: [settings] }
);

export const chatMacros = group(
  "macro-variables",
  "宏、会话变量与历史快照",
  "在对话输入框插入宏，或打开智能体编辑器配置会话变量。",
  [
    action(
      "macro.insert",
      "从输入框选择宏",
      "将光标移到要插入的位置，点击输入框工具栏的「添加宏变量」。未固定时打开三点「更多工具」。搜索宏，查看示例并点选。",
      "将示例或宏表达式插入草稿。带参数的宏按示例填写参数；选中文字时会替换选中的部分。",
      {
        sources: [
          `${input}/MacroInputPanel.vue`,
          "src/tools/agent-manager/components/selectors/MacroSelector.vue",
          `${chat}/stores/messageInputStore.ts`,
        ],
      }
    ),
    action(
      "macro.parsing",
      "控制输入草稿是否展开宏",
      "打开输入框工具栏齿轮「输入设置」，找到「启用输入宏解析」。",
      "开启后，发送时会解析草稿里的宏。需要把宏表达式原样发给模型时可关闭。",
      {
        sources: [
          `${input}/toolbar/InputSettingsPanel.vue`,
          "src/backend/chat/message-input.ts",
        ],
      }
    ),
    action(
      "macro.inspect",
      "预览宏展开结果",
      "保留带宏的草稿，打开「分析当前上下文 → 宏调试」，展开「宏替换结果对比」。再在「结构化视图」或「请求预览」检查待发送内容。",
      "查宏名、参数与预览值。宏依赖当前智能体、档案或会话时，先切到目标对话再检查。",
      {
        sources: [
          `${components}/context-analyzer/MacroDebugView.vue`,
          "src/backend/chat/context-runtime.ts",
        ],
      }
    ),
    action(
      "variables.define",
      "定义会话变量",
      "在当前智能体编辑器打开「场景状态 → 会话变量」，启用「会话变量系统」，点「添加变量」或「添加分组」。",
      "定义变量路径、初始值和可选的数值上下限。使用「JSON 编辑」时先点「应用更改」，再保存智能体配置。",
      {
        persistence: savedAgent,
        sources: [
          `${editor}/SessionVariableSection.vue`,
          `${editor}/VariableTreeEditor.vue`,
        ],
      }
    ),
    action(
      "variables.use",
      "在提示词中引用变量并引导更新",
      '打开编辑器的「角色 → 提示词与开场」，按需写入变量引用与更新规则。例如用 `$[hp]` 引用生命值，并让智能体需要扣 10 点时输出 `<svar name="hp" op="-" value="10" />`。',
      "上下文处理使用当前分支的变量状态。变量更新会应用已定义的数值上下限。",
      {
        condition: "已开启会话变量，且上下文管道启用了变量处理器。",
        persistence: savedAgent,
        sources: [
          `${editor}/SessionVariableSection.vue`,
          "src/backend/chat/pipeline/processors/variable-processor.ts",
        ],
      }
    ),
    action(
      "variables.inspect",
      "查看当前值与消息变量快照",
      "预览请求时看「上下文分析器 → 变量状态」。查看某条已记录的变更时，在该消息的工具栏或「更多消息操作」选「查看会话变量状态」。",
      "分析器在有可用快照时显示变量值。带快照的消息详情可按路径搜索，查看旧值、新值，也可筛选「仅显示发生变更的变量」。",
      {
        sources: [
          `${components}/context-analyzer/VariablesView.vue`,
          `${components}/message/MessageMenubar.vue`,
          `${components}/message/MessageVariableSnapshotDialog.vue`,
        ],
      }
    ),
  ],
  { sources: [`${input}/MessageInputToolbar.vue`] }
);

export const chatQuickActions = group(
  "quick-actions",
  "快捷操作模板、关联与执行",
  "打开输入框工具栏的「更多工具 → 管理快捷操作…」。也可从「聊天设置 → 快捷操作」打开库管理。",
  [
    action(
      "quick-actions.create",
      "创建快捷操作组与模板",
      "点击「新建组」，然后在「操作列表」点加号。填写操作名称与「模板内容」，按需用「插入宏」选择表达式。",
      "`{{input}}` 代表选中的文字，无选区时代表整个草稿。可使用「文本后处理」逐行做正则替换、加前缀或后缀。",
      {
        persistence:
          "编辑自动保存，也可点「手动保存」。保存失败时保留草稿并可「重试保存」。遇到多窗口冲突，先复制草稿再确认「重新加载」。",
        sources: [
          `${quickAction}/QuickActionFullManager.vue`,
          `${quickAction}/QuickActionDetail.vue`,
          `${chat}/stores/messageInputStore.ts`,
        ],
      }
    ),
    action(
      "quick-actions.bind",
      "让操作组显示在目标对话",
      "按使用范围关联：在「聊天设置 → 快捷操作」选择「全局关联快捷操作」，在智能体编辑器的「交互与呈现 → 输入与操作」选择快捷操作组，或在用户档案编辑器的「快捷操作」中关联。",
      "输入框聚合三处关联，同一组只显示一次。操作仍需开启「在组内显示」。新建了组但看不到按钮时，检查当前对话的智能体、用户档案和关联。",
      {
        persistence: `${savedSettings} 智能体与用户档案在各自编辑器保存。`,
        sources: [
          settings,
          `${editor}/InputActionSection.vue`,
          profile,
          `${chat}/composables/input/useActiveQuickActionSets.ts`,
        ],
      }
    ),
    action(
      "quick-actions.run",
      "使用模板改写草稿或直接发送",
      "在当前对话为模板准备草稿，按需要选中文字，再点击工具栏上方的快捷操作按钮。",
      "模板处理结果会替换选区或整个草稿。「自动发送」已开启时会紧接着发起请求，想先检查输出时可在操作编辑器关闭它。",
      {
        sources: [
          `${input}/toolbar/QuickActionsBar.vue`,
          `${quickAction}/QuickActionDetail.vue`,
          `${chat}/stores/messageInputStore.ts`,
        ],
      }
    ),
    action(
      "quick-actions.transfer",
      "导入、导出或删除操作组",
      "在管理器点「导入」选择 JSON，或将 JSON 拖到导入区。导出一组时选中该组再点「导出」。批量导出或删除时进入「批量管理」，勾选目标组后操作。",
      "导入会添加组，使用前还需关联。单组导出为 JSON，批量导出为 ZIP，恢复时可解压后导入其中的 JSON。",
      {
        confirmation: "删除操作组需确认，引用该组的对话会失去这组按钮。",
        sources: [
          `${quickAction}/QuickActionFullManager.vue`,
          `${chat}/services/quickActionExportService.ts`,
        ],
      }
    ),
  ],
  {
    sources: [
      `${input}/toolbar/ToolbarMoreMenu.vue`,
      `${quickAction}/QuickActionFullManager.vue`,
    ],
  }
);

export const chatKnowledge = group(
  "chat-knowledge",
  "聊天中的 Knowledge 资料库与思绪",
  "用 Knowledge 查询已有资料文档。需要召回或维护跨对话记忆时，在智能体编辑器绑定思绪集。",
  [
    action(
      "chat-knowledge.grant",
      "授权 Knowledge 资料库",
      "在目标智能体的编辑器打开「知识与记忆 → 资料访问」，开启「资料库 (Knowledge)」，用「添加资料库」授权。按需开启继续读文档或研究任务权限。",
      "资料库进入该智能体的授权范围。授权完成后，可以手动引用，或让智能体按已开放的工具权限自行检索。",
      {
        persistence: savedAgent,
        sources: [`${editor}/KnowledgeLibrarySection.vue`],
      }
    ),
    action(
      "chat-knowledge.reference",
      "为本轮手动引用资料库",
      "打开输入框工具栏「引用 Knowledge 资料库」，从当前智能体已授权的列表选库。可在草稿上方移除已选项。需要多轮查证时，在选库后切换「研究任务」。",
      "选中的库随本轮消息保存。发送后先查所选资料库，再把结果交给智能体回答。普通消息不会因已授权而自动查库。",
      {
        condition:
          "已选智能体，库可用且至少一种索引已就绪。研究任务需要额外授权。",
        sources: [
          `${input}/KnowledgeReferencePanel.vue`,
          `${input}/KnowledgeReferenceChips.vue`,
          "src/backend/chat/execution/explicit-knowledge-reference.ts",
        ],
      }
    ),
    action(
      "chat-knowledge.inspect",
      "核对来源与处理引用失败",
      "展开消息中的检索工具事件，核对来源和片段。发送被拦截时按提示检查授权、资料库状态与索引进度，或移除失效引用后继续。",
      "可以核对实际检索到的来源。解决索引或授权问题后，再提交引用请求。",
      {
        sources: [
          `${components}/message/MessageKnowledgeReference.vue`,
          "src/backend/chat/execution/explicit-knowledge-reference.ts",
          "src/backend/knowledge/application.ts",
        ],
      }
    ),
    action(
      "chat-knowledge.agent-tools",
      "让智能体主动检索已授权资料",
      "在智能体的「能力与执行 → 工具与方法」开启工具调用并展开「资料库」，按需启用方法。需要模型知道有哪些库时，可在预设放入 `{{knowledge_list}}`。",
      "智能体可按授权查看目录、搜索并继续读取文档。目录宏只展开可用库信息，实际检索会显示工具事件。",
      {
        condition: "已授权资料库。继续读取文档需单独开启对应权限。",
        persistence: savedAgent,
        sources: [
          `${editor}/ToolCallingSection.vue`,
          `${chat}/macro-engine/macros/knowledge.ts`,
          "src/backend/tools/knowledge.ts",
        ],
      }
    ),
    action(
      "chat-knowledge.recall-bind",
      "绑定思绪集并设置召回注入",
      "在智能体编辑器打开「知识与记忆 → 思绪与记忆」，启用「思绪 (Recall)」并添加集合。按需在「提示词与开场」放入 `{{recall}}`，或在「召回与注入」开启「保底注入」并选择位置。",
      "按角色绑定和召回配置把记忆放入上下文。「召回能力预览」可检查当前集合与预设。查默认向量模型时，从对话顶栏打开「聊天设置 → 思绪设置」，可点「前往思绪配置」。",
      {
        persistence: savedAgent,
        sources: [
          `${editor}/RecallSection.vue`,
          `${components}/settings/KbEmbeddingInfo.vue`,
          "src/backend/recall/pipeline-runtime.ts",
        ],
      }
    ),
    action(
      "chat-knowledge.recall-tools",
      "让智能体主动搜索或维护思绪",
      "绑定集合后，在目标智能体的「能力与执行 → 工具与方法」开启「思绪」及所需方法，并按需要设置审批。",
      "智能体可在已绑定且启用的集合内搜索、读取、记录或更新条目。写入涉及多个集合时应指定目标，语义检索还需相应向量配置。",
      {
        persistence: savedAgent,
        sources: [
          `${editor}/ToolCallingSection.vue`,
          `${editor}/RecallSection.vue`,
        ],
      }
    ),
  ],
  { sources: [`${input}/KnowledgeReferencePanel.vue`] }
);

export const chatContentWorkflows: ManualWorkflow[] = [
  {
    id: "check-worldbook-trigger",
    label: "用一条草稿验证世界书触发",
    goal: "核对一条背景设定在目标智能体的请求中是否出现。",
    steps: [
      {
        operation: "worldbook.entry",
        instruction: "创建或选中条目，填写有辨识度的关键词，保持条目启用。",
      },
      {
        operation: "worldbook.bind",
        instruction: "将世界书关联到目标智能体或所需范围，再回到对应对话。",
      },
      {
        operation: "worldbook.inspect",
        instruction: "在草稿里使用关键词，打开结构化视图，核对条目和位置。",
      },
    ],
  },
  {
    id: "track-chat-variable",
    label: "在对话中追踪一个会话变量",
    goal: "从角色定义初值，检查新的对话如何读取和更新该值。",
    steps: [
      {
        operation: "variables.define",
        instruction: "开启变量系统，定义一个数值变量及初始值。",
      },
      {
        operation: "variables.use",
        instruction:
          "在提示词中加入引用和更新规则后保存，用该智能体在对话中触发一次变量更新。",
      },
      {
        operation: "variables.inspect",
        instruction: "核对上下文中的当前值和含变更的消息快照。",
      },
    ],
  },
  {
    id: "build-chat-quick-action",
    label: "做一个可先检查的草稿模板",
    goal: "为常用提示建一个按钮，先在输入框查看产出再发送。",
    steps: [
      {
        operation: "quick-actions.create",
        instruction:
          "添加操作，在模板中填入指令和 `{{input}}`，开启「在组内显示」，关闭「自动发送」。",
      },
      {
        operation: "quick-actions.bind",
        instruction: "为当前智能体或聊天全局关联此组。",
      },
      {
        operation: "quick-actions.run",
        instruction: "输入样例并点按钮，核对草稿替换结果后自行发送。",
      },
    ],
  },
  {
    id: "ask-with-knowledge-library",
    label: "带指定资料库提问并核对来源",
    goal: "让当前智能体用指定文档库回答这一轮请求。",
    steps: [
      {
        operation: "chat-knowledge.grant",
        instruction:
          "为当前智能体添加权限。如果列表为空，先在知识资料库导入文档并等待索引。",
      },
      {
        operation: "chat-knowledge.reference",
        instruction: "在输入框选库，确认草稿上方的引用，再发送问题。",
      },
      {
        operation: "chat-knowledge.inspect",
        instruction: "展开检索工具事件，检查回答使用的来源和片段。",
      },
    ],
  },
];
