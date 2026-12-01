// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolDefinition } from "../../presentation/tool-definition";

export default {
  id: "text-diff",
  name: "文本差异对比",
  path: "/text-diff",
  runMode: "any",
  description: "对比文本文件的差异",
  category: ["文本处理"],
  version: "1.0.3",
  manual: { documents: ["user-guide/tools/text-diff.md"] },
} satisfies ToolDefinition;
