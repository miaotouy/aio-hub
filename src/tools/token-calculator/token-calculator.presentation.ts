// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolConfig } from "@/presentation/tools";
import { markRaw } from "vue";
import { TokenCalculatorIcon } from "@aiohub/tool-icons";
import type { ToolPresentation } from "@/presentation/tools";

export const toolConfig: ToolConfig = {
  name: "Token 计算器",
  path: "/token-calculator",
  runMode: "any",
  icon: markRaw(TokenCalculatorIcon),
  component: () => import("./TokenCalculator.vue"),
  description: "计算文本的 Token 数量，支持多种 LLM 分词器",
  category: ["开发工具", "AI 工具"],
  version: "3.2.0",
};

export default {
  id: "token-calculator",
  toolConfig,
} satisfies ToolPresentation;
