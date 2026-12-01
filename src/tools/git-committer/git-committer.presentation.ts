// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import definition from "./git-committer.definition";
import type { ToolConfig } from "@/presentation/tools";
import { markRaw } from "vue";
import { GitCommitHorizontal } from "lucide-vue-next";
import type { ToolPresentation } from "@/presentation/tools";

export const toolConfig: ToolConfig = {
  ...definition,
  icon: markRaw(GitCommitHorizontal),
  component: () => import("./GitCommitter.vue"),
};

export default { id: definition.id, toolConfig } satisfies ToolPresentation;
