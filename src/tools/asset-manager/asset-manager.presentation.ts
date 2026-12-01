// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import definition from "./asset-manager.definition";
import type { ToolConfig } from "@/presentation/tools";
import { markRaw } from "vue";
import { AssetManagerIcon } from "@aiohub/tool-icons";
import type { ToolPresentation } from "@/presentation/tools";
import { getWallpaperSidecarActions } from "@/utils/wallpaperAssets";

export const toolConfig: ToolConfig = {
  ...definition,
  icon: markRaw(AssetManagerIcon),
  component: () => import("./AssetManager.vue"),
};

export default {
  id: definition.id,
  toolConfig,
  getAssetSidecarActions: getWallpaperSidecarActions,
} satisfies ToolPresentation;
