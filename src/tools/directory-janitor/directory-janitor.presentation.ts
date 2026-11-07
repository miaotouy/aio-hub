// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolConfig } from "@/presentation/tools";
import { markRaw } from "vue";
import { DirectoryJanitorIcon } from "@aiohub/tool-icons";
import type { ToolPresentation } from "@/presentation/tools";

export const toolConfig: ToolConfig = {
  name: "目录清洁工具",
  path: "/directory-janitor",
  runMode: "any",
  icon: markRaw(DirectoryJanitorIcon),
  component: () => import("./DirectoryJanitor.vue"),
  description: "智能清理过时的缓存和存档，支持按规则、日期和大小过滤",
  category: ["文件管理"],
  version: "1.0.1",
};

export default {
  id: "directory-janitor",
  toolConfig,
} satisfies ToolPresentation;
