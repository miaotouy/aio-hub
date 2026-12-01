// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolDefinition } from "../../presentation/tool-definition";

export default {
  id: "web-distillery",
  name: "网页蒸馏室",
  path: "/web-distillery",
  runMode: "any",
  category: ["AI 工具"],
  description: "网页内容的高纯度提炼工具",
  version: "3.1.0",
  manual: { documents: ["user-guide/tools/web-distillery.md"] },
} satisfies ToolDefinition;
