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

import { nextTick } from "vue";
import { nanoid } from "nanoid";
import type { EditorSession } from "./useEditorSession";
import { useSketchPadStore } from "../stores/sketchPadStore";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { unpackageSketch } from "../core/sketch-packager";
import type { HybridSketchFile, SketchProject } from "../types";
import { customMessage } from "@/utils/customMessage";
import { ElMessageBox } from "element-plus";
import { createModuleLogger } from "@/utils/logger";

const errorHandler = createModuleErrorHandler("SketchPad/ProjectLifecycle");
const logger = createModuleLogger("SketchPad/ProjectLifecycle");

/**
 * 项目生命周期管理
 * 负责项目的打开、创建、导入、返回画廊等编排逻辑
 */
export function useProjectLifecycle(session: EditorSession) {
  const { state, runtime, actions } = session;
  const store = useSketchPadStore();
  let opening = 0;

  // 项目和导入包共用一条恢复路径。用户可能在解码期间改选另一张草图。
  async function restoreProject(
    request: number,
    manifest: HybridSketchFile,
    rasters: Map<string, Uint8Array>,
    isImported = false
  ): Promise<boolean> {
    const images = new Map<string, ImageBitmap>();
    try {
      for (const [id, bytes] of rasters) {
        if (request !== opening) return false;
        const blob = new Blob([bytes], { type: "image/png" });
        images.set(id, await createImageBitmap(blob));
      }
      if (request !== opening) return false;

      state.isInitializing.value = true;
      state.project.value = manifest.project;
      state.layers.value = manifest.layers;
      state.assetRefs.value = manifest.assetRefs ?? [];
      state.activeLayerId.value = manifest.layers[0]?.id ?? "";
      actions.clearHistory();
      actions.resetSelection();
      state.isDirty.value = isImported;
      state.currentView.value = "editor";

      // KonvaCanvas 在挂载时同步建层。下一次用户输入前填好像素。
      await nextTick();
      if (request !== opening) return false;
      const canvases = runtime.capabilities.getCanvases();
      for (const [id, image] of images) {
        const ctx = canvases.get(id)?.getContext("2d");
        if (!ctx) throw new Error("位图图层初始化失败");
        ctx.drawImage(image, 0, 0);
      }
      runtime.capabilities.getStage()?.batchDraw();
      return true;
    } finally {
      for (const image of images.values()) image.close();
      if (request === opening) state.isInitializing.value = false;
    }
  }

  async function openProject(id: string): Promise<boolean> {
    const request = ++opening;
    const manifest = await store.storage.loadProject(id);
    if (!manifest || request !== opening) return false;
    try {
      const rasters = await store.storage.loadRasterLayers(id, manifest.layers);
      return await restoreProject(request, manifest, rasters);
    } catch (error) {
      return restoreFailed(request, error);
    }
  }

  function restoreFailed(request: number, error: unknown): false {
    if (request === opening) {
      returnToGallery();
      errorHandler.error(error, "草图加载失败，请检查图层文件后重试");
    }
    return false;
  }

  /**
   * 创建新项目
   */
  async function createProject(data: {
    name: string;
    width: number;
    height: number;
    createBackgroundLayer: boolean;
    backgroundLayerColor: string | null;
  }): Promise<void> {
    ++opening;
    state.isInitializing.value = true;

    const newProj: SketchProject = {
      id: nanoid(),
      name: data.name,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      width: data.width,
      height: data.height,
    };

    state.project.value = newProj;
    actions.clearLayers();
    actions.clearHistory();
    actions.resetSelection();
    state.assetRefs.value = [];

    // 根据弹窗设定 + 全局设置创建默认图层
    const s = store.settings;

    // 填充图层（可选）
    if (data.createBackgroundLayer) {
      actions.addLayer("background", "填充", {
        fillColor: data.backgroundLayerColor,
      });
    }

    // 涂鸦位图图层（总是创建，画笔依赖它）
    const raster = actions.addLayer("raster", "涂鸦");
    let firstLayerId = raster.id;

    // 矢量对象图层（可选）
    if (s.createObjectLayer) {
      const obj = actions.addLayer("object", s.objectLayerName || "矢量标注");
      firstLayerId = obj.id;
    }

    state.activeLayerId.value = firstLayerId;
    state.currentView.value = "editor";

    // 等待 DOM 更新和 watch 回调执行完毕后解除初始化守卫
    await nextTick();
    state.isInitializing.value = false;
    state.isDirty.value = false;

    logger.info("新项目已创建", { id: newProj.id, name: newProj.name });
  }

  /**
   * 导入 .aiosk 项目文件
   */
  async function importProject(bytes: Uint8Array): Promise<boolean> {
    const request = ++opening;
    const unpacked = await unpackageSketch(bytes);
    if (!unpacked || request !== opening) return false;
    const { manifest, rasterLayers } = unpacked;
    const now = new Date().toISOString();
    manifest.project = {
      ...manifest.project,
      id: nanoid(),
      name: `${manifest.project.name} (导入)`,
      createdAt: now,
      updatedAt: now,
      thumbnailPath: undefined,
    };
    try {
      if (!(await restoreProject(request, manifest, rasterLayers, true)))
        return false;
      customMessage.success("导入成功");
      return true;
    } catch (error) {
      return restoreFailed(request, error);
    }
  }

  /**
   * 返回画廊（带未保存提示）
   * @param saveCallback 保存回调（由 useEditorExport 提供）
   */
  async function goBack(saveCallback: () => Promise<boolean>): Promise<void> {
    if (state.isDirty.value) {
      try {
        await ElMessageBox.confirm(
          "当前草图有未保存的更改，是否保存后退出？",
          "提示",
          {
            confirmButtonText: "保存并退出",
            cancelButtonText: "直接退出",
            distinguishCancelAndClose: true,
            type: "warning",
            lockScroll: false,
          }
        );
        if (!(await saveCallback()) || state.isDirty.value) return;
      } catch (action) {
        if (action !== "cancel") {
          // 用户点击了关闭或遮罩层，留在编辑页面
          return;
        }
      }
    }

    returnToGallery();
  }

  function returnToGallery() {
    ++opening;
    state.currentView.value = "gallery";
    state.project.value = null;
    actions.clearLayers();
    actions.clearHistory();
    state.assetRefs.value = [];
    state.isDirty.value = false;
  }

  /**
   * 删除项目（画廊中调用）
   */
  async function deleteProject(id: string): Promise<boolean> {
    return await store.deleteProject(id);
  }

  /**
   * 重命名项目（画廊中调用）
   * 注意：如果当前正在编辑该项目，需要同步更新 state.project
   */
  async function renameProject(id: string, newName: string): Promise<boolean> {
    const success = await store.renameProject(id, newName);
    if (success && state.project.value?.id === id) {
      state.project.value.name = newName;
    }
    return success;
  }

  return {
    openProject,
    createProject,
    importProject,
    goBack,
    deleteProject,
    renameProject,
  };
}
