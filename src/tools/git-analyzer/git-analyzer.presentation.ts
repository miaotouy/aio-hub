// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolConfig } from "@/presentation/tools";
import { markRaw } from "vue";
import { GitGraph } from "lucide-vue-next";
import type { ToolPresentation } from "@/presentation/tools";
import type { SettingItem } from "@/types/settings-renderer";

export const settingsSchema: SettingItem[] = [
  {
    id: "ga-default-limit",
    label: "默认提交数量",
    component: "ElInputNumber",
    modelPath: "defaultLimit",
    hint: "分析时默认加载的提交数量",
    keywords: "提交 数量 限制",
    defaultValue: 100,
    props: { min: 10, max: 1000, step: 10 },
  },
  {
    id: "ga-default-date-format",
    label: "默认日期格式",
    component: "ElSelect",
    modelPath: "defaultDateFormat",
    hint: "分析结果中日期的显示格式",
    keywords: "日期 格式",
    defaultValue: "iso",
    props: {
      options: [
        { label: "ISO 8601", value: "iso" },
        { label: "本地时间", value: "local" },
        { label: "相对时间", value: "relative" },
        { label: "时间戳", value: "timestamp" },
      ],
    },
  },
  {
    id: "ga-include-author",
    label: "默认包含作者",
    component: "ElSwitch",
    modelPath: "includeAuthor",
    hint: "分析结果中是否默认包含作者信息",
    keywords: "作者",
    defaultValue: true,
  },
  {
    id: "ga-include-email",
    label: "默认包含邮箱",
    component: "ElSwitch",
    modelPath: "includeEmail",
    hint: "分析结果中是否默认包含作者邮箱",
    keywords: "邮箱",
    defaultValue: false,
  },
];

export const toolConfig: ToolConfig = {
  name: "Git 分析器",
  path: "/git-analyzer",
  runMode: "any",
  icon: markRaw(GitGraph),
  component: () => import("./GitAnalyzer.vue"),
  description: "Git提交记录分析和可视化处理工具",
  category: ["开发工具"],
  version: "2.3.0",
};

export default {
  id: "git-analyzer",
  toolConfig,
  settingsSchema,
} satisfies ToolPresentation;
