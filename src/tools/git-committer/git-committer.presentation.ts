// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolConfig } from "@/presentation/tools";
import { markRaw } from "vue";
import { GitCommitHorizontal } from "lucide-vue-next";
import type { ToolPresentation } from "@/presentation/tools";

export const toolConfig: ToolConfig = {
  name: "Git 提交助手",
  path: "/git-committer",
  runMode: "any",
  icon: markRaw(GitCommitHorizontal),
  component: () => import("./GitCommitter.vue"),
  description: "多仓库 Git 提交工作流（暂存 / AI 生成 / 提交 / 推送）",
  category: ["开发工具"],
  version: "0.1.0",
};

export default { id: "git-committer", toolConfig } satisfies ToolPresentation;
