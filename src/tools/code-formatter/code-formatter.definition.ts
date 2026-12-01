// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolDefinition } from "../../presentation/tool-definition";

export default {
  id: "code-formatter",
  name: "代码格式化",
  runMode: "any",
  path: "/code-formatter",
  description: "格式化各种编程语言代码",
  category: ["文本处理"],
  version: "1.0.1",
  manual: { documents: ["user-guide/tools/code-formatter.md"] },
} satisfies ToolDefinition;
