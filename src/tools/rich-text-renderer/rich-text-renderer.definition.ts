// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolDefinition } from "../../presentation/tool-definition";

export default {
  id: "rich-text-renderer",
  name: "富文本渲染测试",
  path: "/rich-text-renderer-tester",
  description: "测试 Markdown 富文本渲染，支持流式输出模拟",
  category: ["开发工具"],
  version: "3.4.0",
  manual: { documents: ["user-guide/tools/rich-text-renderer.md"] },
} satisfies ToolDefinition;
