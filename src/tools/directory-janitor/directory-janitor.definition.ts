// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolDefinition } from "../../presentation/tool-definition";

export default {
  id: "directory-janitor",
  name: "目录清洁工具",
  path: "/directory-janitor",
  runMode: "any",
  description: "智能清理过时的缓存和存档，支持按规则、日期和大小过滤",
  category: ["文件管理"],
  version: "1.0.1",
  manual: { documents: ["user-guide/tools/directory-janitor.md"] },
} satisfies ToolDefinition;
