// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolConfig } from "@/presentation/tools";
import { markRaw } from "vue";
import { Braces } from "lucide-vue-next";
import type { ToolPresentation } from "@/presentation/tools";
import type { SettingItem } from "@/types/settings-renderer";

export const settingsSchema: SettingItem[] = [
  {
    id: "json-default-indent",
    label: "默认缩进空格数",
    component: "ElInputNumber",
    modelPath: "indentSize",
    hint: "格式化时的默认缩进空格数",
    keywords: "缩进 空格 默认",
    defaultValue: 2,
    props: {
      min: 1,
      max: 8,
      step: 1,
    },
  },
  {
    id: "json-default-expand",
    label: "默认展开层级",
    component: "ElInputNumber",
    modelPath: "expandDepth",
    hint: "格式化时的默认展开层级深度",
    keywords: "展开 层级 默认 深度",
    defaultValue: 3,
    props: {
      min: 1,
      max: 10,
      step: 1,
    },
  },
  {
    id: "json-sort-keys",
    label: "自动排序键名",
    component: "ElSwitch",
    modelPath: "sortKeys",
    hint: "格式化时是否按字母顺序排序对象的键名",
    keywords: "排序 键名 字母",
    defaultValue: false,
  },
];

export const toolConfig: ToolConfig = {
  name: "JSON 格式化",
  path: "/json-formatter",
  runMode: "any",
  icon: markRaw(Braces),
  component: () => import("./JsonFormatter.vue"),
  description: "格式化和美化JSON数据",
  category: ["文本处理"],
  version: "1.0.2",
};

export default {
  id: "json-formatter",
  toolConfig,
  settingsSchema,
} satisfies ToolPresentation;
