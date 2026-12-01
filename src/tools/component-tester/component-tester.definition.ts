// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolDefinition } from "../../presentation/tool-definition";

export default {
  id: "component-tester",
  name: "组件测试器",
  path: "/component-tester",
  runMode: "any",
  description:
    "测试和展示各种 UI 组件、窗口分离同步体系、Element Plus 元素、消息提示和主题色板",
  category: ["开发工具"],
  version: "1.8.0",
  manual: { documents: ["user-guide/tools/component-tester.md"] },
} satisfies ToolDefinition;
