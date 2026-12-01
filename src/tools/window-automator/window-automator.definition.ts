// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolDefinition } from "../../presentation/tool-definition";

export default {
  id: "window-automator",
  name: "窗口自动化助手",
  path: "/window-automator",
  runMode: "any",
  description:
    "为窗口化的轻量重复操作提供可视化的动作流执行器，支持后台点击、取色、截图、OCR",
  category: ["自动化", "开发工具"],
  version: "0.1.0",
} satisfies ToolDefinition;
