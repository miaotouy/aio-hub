// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { action, field, group } from "../../../shared/manual/builders";

const management = "src/tools/agent-manager/components/management/";
export const browse = group(
  "browse",
  "查找与使用智能体",
  "使用大厅搜索栏和智能体卡片。",
  [
    action(
      "browse.filter",
      "搜索 / 分类筛选",
      "输入搜索词，或选择分类。",
      "按名称、显示名称、描述与分类筛选卡片。",
      { inputs: [field("搜索智能体名称、描述"), field("分类")] }
    ),
    action(
      "browse.chat",
      "开聊",
      "点击智能体卡片「开聊」。",
      "切换当前聊天所用智能体并打开「AI 聊天」。",
      { persistence: "聊天选择由聊天工作区接管。" }
    ),
    action(
      "browse.templates",
      "查看模板更新",
      "点击大厅筛选栏的「模板更新」，或从角色更多菜单打开模板对照。",
      "在「角色指令」展开差异，勾选添加或替换，再点「采纳所选」。要替换全部指令或开局，清空单条选择后点「整组更新…」。也可查看参数、跟随模板、跳过此版或另建新版。",
      {
        kind: "dialog",
        sources: [`${management}AgentPresetUpdatesDialog.vue`, `${management}AgentPresetReview.vue`, `${management}AgentPresetDiff.vue`],
        inputs: [field("当前角色"), field("内置模板"), field("只看差异"), field("保留本版提醒，稍后继续选"), field("角色指令与注入来源"), field("开局与默认选择")],
        persistence: "跟随、跳过和恢复提醒立即保存。单条替换沿用原启停、分组和附件。整组更新会覆盖组内自定义条目。已有提醒可保留，方便分次选。弹窗内可撤销最近一次更新，角色另存后撤销失效。模型、权限和会话保留。另建新版会准备所需技能，在编辑器保存后创建独立角色。",
      }
    ),
    action(
      "browse.create",
      "新建智能体",
      "点击「新建智能体」或切换到「模板库」，选择模板后点「使用此模板」，也可点「从空白创建」。",
      "可按分类、名称、描述或标签查找模板，预览开局、指令和图片。进入编辑器后，检查名称和对话模型，点击「立即创建」。",
      { kind: "dialog", sources: [`${management}AgentTemplateLibrary.vue`, `${management}EditAgentDialog.vue`] }
    ),
    action(
      "browse.edit",
      "编辑智能体",
      "点击卡片上的「编辑」。",
      "加载所选智能体详情并打开编辑器。",
      { kind: "dialog" }
    ),
  ],
  {
    sources: ["src/tools/agent-manager/AgentManager.vue"],
    persistence: "筛选只改变当前列表显示；创建和编辑在编辑器中保存。",
  }
);

export const lifecycle = group(
  "lifecycle",
  "副本、刷新与删除",
  "打开智能体卡片右下角更多操作菜单。",
  [
    action(
      "lifecycle.duplicate",
      "创建副本",
      "选择创建副本。",
      "创建独立智能体副本。",
      { persistence: "直接创建并保存副本。" }
    ),
    action(
      "lifecycle.refresh",
      "从配置文件刷新",
      "选择「从配置文件刷新」。",
      "名称、预设、模型参数和素材说明等外部修改会自动同步。手动刷新会重新读取文件；涉及工具权限等设置时，先核对来源再确认应用。"
    ),
    action(
      "lifecycle.directory",
      "打开配置目录",
      "选择打开目录。",
      "在系统文件管理器中定位智能体配置文件。"
    ),
    action(
      "lifecycle.copy",
      "复制 JSON / YAML 配置",
      "选择「复制为 JSON」或「复制为 YAML」。",
      "把可交换的智能体配置写入剪贴板。",
      { persistence: "写入系统剪贴板。" }
    ),
    action(
      "lifecycle.delete",
      "删除智能体",
      "选择删除。",
      "从列表移除智能体，历史配置和资产保留在本地。",
      {
        confirmation: "在「确认删除」中点击「删除」。",
        persistence: "确认后保存删除状态。",
      }
    ),
    action(
      "lifecycle.upgrade",
      "覆盖智能体配置",
      "选择「覆盖配置升级…」，在弹窗粘贴 JSON/YAML，选择文件或目录，也可拖入文件。",
      "预览来源内容并应用所选覆盖策略。",
      {
        kind: "dialog",
        sources: [`${management}AgentUpgradeDialog.vue`],
        inputs: [
          field("配置来源"),
          field(
            "覆盖策略",
            "深度合并保留当前名称、头像和模型，更新提示词、参数、规则与资产；完全替换采用导入配置并补全默认项，模型留空时沿用当前值，保留身份和使用记录。",
            { options: ["深度合并", "完全替换"] }
          ),
        ],
        confirmation: "检查配置预览和目标智能体，点击「确认覆盖」。",
        persistence: "确认后写入覆盖结果；取消关闭。",
      }
    ),
  ],
  {
    sources: [
      "src/tools/agent-manager/composables/useAgentManagementActions.ts",
      `${management}AgentActionMenuItems.vue`,
    ],
  }
);

export const transfer = group(
  "transfer",
  "导入与导出",
  "打开大厅顶部「导入 / 导出」。",
  [
    action(
      "transfer.file",
      "从文件导入",
      "选择导入文件入口，选择 ZIP、JSON、YAML、YML 或 PNG。",
      "读取配置并打开「导入智能体预检」。",
      { persistence: "预检只准备导入，确认后写入。" }
    ),
    action(
      "transfer.card",
      "导入酒馆角色卡",
      "选择导入酒馆角色卡入口，选择 JSON 或 PNG。",
      "转换角色卡并进入导入预检。",
      { persistence: "确认导入后写入。" }
    ),
    action(
      "transfer.guide",
      "请使用向导导入酒馆角色卡",
      "在「AIO Hub 使用向导」中发送 PNG / JSON 附件、本地绝对路径或文件直链，说明想查看、解包还是导入。添加附件时选择「作为附件添加」。",
      "向导可查看角色描述、开场白、世界书和正则。需要搜索或对照多处设定时，可请向导解包到当前会话工作区，在聊天顶栏点击文件夹图标查看。导入时可改名、跳过世界书或正则。",
      {
        sources: [
          "src/config/agent-presets/agent-config-wizard.ts",
          "src/backend/agents/character-card.ts",
        ],
        confirmation:
          "使用直链时先确认下载地址。解包前确认保存位置。导入前核对角色和模型，确认后在大厅新建角色。",
        persistence:
          "导入时读取原卡，新角色沿用向导的模型。要另选模型或导入 AIO Hub 卡，请在聊天框选择「导入智能体」。",
      }
    ),
    action(
      "transfer.clipboard",
      "从剪贴板导入",
      "选择「从剪贴板导入」。",
      "解析剪贴板中的 JSON/YAML，进入导入预检。",
      { persistence: "确认导入后写入。" }
    ),
    action(
      "transfer.vcpchat",
      "导入 VCPChat 智能体",
      "选择对应导入入口，选择 VCPChat 根目录。",
      "扫描后选择要导入的智能体，再进入预检。",
      {
        sources: [
          `${management}VcpChatAgentImportDialog.vue`,
          `${management}AgentTransferMenu.vue`,
        ],
        persistence: "扫描和选择后仍需确认导入。",
      }
    ),
    action(
      "transfer.confirm",
      "确认导入与模型映射",
      "在「导入智能体预检」查看角色介绍、开局和角色指令，在「资源」按分组预览资产，在「概览」核对模型、世界书和角色配置。",
      "按各角色预检草稿一次导入。重置此角色会还原当前角色的全部选项，取消则丢弃整批修改。",
      {
        kind: "dialog",
        sources: [`${management}ImportAgentDialog.vue`],
        inputs: [
          field(
            "显示名称",
            "可单独改名，角色名与宏保持原值。与本机或同批角色重名时需要更改。"
          ),
          field("工具调用", "带工具配置的角色可开关工具、调整审批模式。"),
          field(
            "用户档案与默认开局",
            "选择本机用户档案；有多个开局时可以指定默认项。"
          ),
          field(
            "使用模型",
            "批量设置只影响独立选择模型的角色。勾选「仅看需确认」后，只处理仍需确认的角色。确认导入时会提交整批。"
          ),
          field(
            "世界书",
            "按需导入随包或内嵌世界书；完全相同的复用，同名内容不同的重命名。"
          ),
        ],
        confirmation: "检查预检结果，点击「确认导入」。",
        persistence: "确认后提交导入；取消关闭预检。",
      }
    ),
    action(
      "transfer.export",
      "导出 / 批量导出",
      "选择「批量导出智能体…」，或从单个卡片菜单导出。",
      "选择智能体与输出方式后导出，界面显示进度，完成后显示输出路径。",
      {
        kind: "dialog",
        sources: [`${management}ExportAgentDialog.vue`],
        inputs: [
          field("智能体选择"),
          field("导出方式", undefined, {
            options: ["ZIP 压缩包", "文件夹", "仅配置文件", "PNG 图片包"],
          }),
          field("文件格式", undefined, { options: ["JSON", "YAML"] }),
          field(
            "包含私有资产文件 / 包含关联世界书",
            "仅配置文件模式下不可选；可将世界书内嵌到配置。"
          ),
          field(
            "预览图",
            "PNG 可用头像或自定义图片；批量 PNG 需要自定义统一封面。"
          ),
          field(
            "批量分目录 / 兼容旧版桌面端",
            "兼容导出将正文和思考各合并为一段。"
          ),
        ],
        persistence:
          "点击「导出」选择输出位置并提交任务，任务受理后可关闭窗口。",
      }
    ),
    action(
      "transfer.worldbooks",
      "打开世界书库",
      "选择「世界书库…」。",
      "打开共享世界书管理弹窗。",
      { kind: "dialog", persistence: "世界书在自己的编辑器中保存。" }
    ),
  ],
  { sources: [`${management}AgentTransferMenu.vue`] }
);
