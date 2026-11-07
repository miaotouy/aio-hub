// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolConfig } from "@/presentation/tools";
import { markRaw } from "vue";
import { ContentDeduplicatorIcon } from "@aiohub/tool-icons";
import type { ToolPresentation } from "@/presentation/tools";

export const toolConfig: ToolConfig = {
  name: "内容查重",
  path: "/content-deduplicator",
  runMode: "any",
  icon: markRaw(ContentDeduplicatorIcon),
  component: () => import("./ContentDeduplicator.vue"),
  description: "扫描目录中的重复文本文件，支持多种匹配模式和预设",
  category: ["文件管理"],
  version: "1.0.1",
};

export default {
  id: "content-deduplicator",
  toolConfig,
} satisfies ToolPresentation;
