// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolConfig } from "@/presentation/tools";
import { markRaw } from "vue";
import { FileCog } from "lucide-vue-next";
import type { ToolPresentation } from "@/presentation/tools";
import type { SettingItem } from "@/types/settings-renderer";

export const settingsSchema: SettingItem[] = [
  {
    id: "file-operator-allowed-dirs",
    label: "允许访问的沙箱目录",
    component: "ElInput",
    modelPath: "allowedDirectories",
    hint: "允许 AI 访问的本地绝对路径列表，多个路径用英文逗号或换行分隔。留空则默认允许桌面、文档、下载目录。",
    keywords: "文件 沙箱 目录 路径 安全",
    defaultValue: "",
    props: {
      type: "textarea",
      rows: 3,
      placeholder: "例如: C:/Users/Username/Desktop, D:/Projects",
    },
  },
  {
    id: "file-operator-max-size",
    label: "单文件大小上限 (MB)",
    component: "ElInputNumber",
    modelPath: "maxFileSize",
    hint: "读取、写入、追加、差异修改和复制均按单文件大小检查",
    keywords: "文件 大小 限制 max size",
    defaultValue: 10,
    props: { min: 1, max: 100, step: 1 },
  },
  {
    id: "file-operator-enable-log",
    label: "启用操作审计日志",
    component: "ElSwitch",
    modelPath: "enableAuditLog",
    hint: "启用后，将记录 AI 调用此工具的所有操作历史，便于安全审计",
    keywords: "文件 审计 日志 历史 log",
    defaultValue: true,
  },
  {
    id: "file-operator-overwrite-policy",
    label: "文件覆盖策略",
    component: "ElSelect",
    modelPath: "overwritePolicy",
    hint: "当写入的文件已存在时，如何处理覆盖行为。'遵循 Agent 传参' 表示由 AI 决定是否覆盖；'总是覆盖' 表示无条件覆盖；'从不覆盖' 表示自动累加序号（如 report(1).txt）。",
    keywords: "文件 覆盖 写入 安全 overwrite policy",
    defaultValue: "follow",
    props: {
      options: [
        { label: "遵循 Agent 传参", value: "follow" },
        { label: "总是覆盖", value: "always" },
        { label: "从不覆盖 (自动累加序号)", value: "never" },
      ],
    },
  },
];

export const toolConfig: ToolConfig = {
  name: "本地文件操作器",
  path: "/aio-file-operator",
  icon: markRaw(FileCog),
  component: () => import("./AioFileOperator.vue"),
  description: "本地文本、多媒体文件安全读取、文件写入、目录管理与差异修改工具",
  category: ["系统工具", "AI 工具"],
  version: "1.0.0",
};

export default {
  id: "aio-file-operator",
  toolConfig,
  settingsSchema,
} satisfies ToolPresentation;
