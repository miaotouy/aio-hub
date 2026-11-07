// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolConfig } from "@/presentation/tools";
import { markRaw } from "vue";
import { CodeFormatterIcon } from "@aiohub/tool-icons";
import type { ToolPresentation } from "@/presentation/tools";

export const toolConfig: ToolConfig = {
  name: "代码格式化",
  runMode: "any",
  path: "/code-formatter",
  icon: markRaw(CodeFormatterIcon),
  component: () => import("./CodeFormatter.vue"),
  description: "格式化各种编程语言代码",
  category: ["文本处理"],
  version: "1.0.1",
};

export default { id: "code-formatter", toolConfig } satisfies ToolPresentation;
