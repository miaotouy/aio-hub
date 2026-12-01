// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolDefinition } from "../../presentation/tool-definition";

export default {
  id: "regex-applier",
  name: "正则批量替换",
  path: "/regex-applier",
  runMode: "any",
  description: "使用正则表达式批量处理文本或文件",
  category: ["文本处理"],
  version: "1.3.0",
  manual: { documents: ["user-guide/tools/regex-applier.md"] },
} satisfies ToolDefinition;
