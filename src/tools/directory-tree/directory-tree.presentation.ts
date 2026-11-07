// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolConfig } from "@/presentation/tools";
import { markRaw } from "vue";
import { DirectoryTreeIcon } from "@aiohub/tool-icons";
import type { ToolPresentation } from "@/presentation/tools";
import type { SettingItem } from "@/types/settings-renderer";

export const settingsSchema: SettingItem[] = [
  {
    id: "dt-show-files",
    label: "显示文件",
    component: "ElSwitch",
    modelPath: "showFiles",
    hint: "是否在树中显示文件",
    keywords: "显示 文件",
    defaultValue: true,
  },
  {
    id: "dt-show-hidden",
    label: "显示隐藏项目",
    component: "ElSwitch",
    modelPath: "showHidden",
    hint: "是否显示隐藏文件和目录",
    keywords: "隐藏 隐藏文件",
    defaultValue: false,
  },
  {
    id: "dt-max-depth",
    label: "最大深度",
    component: "ElInputNumber",
    modelPath: "maxDepth",
    hint: "目录树的最大深度（0 表示无限制）",
    keywords: "深度 层级",
    defaultValue: 5,
    props: {
      min: 0,
      max: 20,
    },
  },
  {
    id: "dt-filter-mode",
    label: "过滤模式",
    component: "ElSelect",
    modelPath: "filterMode",
    hint: "选择过滤规则的应用方式",
    keywords: "过滤 规则 gitignore",
    defaultValue: "none",
    options: [
      { label: "不过滤", value: "none" },
      { label: "使用 .gitignore", value: "gitignore" },
      { label: "自定义规则", value: "custom" },
      { label: "两者同时使用", value: "both" },
    ],
  },
  {
    id: "dt-include-metadata",
    label: "包含元数据",
    component: "ElSwitch",
    modelPath: "includeMetadata",
    hint: "是否在输出中包含统计信息",
    keywords: "元数据 统计",
    defaultValue: false,
  },
];

export const toolConfig: ToolConfig = {
  name: "目录结构浏览器",
  path: "/directory-tree",
  runMode: "any",
  icon: markRaw(DirectoryTreeIcon),
  component: () => import("./DirectoryTree.vue"),
  description: "生成目录树结构，支持过滤规则和深度限制",
  category: ["文件管理"],
  version: "2.4.0",
};

export default {
  id: "directory-tree",
  toolConfig,
  settingsSchema,
} satisfies ToolPresentation;
