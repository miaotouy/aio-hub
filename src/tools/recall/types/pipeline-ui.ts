// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

export type RecallPipelineUiState =
  | "idle"
  | "compiling"
  | "blocked"
  | "ready"
  | "preparing"
  | "running"
  | "success"
  | "empty"
  | "fallback"
  | "failed"
  | "cancelled";

export const RECALL_PIPELINE_UI_TRANSITIONS: Readonly<
  Record<RecallPipelineUiState, readonly RecallPipelineUiState[]>
> = {
  idle: ["compiling"],
  compiling: ["blocked", "ready", "failed"],
  blocked: ["idle", "compiling"],
  ready: ["idle", "compiling", "preparing"],
  preparing: ["compiling", "running", "failed", "cancelled"],
  running: ["compiling", "success", "empty", "fallback", "failed", "cancelled"],
  success: ["idle", "compiling"],
  empty: ["idle", "compiling"],
  fallback: ["idle", "compiling"],
  failed: ["idle", "compiling"],
  cancelled: ["idle", "compiling"],
};

export function canTransitionRecallPipelineUiState(
  from: RecallPipelineUiState,
  to: RecallPipelineUiState
): boolean {
  return RECALL_PIPELINE_UI_TRANSITIONS[from].includes(to);
}
