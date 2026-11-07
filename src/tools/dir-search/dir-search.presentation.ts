// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolConfig } from "@/presentation/tools";
import { FolderSearch } from "lucide-vue-next";
import { markRaw } from "vue";
import type { ToolPresentation } from "@/presentation/tools";
import type { SettingItem } from "@/types/settings-renderer";

export const settingsSchema: SettingItem[] = [
  {
    id: "ds-display-files",
    label: "结果展示文件数",
    component: "SliderWithInput",
    modelPath: "maxDisplayFiles",
    hint: "Agent 返回结果时最多展示的文件数（0 表示不限制）",
    keywords: "展示 文件数 截断 结果",
    defaultValue: 50,
    props: {
      min: 0,
      max: 500,
    },
  },
  {
    id: "ds-matches-per-file",
    label: "每文件匹配数",
    component: "SliderWithInput",
    modelPath: "maxMatchesPerFile",
    hint: "每个文件中最多展示的匹配行数（0 表示不限制）",
    keywords: "匹配数 截断 行数",
    defaultValue: 20,
    props: {
      min: 0,
      max: 200,
    },
  },
];

export const toolConfig: ToolConfig = {
  name: "目录搜索",
  path: "/dir-search",
  runMode: "any",
  icon: markRaw(FolderSearch),
  description: "在指定目录中搜索文件内容，支持正则、全词匹配和批量替换",
  category: ["文件管理"],
  component: () => import("./DirSearch.vue"),
  version: "1.3.0",
};

export default {
  id: "dir-search",
  toolConfig,
  settingsSchema,
} satisfies ToolPresentation;
