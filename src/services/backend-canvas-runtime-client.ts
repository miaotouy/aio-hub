// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { backendToolsClient } from "./backend-tools-client";
import type {
  CanvasPreviewSession,
  CanvasRuntimeReport,
  CanvasRuntimeSnapshot,
} from "@/shared/canvas/runtime";
export const backendCanvasRuntimeClient = {
  read: (canvasId: string) =>
    backendToolsClient.query<CanvasRuntimeSnapshot>(
      "web-canvas",
      "read_canvas_runtime_errors",
      { canvasId }
    ),
  begin: (
    canvasId: string,
    revision: string,
    ownerId: string,
    generation: number,
    sessionId: string
  ) =>
    backendToolsClient.execute<CanvasPreviewSession>(
      "web-canvas",
      "begin_canvas_preview",
      { canvasId, revision, ownerId, generation, sessionId },
      { operationId: sessionId }
    ),
  report: (sessionId: string, eventId: string, error: CanvasRuntimeReport) =>
    backendToolsClient.execute(
      "web-canvas",
      "report_canvas_runtime_error",
      { sessionId, eventId, error: JSON.parse(JSON.stringify(error)) },
      { operationId: sessionId + ":" + eventId }
    ),
  clear: (canvasId: string, revision: string) =>
    backendToolsClient.execute(
      "web-canvas",
      "clear_canvas_runtime_errors",
      { canvasId, revision },
      { operationId: crypto.randomUUID() }
    ),
};
