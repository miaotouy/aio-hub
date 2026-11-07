// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolConfig } from "@/presentation/tools";
import { WebDistilleryIcon } from "@aiohub/tool-icons";
import { markRaw } from "vue";
import type { ToolPresentation } from "@/presentation/tools";

export const toolConfig: ToolConfig = {
  name: "网页蒸馏室",
  path: "/web-distillery",
  runMode: "any",
  icon: markRaw(WebDistilleryIcon),
  component: () => import("./WebDistillery.vue"),
  category: ["AI 工具"],
  description: "网页内容的高纯度提炼工具",
  version: "3.1.0",
};

export default { id: "web-distillery", toolConfig } satisfies ToolPresentation;
