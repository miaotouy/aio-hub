// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolConfig } from "@/presentation/tools";
import { markRaw } from "vue";
import { RegexApplierIcon } from "@aiohub/tool-icons";
import type { ToolPresentation } from "@/presentation/tools";

export const toolConfig: ToolConfig = {
  name: "正则批量替换",
  path: "/regex-applier",
  runMode: "any",
  icon: markRaw(RegexApplierIcon),
  component: () => import("./RegexApplier.vue"),
  description: "使用正则表达式批量处理文本或文件",
  category: ["文本处理"],
  version: "1.3.0",
};

export default { id: "regex-applier", toolConfig } satisfies ToolPresentation;
