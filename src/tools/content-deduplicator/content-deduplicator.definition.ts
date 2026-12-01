// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolDefinition } from "../../presentation/tool-definition";

export default {
  id: "content-deduplicator",
  name: "内容查重",
  path: "/content-deduplicator",
  runMode: "any",
  description: "扫描目录中的重复文本文件，支持多种匹配模式和预设",
  category: ["文件管理"],
  version: "1.0.1",
  manual: { documents: ["user-guide/tools/content-deduplicator.md"] },
} satisfies ToolDefinition;
