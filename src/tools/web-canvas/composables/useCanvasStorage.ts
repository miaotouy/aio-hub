// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import { backendCanvasFilesClient } from "@/services/backend-canvas-files-client";
import { join } from "@/platform/native/path";
import { getAppConfigDir } from "@/utils/appPath";
import {
  readTextFile,
  writeTextFile,
  mkdir,
  exists,
} from "@/platform/native/fs";
import { invoke } from "@/platform/native/core";
import { createModuleLogger } from "@/utils/logger";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import type { CanvasMetadata, CanvasFileNode } from "../types";
import { assertCanvasId } from "@/shared/canvas/paths";
export { normalizeCanvasRelativePath } from "@/shared/canvas/paths";

const logger = createModuleLogger("Canvas/Storage");
const errorHandler = createModuleErrorHandler("Canvas/Storage");

/**
 * 画布存储管理 Composable
 */
export function useCanvasStorage() {
  /**
   * 获取画布根路径
   */
  async function getCanvasBasePath(canvasId: string) {
    assertCanvasId(canvasId);
    const dataDir = await getAppConfigDir();
    return await join(dataDir, "canvases", "projects", canvasId);
  }

  /**
   * 获取所有画布列表的根目录 (物理存储位置)
   */
  async function getCanvasesRootDir() {
    const dataDir = await getAppConfigDir();
    return await join(dataDir, "canvases", "projects");
  }

  /**
   * 确保画布目录存在
   */
  async function ensureCanvasDir(canvasId: string) {
    const basePath = await getCanvasBasePath(canvasId);
    if (!(await exists(basePath))) {
      await mkdir(basePath, { recursive: true });
    }
    return basePath;
  }

  /**
   * 读取物理文件
   */
  async function readPhysicalFile(canvasId: string, filepath: string) {
    return (await backendCanvasFilesClient.read(canvasId, filepath)).content;
  }

  /**
   * 读取单个画布的元数据
   */
  async function readCanvasMetadata(
    canvasId: string
  ): Promise<CanvasMetadata | null> {
    return await errorHandler.wrapAsync(
      async () => {
        const basePath = await getCanvasBasePath(canvasId);
        const metadataPath = await join(basePath, ".canvas.json");

        if (!(await exists(metadataPath))) {
          return null;
        }

        const content = await readTextFile(metadataPath);
        return JSON.parse(content) as CanvasMetadata;
      },
      { userMessage: "读取画布元数据失败" }
    );
  }

  /**
   * 写入单个画布的元数据
   */
  async function writeCanvasMetadata(
    canvasId: string,
    metadata: CanvasMetadata
  ) {
    return await errorHandler.wrapAsync(
      async () => {
        const basePath = await ensureCanvasDir(canvasId);
        const metadataPath = await join(basePath, ".canvas.json");
        await writeTextFile(metadataPath, JSON.stringify(metadata, null, 2));
      },
      { userMessage: "写入画布元数据失败" }
    );
  }

  /**
   * 列出所有画布 (基于索引加载)
   */
  async function listAllCanvases(): Promise<CanvasMetadata[]> {
    const result = await errorHandler.wrapAsync(
      async () => {
        const { canvasIndexManager } =
          await import("../services/CanvasIndexManager");
        const index = await canvasIndexManager.loadIndex();
        const canvases: CanvasMetadata[] = [];

        for (const p of index.projects) {
          canvases.push({
            id: p.id,
            name: p.name,
            updatedAt: p.updatedAt,
            createdAt: p.updatedAt,
            basePath: p.id,
            fileCount: 0,
            entryFile: "index.html", // 默认入口
          });
        }

        return canvases.sort((a, b) => b.updatedAt - a.updatedAt);
      },
      { userMessage: "获取画布列表失败" }
    );
    return result ?? [];
  }
  /**
   * 删除画布（安全回收站）
   */
  async function deleteCanvas(canvasId: string) {
    return await errorHandler.wrapAsync(
      async () => {
        assertCanvasId(canvasId);
        // 使用 Rust 后端的安全删除指令
        await invoke("delete_directory_in_app_data", {
          relativePath: `canvases/projects/${canvasId}`,
        });
        logger.info("画布已成功删除（进入回收站）", { canvasId });
      },
      { userMessage: "删除画布失败" }
    );
  }

  /**
   * 获取文件树
   */
  async function getCanvasFileTree(
    canvasId: string
  ): Promise<CanvasFileNode[]> {
    return (await backendCanvasFilesClient.state(canvasId)).files;
  }
  return {
    getCanvasBasePath,
    getCanvasesRootDir,
    ensureCanvasDir,
    readPhysicalFile,
    readCanvasMetadata,
    writeCanvasMetadata,
    listAllCanvases,
    deleteCanvas,
    getCanvasFileTree,
  };
}
