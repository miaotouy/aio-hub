// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolDefinition } from "../../presentation/tool-definition";

export default {
  id: "translator",
  name: "翻译工作台",
  path: "/translator",
  runMode: "any",
  description: "多渠道文本翻译对比，批量翻译 TXT、Markdown 和字幕文件",
  category: ["AI 工具", "文本处理"],
  version: "1.2.0",
} satisfies ToolDefinition;
