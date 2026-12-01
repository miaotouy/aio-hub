// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolDefinition } from "../../presentation/tool-definition";

export default {
  id: "git-committer",
  name: "Git 提交助手",
  path: "/git-committer",
  runMode: "any",
  description: "多仓库 Git 提交工作流（暂存 / AI 生成 / 提交 / 推送）",
  category: ["开发工具"],
  version: "0.1.0",
} satisfies ToolDefinition;
