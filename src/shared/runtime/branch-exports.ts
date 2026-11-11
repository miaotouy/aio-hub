// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { SessionReference } from "./session-transfers";
import type { BranchReadingOptions } from "../chat/branch-reading";
export const BRANCH_EXPORT_TOOL = "branch-exports";
export interface BranchPreviewCommand {
  requestId: string;
  session: SessionReference;
  nodeId: string;
  presetAgent?: SessionReference;
  contextAgent?: SessionReference;
  format: "markdown" | "json" | "raw";
  options: Omit<BranchReadingOptions, "signal" | "processedMessages"> & {
    includePreset?: boolean;
  };
  exportedAt: string;
  timezone: string;
}
export interface BranchPreviewResult {
  previewId: string;
  content: string;
  digest: string;
}
export interface BranchSaveCommand {
  previewId: string;
  handoffId: string;
  expectedDigest: string;
  destination: string;
}
export interface BranchSaveResult {
  path: string;
  bytes: number;
}
