// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import definition from "./symlink-mover.definition";
import type { ToolConfig } from "@/presentation/tools";
import { markRaw } from "vue";
import { SymlinkMoverIcon } from "@aiohub/tool-icons";
import type { ToolPresentation } from "@/presentation/tools";

export const toolConfig: ToolConfig = {
  ...definition,
  icon: markRaw(SymlinkMoverIcon),
  component: () => import("./SymlinkMover.vue"),
};

export default { id: definition.id, toolConfig } satisfies ToolPresentation;
