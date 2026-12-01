// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolDefinition } from "../../presentation/tool-definition";

export default {
  id: "user-profile-manager",
  name: "用户档案中心",
  path: "/user-profile-manager",
  runMode: "any",
  description:
    "管理用户在对话中扮演的角色和身份档案，支持自定义样式、正则管道和全局默认档案配置",
  category: ["效率工具"],
  version: "1.0.0",
  manual: { documents: ["user-guide/settings/user-profiles.md"] },
} satisfies ToolDefinition;
