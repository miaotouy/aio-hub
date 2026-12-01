// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolDefinition } from "../../presentation/tool-definition";

export default {
  id: "translator",
  name: "翻译工作台",
  path: "/translator",
  runMode: "any",
  description: "多预设，多渠道 LLM 并行翻译与结果对比",
  category: ["AI 工具", "文本处理"],
  version: "1.2.0",
} satisfies ToolDefinition;
