// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { backendToolsClient } from "@/services/backend-tools-client";
import { executeBackendTask } from "@/services/backend-task-client";
import {
  BRANCH_EXPORT_TOOL,
  type BranchPreviewCommand,
  type BranchPreviewResult,
  type BranchSaveCommand,
  type BranchSaveResult,
} from "@/shared/runtime/branch-exports";
import type { ToolArguments } from "@/shared/runtime/tools";
export const previewBranchExport = (command: BranchPreviewCommand) =>
  backendToolsClient.query<BranchPreviewResult>(
    BRANCH_EXPORT_TOOL,
    "preview",
    command as unknown as ToolArguments
  );
export const releaseBranchExport = (requestId: string) =>
  backendToolsClient.query(BRANCH_EXPORT_TOOL, "release", { requestId });
export const saveBranchExport = (
  command: BranchSaveCommand,
  onAccepted?: () => void
) =>
  executeBackendTask<BranchSaveResult>(
    BRANCH_EXPORT_TOOL,
    "save",
    command as unknown as ToolArguments,
    onAccepted
  );
