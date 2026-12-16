// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { backendToolsClient as tools } from "@/services/backend-tools-client";
import type { ComfyMethods } from "@/shared/runtime/comfyui";
import type { ToolTaskObserver } from "@/shared/runtime/tool-client";

type Query = "connections" | "library" | "recent" | "runs";

export function query<M extends Query>(method: M, args: ComfyMethods[M][0]) {
  return tools.query<ComfyMethods[M][1]>("comfyui", method, args);
}

export function execute<M extends Exclude<keyof ComfyMethods, Query>>(
  method: M,
  args: ComfyMethods[M][0],
  observer?: ToolTaskObserver
) {
  return tools.execute<ComfyMethods[M][1]>("comfyui", method, args, observer);
}
