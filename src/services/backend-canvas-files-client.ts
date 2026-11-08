// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { backendToolsClient } from "./backend-tools-client";
import type {
  CanvasCandidate,
  CanvasFileSnapshot,
  CanvasFileReceipt,
  CanvasFileState,
} from "@/shared/canvas/files";
export const backendCanvasFilesClient = {
  read: (canvasId: string, path: string) =>
    backendToolsClient.query<CanvasFileSnapshot>(
      "web-canvas",
      "inspect_canvas_file",
      { canvasId, path }
    ),
  state: (canvasId: string) =>
    backendToolsClient.query<CanvasFileState>(
      "web-canvas",
      "canvas_file_state",
      { canvasId }
    ),
  candidate: (candidateId: string) =>
    backendToolsClient.query<CanvasCandidate>("web-canvas", "read_candidate", {
      candidateId,
    }),
  save: (file: CanvasFileSnapshot, content: string, operationId: string) =>
    backendToolsClient.execute<CanvasFileReceipt>(
      "web-canvas",
      "write_canvas_file",
      {
        canvasId: file.canvasId,
        path: file.path,
        expectedRevision: file.revision,
        content,
      },
      { operationId }
    ),
  restore: (
    candidateId: string,
    file: CanvasFileSnapshot,
    operationId: string
  ) =>
    backendToolsClient.execute<CanvasFileReceipt>(
      "web-canvas",
      "restore_candidate",
      { candidateId, expectedRevision: file.revision },
      { operationId }
    ),
};
