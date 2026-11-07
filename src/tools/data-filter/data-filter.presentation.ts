// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolConfig } from "@/presentation/tools";
import { markRaw } from "vue";
import { DataFilterIcon } from "@aiohub/tool-icons";
import type { ToolPresentation } from "@/presentation/tools";

export const toolConfig: ToolConfig = {
  name: "数据筛选工具",
  path: "/data-filter",
  runMode: "any",
  icon: markRaw(DataFilterIcon),
  component: () => import("./DataFilter.vue"),
  description:
    "处理 JSON/YAML 列表和多行纯文本，支持条件筛选与可扩展的按行处理方法",
  category: ["文本处理"],
  version: "1.3.0",
};

export default { id: "data-filter", toolConfig } satisfies ToolPresentation;
