// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { action, field, group } from "../../../shared/manual/builders";
const section = (name: string) =>
  `src/tools/agent-manager/components/agent-editor/sections/${name}.vue`;

export const skills = group(
  "skill-access",
  "技能绑定与维护权限",
  "在编辑器选择「能力与执行 → 技能」。",
  [
    action(
      "skill-access.refresh",
      "刷新可选技能",
      "点击可选技能右侧「刷新」。",
      "加载当前已启用的技能目录。",
      { persistence: "更新候选列表。" }
    ),
    action(
      "skill-access.bind",
      "绑定 / 取消绑定技能",
      "切换目标技能右侧绑定开关。",
      "明确选择该智能体可以使用的技能；当前不可用的旧绑定可点击「移除」。",
      {
        condition:
          "先在技能管理安装并启用技能。要在聊天中使用已绑定技能，按页面提示启用工具调用和所需的 Skill 方法。",
      }
    ),
    action(
      "skill-access.approval",
      "读取说明免审批",
      "绑定技能后勾选「读取说明免审批」。",
      "规则自动模式下允许免审批读取该技能说明；脚本与其他维护操作仍遵循自己的调用规则。",
      { condition: "技能当前可用且已绑定。" }
    ),
    action(
      "skill-access.inject",
      "指定技能目录位置",
      "在角色预设中放置 {{skill_list}}。",
      "已绑定的可用技能默认列在对话历史前，放置宏后改在该位置列出。"
    ),
    action(
      "skill-access.maintain",
      "允许创建 / 修改共享技能",
      "在「维护共享技能」中设置「允许创建」「允许修改已绑定技能」。",
      "开放相应维护能力；共享内容影响使用该技能的智能体。手动和规则自动模式下，创建和修改时逐次确认。"
    ),
    action(
      "skill-access.legacy",
      "复核旧技能权限",
      "遇到旧技能权限提示时，检查绑定列表，再点击「确认已复核」。",
      "完成迁移后的权限复核。",
      { condition: "显示旧技能权限复核提示。" }
    ),
  ],
  { sources: [section("SkillSection")] }
);

export const knowledge = group(
  "knowledge-access",
  "知识资料访问权限",
  "在编辑器选择「知识与记忆 → 资料访问」。",
  [
    action(
      "knowledge-access.enable",
      "启用资料访问",
      "打开「资料库 (Knowledge)」开关。",
      "显示该智能体的资料访问选项和已授权资料库。"
    ),
    action(
      "knowledge-access.bind",
      "添加资料库授权",
      "点击「添加资料库」，搜索并选择资料库。",
      "把选定资料库加入授权范围。",
      {
        condition: "已启用资料访问，且存在可选资料库。",
        inputs: [field("搜索资料库")],
      }
    ),
    action(
      "knowledge-access.revoke",
      "撤销资料库授权",
      "点击授权行右侧「撤销授权」。",
      "从当前智能体的授权列表移除该库，资料本身保留。",
      { condition: "已有资料库授权。" }
    ),
    action(
      "knowledge-access.scope",
      "设置检索与阅读范围",
      "设置「允许省略资料库范围」「允许继续读取文档」「允许高成本研究任务」。",
      "控制检索默认范围及后续阅读、研究权限；在预设中放置 {{knowledge_list}} 可列出授权目录。",
      {
        condition: "已启用资料访问。",
        inputs: [
          field("允许省略资料库范围", "省略范围时仍遵循当前智能体授权。"),
          field("允许继续读取文档"),
          field("允许高成本研究任务"),
        ],
      }
    ),
  ],
  { sources: [section("KnowledgeLibrarySection")] }
);

export const tools = group(
  "tool-access",
  "工具调用与审批",
  "在「能力与执行」中选择「工具与方法」「投递与编排」或「审批与限制」。",
  [
    action(
      "tool-access.enable",
      "启用 AIO 工具调用",
      "在「工具与方法」打开「AIO 工具调用」。",
      "启用当前角色已选的工具和方法。关闭时仍可预配。"
    ),
    action(
      "tool-access.execution",
      "设置工具投递与编排",
      "在「投递与编排」选择工具投递方式。「原生函数」组可设置 JS 工具编排和合并搜索。「对话历史」组可开启会话历史回读。「VCP 文本」组可设置角色转换。开启 AIO 工具调用后，文本投递会自动补齐工具说明，也可在预设中用工具宏指定位置和范围。",
      "使用原生投递且已加载支持编排的 AIO 方法时，模型可用 JS 串联这些方法。",
      {
        inputs: [
          field("工具投递"),
          field("原生函数 / JS 工具编排 / 合并搜索"),
          field(
            "对话历史 / 会话历史回读",
            "默认关闭。开启后，模型可按关键词查找当前会话各分支的历史发言，核对压缩前的原话和前后文。提及其他会话时，模型可在本轮查阅所选分支。"
          ),
          field("VCP 文本 / 角色转换"),
        ],
        sources: [section("DeliverySection")],
      }
    ),
    action(
      "tool-access.limits",
      "设置执行限制",
      "在「审批与限制」填写最大迭代、默认超时和请求最小间隔，再选择起算点。",
      "最大迭代按每次回复的工具调用轮数计算。工具专属时限优先；进程与会话 Shell 使用本次调用的超时参数。",
      {
        inputs: [
          field("最大迭代"),
          field("默认超时（毫秒）"),
          field("请求最小间隔（秒）", "0 表示不限速。"),
          field("间隔起算点", undefined, {
            options: ["请求开始", "流结束"],
          }),
        ],
      }
    ),
    action(
      "tool-access.methods",
      "选择工具与方法",
      "按来源筛选或搜索，选中工具后调整方法开关与放行。选择「功能联动」查看由当前设置带来的工具，点击条目旁的设置链接可调整对应功能。「工具默认值」适用于尚未单独设置的普通工具。",
      "控制该智能体可调用的工具、方法及覆盖配置。",
      {
        sources: [section("ToolCallingItem"), section("ToolCallingSection")],
        inputs: [
          field("工具开关 / 方法开关"),
          field("自动批准"),
          field("继承全局 / 工具配置"),
          field("名称、说明与示例覆盖"),
          field("展示方式（工具与方法可分别设置）"),
        ],
      }
    ),
    action(
      "tool-access.environment",
      "为 Shell 添加 rg 等命令",
      "打开全局「设置 → 运行环境」，在「追加 PATH 目录」添加 rg 所在文件夹，点击「保存并测试环境」。",
      "查看 ripgrep (rg) 一栏确认解析到的程序路径。已运行的会话 Shell 需要重新启动才能使用新环境。",
      {
        sources: [
          "src/views/Settings/environment/ProcessEnvironmentSettings.vue",
        ],
      }
    ),
    action(
      "tool-access.refresh",
      "刷新工具目录",
      "工具目录连接失败时点击「重试」。",
      "重新读取当前可用工具；检查不可用绑定并按需停用。",
      { persistence: "重试刷新目录；绑定变更随智能体保存。" }
    ),
    action(
      "tool-access.approval",
      "配置 AI 自动审批",
      "进入「能力与执行 → 审批与限制」，开启 AI 自动审批并调整策略。选择「规则自动」时生效。",
      "按审批引擎配置策略；点击「审批模型（全局）」打开弹窗，独立保存共用模型。",
      {
        inputs: [
          field("仲裁策略模式"),
          field("自动放行风险上限 / 风险自动拒绝下限"),
          field("意图一致性最低要求 / 裁决置信度最低要求"),
          field("外部来源安全防线"),
        ],
        condition: "按页面提示配置用于审批的模型。",
        persistence:
          "当前智能体策略随智能体保存；全局审批模型配置在独立弹窗保存，成功后立即生效。",
      }
    ),
  ],
  {
    sources: [
      section("ToolCallingSection"),
      section("ExecutionSection"),
      "src/tools/tool-calling/components/ApprovalSettingsDialog.vue",
    ],
  }
);
