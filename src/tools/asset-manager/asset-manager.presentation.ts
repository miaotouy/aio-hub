// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolConfig } from "@/presentation/tools";
import { markRaw } from "vue";
import { AssetManagerIcon } from "@aiohub/tool-icons";
import type { ToolPresentation } from "@/presentation/tools";

export const toolConfig: ToolConfig = {
  name: "资产管理器",
  path: "/asset-manager",
  runMode: "main-only",
  icon: markRaw(AssetManagerIcon),
  component: () => import("./AssetManager.vue"),
  description: "可视化管理应用内导入的所有资产，支持搜索、筛选和预览",
  category: ["文件管理"],
  version: "1.2.0",
};

export default { id: "asset-manager", toolConfig } satisfies ToolPresentation;
