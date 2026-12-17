// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { backendToolsClient } from "@/services/backend-tools-client";
import { backendCanvasProjectsClient } from "@/services/backend-canvas-projects-client";
import type {
  CanvasDraft,
  CanvasDraftDecision,
  CanvasFileState,
} from "@/shared/canvas/files";

export const canvasDraftClient = {
  project: (canvasId: string) =>
    backendToolsClient.query<CanvasFileState>(
      "web-canvas",
      "canvas_file_state",
      { canvasId, source: "project" }
    ),
  read: (canvasId: string, draftId: string) =>
    backendToolsClient.query<CanvasDraft>("web-canvas", "read_canvas_draft", {
      canvasId,
      draftId,
    }),
  accept: (input: CanvasDraftDecision) =>
    backendCanvasProjectsClient.execute(
      "accept_canvas_draft",
      { ...input },
      crypto.randomUUID()
    ),
  discard: (input: CanvasDraftDecision) =>
    backendToolsClient.execute(
      "web-canvas",
      "discard_canvas_draft",
      { ...input },
      { operationId: crypto.randomUUID() }
    ),
};
