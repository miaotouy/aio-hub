// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolConfig } from "@/presentation/tools";
import { markRaw } from "vue";
import { LlmInspectorIcon } from "@aiohub/tool-icons";
import type { ToolPresentation } from "@/presentation/tools";

export const toolConfig: ToolConfig = {
  name: "LLM 检查器",
  path: "/llm-inspector",
  icon: markRaw(LlmInspectorIcon),
  component: () => import("./LlmInspector.vue"),
  description: "监听和分析 LLM API 请求，捕获客户端与服务器之间的通信",
  category: ["开发工具", "AI 工具"],
  version: "2.0.1",
};

export default { id: "llm-inspector", toolConfig } satisfies ToolPresentation;
