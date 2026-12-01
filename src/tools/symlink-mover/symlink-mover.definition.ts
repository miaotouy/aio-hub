// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolDefinition } from "../../presentation/tool-definition";

export default {
  id: "symlink-mover",
  name: "符号链接搬家工具",
  path: "/symlink-mover",
  runMode: "main-only",
  description: "支持拖拽的文件批量移动和符号链接创建工具",
  category: ["文件管理"],
  version: "1.2.0",
  manual: { documents: ["user-guide/tools/symlink-mover.md"] },
} satisfies ToolDefinition;
