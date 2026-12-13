// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolDefinition } from "../../presentation/tool-definition";

export default {
  id: "llm-chat",
  name: "LLM 对话",
  path: "/llm-chat",
  description:
    "树状分支对话工具，支持智能体管理、附件上传、多会话系统和上下文分析",
  searchAliases: ["聊天", "AI 对话", "AI聊天"],
  category: ["AI 工具"],
  version: "5.6.0",
  manual: {
    keywords: [
      "输入框工具栏",
      "切换会话",
      "消息分支",
      "附件转写",
      "编辑当前",
      "编辑智能体",
      "智能体设置",
      "Agent 参数",
      "思考强度",
      "上下文分析器",
      "树图视图",
      "工具审批",
      "后台任务",
      "聊天设置",
    ],
    documents: [
      "user-guide/tools/llm-chat/index.md",
      "user-guide/tools/llm-chat/agents/editor-guide.md",
      "user-guide/tools/llm-chat/agents/parameters.md",
      "user-guide/tools/llm-chat/sessions.md",
      "user-guide/tools/llm-chat/messages/input-toolbar.md",
      "user-guide/tools/llm-chat/attachments.md",
      "user-guide/tools/llm-chat/export-import.md",
      "user-guide/tools/llm-chat/tool-calling/index.md",
      "user-guide/tools/llm-chat/settings/index.md",
      "user-guide/tools/llm-chat/context-pipeline/analyzer.md",
      "user-guide/tools/llm-chat/sessions/tree-graph.md",
    ],
  },
} satisfies ToolDefinition;
