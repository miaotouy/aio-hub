// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolDefinition } from "../../presentation/tool-definition";

export default {
  id: "llm-chat",
  name: "LLM 对话",
  path: "/llm-chat",
  description:
    "树状分支对话工具，支持智能体管理、附件上传、多会话系统和上下文分析",
  category: ["AI 工具"],
  version: "5.6.0",
  manual: { documents: ["user-guide/tools/llm-chat/index.md"] },
} satisfies ToolDefinition;
