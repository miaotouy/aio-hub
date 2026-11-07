// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolConfig } from "@/presentation/tools";
import { markRaw } from "vue";
import { RichTextRendererIcon } from "@aiohub/tool-icons";
import type { ToolPresentation } from "@/presentation/tools";

export const toolConfig: ToolConfig = {
  name: "富文本渲染测试",
  path: "/rich-text-renderer-tester",
  icon: markRaw(RichTextRendererIcon),
  component: () => import("./components/RichTextRendererTester.vue"),
  description: "测试 Markdown 富文本渲染，支持流式输出模拟",
  category: ["开发工具"],
  version: "3.4.0",
};

export default {
  id: "rich-text-renderer",
  toolConfig,
} satisfies ToolPresentation;
