// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolTaskSnapshot } from "@/shared/runtime/tools";
export const distilleryTaskParameters = {
  fetchPageData: "options",
  searchWebData: "options",
  extractContentData: "options",
  fetchSourceData: "source",
} as const;
export type DistilleryDataMethod = keyof typeof distilleryTaskParameters;
export type DistilleryTaskSlot = "fetch" | "search" | "source";
export interface DistilleryTaskReference {
  operationId: string;
  method: DistilleryDataMethod;
  taskId?: string;
  stopRequested?: boolean;
}
export interface DistilleryTaskState {
  reference: DistilleryTaskReference;
  /** Retained in memory only until the durable acceptance receipt is known. */
  command?: string;
  snapshot?: Pick<ToolTaskSnapshot, "id" | "status" | "error"> & {
    progress?: { message: string };
  };
  error: string;
  applied: boolean;
}
export const distilleryTaskFinished = (
  task?: Pick<ToolTaskSnapshot, "status">
) =>
  !!task &&
  ["completed", "failed", "cancelled", "interrupted"].includes(task.status);
