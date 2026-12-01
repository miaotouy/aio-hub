// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolDefinition } from "../../presentation/tool-definition";

export default {
  id: "st-worldbook-manager",
  name: "ST 世界书管理器",
  path: "/st-worldbook-manager",
  description: "SillyTavern 格式世界书管理器",
  category: ["AI 工具"],
  version: "1.0.0",
  manual: { documents: ["user-guide/tools/st-worldbook-editor.md"] },
} satisfies ToolDefinition;
