// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolDefinition } from "../../presentation/tool-definition";

export default {
  id: "asset-manager",
  name: "资产管理器",
  path: "/asset-manager",
  runMode: "main-only",
  description: "可视化管理应用内导入的所有资产，支持搜索、筛选和预览",
  category: ["文件管理"],
  version: "1.2.0",
  manual: { documents: ["user-guide/tools/asset-manager/index.md"] },
} satisfies ToolDefinition;
