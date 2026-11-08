// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { join } from "@/platform/native/path";
import { backendCanvasFilesClient } from "@/services/backend-canvas-files-client";
import { backendCanvasProjectsClient } from "@/services/backend-canvas-projects-client";
import { getAppConfigDir } from "@/utils/appPath";
import { assertCanvasId } from "@/shared/canvas/paths";
export { normalizeCanvasRelativePath } from "@/shared/canvas/paths";
/** Window projection. Project and file mutations belong to the shared owner. */
export function useCanvasStorage() {
  return {
    getCanvasBasePath: async (canvasId: string) => {
      assertCanvasId(canvasId);
      return join(await getAppConfigDir(), "canvases", "projects", canvasId);
    },
    readPhysicalFile: async (canvasId: string, filepath: string) =>
      (await backendCanvasFilesClient.read(canvasId, filepath)).content,
    readCanvasMetadata: async (canvasId: string) => {
      const project = await backendCanvasProjectsClient.read(canvasId);
      return project.health === "missing" || project.health === "corrupted"
        ? null
        : project.metadata;
    },
    getCanvasFileTree: async (canvasId: string) =>
      (await backendCanvasFilesClient.state(canvasId)).files,
  };
}
