// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolDefinition } from "../../presentation/tool-definition";

export default {
  id: "system-pulse",
  name: "系统脉搏",
  path: "/system-pulse",
  description: "实时硬件监控仪表盘：CPU、内存、磁盘、网络、GPU",
  version: "1.0.1",
  manual: { documents: ["user-guide/tools/system-pulse.md"] },
} satisfies ToolDefinition;
