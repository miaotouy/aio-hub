// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolDefinition } from "@/presentation/tool-definition";

export default {
  id: "interactive-guide",
  name: "交互指南",
  path: "/interactive-guide",
  description: "快速开始、模型接入教程，编写和分享可跳转的本地指南",
  category: ["AI 工具", "文本处理"],
  version: "1.0.0",
  manual: { documents: ["user-guide/tools/interactive-guide.md"] },
} satisfies ToolDefinition;
