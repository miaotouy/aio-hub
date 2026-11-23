// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { createBackendToolsClient } from "../runtime/tool-client";
import type {
  CanvasProjectCatalog,
  CanvasProjectSnapshot,
  CanvasProjectReceipt,
  CanvasTemplateOption,
} from "./projects";
type Tools = Pick<
  ReturnType<typeof createBackendToolsClient>,
  "query" | "execute"
>;
export function createBackendCanvasProjectsClient(tools: Tools) {
  return {
    emptyTrash: (operationIds: string[]) =>
      tools.execute<number>(
        "web-canvas",
        "empty_canvas_trash",
        { operationIds },
        { operationId: crypto.randomUUID() }
      ),
    recoveryLocation: (taskId: string) =>
      tools.query<string | null>(
        "web-canvas",
        "canvas_project_recovery_location",
        { taskId }
      ),
    gitStatus: (canvasId: string) =>
      tools.query<Array<[string, number, number, number]>>(
        "web-canvas",
        "canvas_git_status",
        { canvasId }
      ),
    list: () =>
      tools.query<CanvasProjectCatalog>(
        "web-canvas",
        "list_canvas_projects",
        {}
      ),
    read: (canvasId: string) =>
      tools.query<CanvasProjectSnapshot>(
        "web-canvas",
        "inspect_canvas_project",
        { canvasId }
      ),
    templates: () =>
      tools.query<{ templates: CanvasTemplateOption[]; issues: string[] }>(
        "web-canvas",
        "list_canvas_templates",
        {}
      ),
    async execute(
      method: string,
      args: Record<string, string>,
      operationId: string
    ): Promise<CanvasProjectReceipt> {
      try {
        return await tools.execute<CanvasProjectReceipt>(
          "web-canvas",
          method,
          args,
          { operationId }
        );
      } catch (error) {
        const taskId = (error as { taskId?: unknown; taskSnapshot?: unknown })
          ?.taskId;
        // Task cancellation can arrive after publication. Queue behind the owner and recover its accepted outcome.
        if (typeof taskId === "string") {
          const accepted = await tools.query<CanvasProjectReceipt | null>(
            "web-canvas",
            "read_canvas_project_receipt",
            { taskId }
          );
          if (accepted) return accepted;
        }
        throw error;
      }
    },
  };
}
