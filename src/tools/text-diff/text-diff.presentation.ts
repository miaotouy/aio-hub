// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolConfig } from "@/presentation/tools";
import { markRaw } from "vue";
import { TextDiffIcon } from "@aiohub/tool-icons";
import type { ToolPresentation } from "@/presentation/tools";

export const toolConfig: ToolConfig = {
  name: "文本差异对比",
  path: "/text-diff",
  runMode: "any",
  icon: markRaw(TextDiffIcon),
  component: () => import("./TextDiff.vue"),
  description: "对比文本文件的差异",
  category: ["文本处理"],
  version: "1.0.3",
};

export default { id: "text-diff", toolConfig } satisfies ToolPresentation;
