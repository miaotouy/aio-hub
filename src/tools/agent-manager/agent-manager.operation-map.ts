// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ManualOperationMap } from "../../shared/manual/types";
import { group } from "../../shared/manual/builders";
import { browse, lifecycle, transfer } from "./manual/lobby";
import { editing, extensions, identity, model } from "./manual/editor";
import { knowledge, skills, tools } from "./manual/access";

export default {
  summary:
    "查找和创建智能体，编辑角色、模型、上下文、技能、知识权限及工具调用配置，并完成导入、导出与配置覆盖。",
  operations: [
    group(
      "lobby",
      "智能体大厅",
      "从工具导航打开「智能体大厅」。",
      [browse, lifecycle, transfer],
      {
        kind: "workspace",
        location: { path: "/agent-manager" },
        sources: ["src/tools/agent-manager/AgentManager.vue"],
      }
    ),
    group(
      "editor",
      "智能体编辑器",
      "在「智能体大厅 → 模板库」点击「使用此模板」或「从空白创建」，也可点击已有卡片的「编辑」；在「LLM 对话」点击顶栏智能体头像或名称，再点「编辑当前」。",
      [editing, identity, model, skills, knowledge, tools, extensions],
      {
        kind: "workspace",
        persistence:
          "底部点击「保存修改」保存当前智能体。新建时点击「立即创建」。",
        sources: [
          "src/tools/agent-manager/components/management/EditAgentDialog.vue",
        ],
      }
    ),
  ],
  workflows: [
    {
      id: "create-agent",
      label: "创建并使用一个智能体",
      goal: "填写基本信息、选择模型并开聊。",
      steps: [
        { operation: "browse.create", instruction: "在模板库选择模板或从空白创建。" },
        {
          operation: "identity.basic",
          instruction: "填写必填名称及展示信息。",
        },
        { operation: "model.select", instruction: "选择已启用的聊天模型。" },
        { operation: "identity.presets", instruction: "按需填写角色预设。" },
        { operation: "editing.save", instruction: "保存智能体。" },
        { operation: "browse.chat", instruction: "在卡片点击「开聊」。" },
      ],
    },
    {
      id: "bind-skill",
      label: "让智能体使用技能",
      goal: "为指定智能体开放已安装技能。",
      steps: [
        {
          operation: "browse.edit",
          instruction: "先在技能管理安装并启用所需技能，再编辑目标智能体。",
        },
        {
          operation: "tool-access.enable",
          instruction: "启用工具调用，并在工具列表启用 Skill 系统工具。",
        },
        {
          operation: "skill-access.bind",
          instruction: "切换「技能」页，刷新列表并绑定技能。",
        },
        {
          operation: "skill-access.inject",
          instruction: "设置自动目录或通过预设宏安排位置。",
        },
        { operation: "editing.save", instruction: "保存权限和绑定。" },
      ],
    },
    {
      id: "grant-knowledge",
      label: "授权智能体查阅资料库",
      goal: "授权资料范围并设置后续阅读权限。",
      steps: [
        { operation: "browse.edit", instruction: "编辑需要查阅资料的智能体。" },
        { operation: "knowledge-access.enable", instruction: "开启资料访问。" },
        {
          operation: "knowledge-access.bind",
          instruction: "选择允许检索的资料库。",
        },
        {
          operation: "knowledge-access.scope",
          instruction: "按需开放后续阅读和研究。",
        },
        { operation: "editing.save", instruction: "保存后在对话中使用。" },
      ],
    },
    {
      id: "import-agents",
      label: "导入智能体配置",
      goal: "导入配置并确认本机模型映射。",
      steps: [
        { operation: "transfer.file", instruction: "选择配置文件或资源包。" },
        {
          operation: "transfer.confirm",
          instruction: "检查来源告警、模型映射及世界书选项，确认导入。",
        },
      ],
    },
    {
      id: "export-agents",
      label: "分享智能体与私有资产",
      goal: "选择导出范围，生成可分享的配置和资源包。",
      steps: [
        {
          operation: "transfer.export",
          instruction:
            "选择智能体、格式与资源选项，导出时显示进度，完成后显示输出路径。",
        },
      ],
    },
    {
      id: "resolve-edit-conflict",
      label: "处理编辑内容被其他窗口更新",
      goal: "保留需要的修改并重新加载后合并。",
      steps: [
        {
          operation: "editing.reload",
          instruction: "先保留需合并内容，再确认重新加载最新保存内容。",
        },
        { operation: "editing.save", instruction: "合并修改后重新保存。" },
      ],
    },
  ],
} satisfies ManualOperationMap;
