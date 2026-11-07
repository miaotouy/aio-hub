// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolConfig } from "@/presentation/tools";
import { markRaw } from "vue";
import { SymlinkMoverIcon } from "@aiohub/tool-icons";
import type { ToolPresentation } from "@/presentation/tools";

export const toolConfig: ToolConfig = {
  name: "符号链接搬家工具",
  path: "/symlink-mover",
  runMode: "main-only",
  icon: markRaw(SymlinkMoverIcon),
  component: () => import("./SymlinkMover.vue"),
  description: "支持拖拽的文件批量移动和符号链接创建工具",
  category: ["文件管理"],
  version: "1.2.0",
};

export default { id: "symlink-mover", toolConfig } satisfies ToolPresentation;
