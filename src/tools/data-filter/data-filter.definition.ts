// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolDefinition } from "../../presentation/tool-definition";

export default {
  id: "data-filter",
  name: "数据筛选工具",
  path: "/data-filter",
  runMode: "any",
  description:
    "处理 JSON/YAML 列表和多行纯文本，支持条件筛选与可扩展的按行处理方法",
  category: ["文本处理"],
  version: "1.3.0",
  manual: { documents: ["user-guide/tools/data-filter.md"] },
} satisfies ToolDefinition;
