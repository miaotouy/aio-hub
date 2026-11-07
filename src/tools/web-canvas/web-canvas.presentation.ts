// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolConfig } from "@/presentation/tools";
import { markRaw } from "vue";
import { WebCanvasIcon } from "@aiohub/tool-icons";
import type { ToolPresentation } from "@/presentation/tools";
import type { SettingItem } from "@/types/settings-renderer";

export const settingsSchema: SettingItem[] = [
  {
    id: "canvas-bound-id",
    label: "绑定画布 ID",
    component: "ElInput",
    modelPath: "canvasId",
    hint: "输入要与此智能体绑定的画布 ID (在画布工具中查看)",
    keywords: "画布 绑定 协作 ID canvas",
    defaultValue: "",
    props: {
      clearable: true,
      placeholder: "输入画布 ID",
    },
  },
  {
    id: "canvas-max-runtime-errors",
    label: "最大运行时错误数",
    component: "ElInputNumber",
    modelPath: "config.maxRuntimeErrors",
    hint: "上下文中包含的最大错误数量（值越大消耗 token 越多）",
    keywords: "画布 错误 限制 runtime errors",
    defaultValue: 10,
    props: { min: 0, max: 50, step: 1 },
  },
  {
    id: "canvas-auto-include-errors",
    label: "自动包含运行时错误",
    component: "ElSwitch",
    modelPath: "config.autoIncludeErrors",
    hint: "启用后，预览中的运行时错误将自动包含在 Agent 上下文中",
    keywords: "画布 错误 上下文 runtime errors context",
    defaultValue: true,
  },
];

export const toolConfig: ToolConfig = {
  name: "Web Canvas",
  path: "/web-canvas",
  icon: markRaw(WebCanvasIcon),
  component: () => import("./CanvasWorkbench.vue"),
  description: "Agent 协作画布，支持多文件编辑与实时预览",
  category: ["AI 工具"],
  version: "2.3.0",
};

export default {
  id: "web-canvas",
  toolConfig,
  settingsSchema,
} satisfies ToolPresentation;
