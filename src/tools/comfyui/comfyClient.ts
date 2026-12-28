// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { backendToolsClient as tools } from "@/services/backend-tools-client";
import { shallowRef } from "vue";
import type { ComfyApp, ComfyMethods } from "@/shared/runtime/comfyui";
import type { ToolTaskObserver } from "@/shared/runtime/tool-client";

// An editor can publish while the application tab is cached or running a different job.
export const publishedApp = shallowRef<ComfyApp>();

type Query =
  | "connections"
  | "scanLocal"
  | "library"
  | "recent"
  | "runs"
  | "previewEditorOutputs"
  | "previewPublish"
  | "workflow"
  | "workflowFields";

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
