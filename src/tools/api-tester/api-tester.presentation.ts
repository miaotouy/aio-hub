// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolConfig } from "@/presentation/tools";
import { markRaw } from "vue";
import { ApiTesterIcon } from "@aiohub/tool-icons";
import type { ToolPresentation } from "@/presentation/tools";

export const toolConfig: ToolConfig = {
  name: "API 测试工具",
  path: "/api-tester",
  icon: markRaw(ApiTesterIcon),
  component: () => import("./ApiTester.vue"),
  description: "测试各类 API 接口，内置 REST、GraphQL、主流 LLM 与本地模型预设",
  category: ["开发工具"],
  version: "1.6.0",
};

export default { id: "api-tester", toolConfig } satisfies ToolPresentation;
