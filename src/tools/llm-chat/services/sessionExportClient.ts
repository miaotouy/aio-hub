// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { backendToolsClient } from "@/services/backend-tools-client";
import { executeBackendTask } from "@/services/backend-task-client";
import {
  SESSION_EXPORT_TOOL,
  type SessionPreviewCommand,
  type SessionPreviewResult,
  type SessionSaveCommand,
  type SessionSaveResult,
} from "@/shared/runtime/session-exports";
import type { ToolArguments } from "@/shared/runtime/tools";
export const previewSessionExport = (command: SessionPreviewCommand) =>
  backendToolsClient.query<SessionPreviewResult>(
    SESSION_EXPORT_TOOL,
    "preview",
    command as unknown as ToolArguments
  );
export const saveSessionExport = (
  command: SessionSaveCommand,
  onAccepted?: () => void
) =>
  executeBackendTask<SessionSaveResult>(
    SESSION_EXPORT_TOOL,
    "save",
    command as unknown as ToolArguments,
    onAccepted
  );

export const releaseSessionExport = (previewId: string) =>
  backendToolsClient.query(SESSION_EXPORT_TOOL, "release", { previewId });
