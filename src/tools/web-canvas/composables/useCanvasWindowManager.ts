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

import { invoke } from "@/platform/native/core";
import { listen } from "@/platform/native/events";
import {
  currentMonitor,
  PhysicalPosition,
  PhysicalSize,
  Window,
} from "@/platform/native/window";
import { ref, readonly } from "vue";

export interface CanvasWindowInfo {
  label: string;
  canvasId: string;
  title: string;
}

// 响应式状态（单例，跨组件共享）
const openWindows = ref<Map<string, CanvasWindowInfo>>(new Map());
let isInitialized = false;

/** Open or focus the canvas from any workspace, including chat. */
export function openCanvasPreviewWindow(
  canvasId: string,
  title?: string,
  project = false
): Promise<string> {
  return invoke<string>("create_canvas_window", {
    canvasId,
    project,
    title: title ?? `画布预览 - ${canvasId}`,
  });
}

/** One live preview and one saved-project preview per canvas. */
export async function compareCanvasWindows(canvasId: string, name: string) {
  const monitor = await currentMonitor();
  const labels = await Promise.all([
    openCanvasPreviewWindow(canvasId, `${name} · 已保存项目`, true),
    openCanvasPreviewWindow(canvasId, name),
  ]);
  if (!monitor?.workArea) return;
  const { position, size } = monitor.workArea;
  const stacked = size.width < 800 * monitor.scaleFactor;
  const width = Math.floor(size.width / (stacked ? 1 : 2));
  const height = Math.floor(size.height / (stacked ? 2 : 1));
  await Promise.all(
    labels.map(async (label, index) => {
      const win = await Window.getByLabel(label);
      if (!win) return;
      if (await win.isMaximized()) await win.unmaximize();
      await win.setPosition(
        new PhysicalPosition(
          Math.round(position.x) + (stacked ? 0 : index * width),
          Math.round(position.y) + (stacked ? index * height : 0)
        )
      );
      await win.setSize(new PhysicalSize(width, height));
    })
  );
}

function labelFor(canvasId: string, project: boolean) {
  return `canvas-win-${project ? "saved-" : ""}${canvasId}`;
}

export function useCanvasWindowManager() {
  /**
   * 初始化监听器（仅执行一次）
   */
  const initListeners = async () => {
    if (isInitialized) return;
    isInitialized = true;

    // 获取初始状态
    try {
      const windows = await invoke<CanvasWindowInfo[]>("get_canvas_windows");
      windows.forEach((win) => {
        openWindows.value.set(win.label, win);
      });
    } catch (error) {
      console.error("[CanvasWindowManager] 获取初始窗口列表失败:", error);
    }

    // 监听打开事件
    listen<CanvasWindowInfo>("canvas-window-opened", (event) => {
      openWindows.value.set(event.payload.label, event.payload);
    });

    // 监听关闭事件
    listen<CanvasWindowInfo>("canvas-window-closed", (event) => {
      openWindows.value.delete(event.payload.label);
    });
  };

  /**
   * 关闭指定画布窗口
   */
  async function closePreviewWindow(
    canvasId: string,
    project = false
  ): Promise<void> {
    return invoke("close_canvas_window", { canvasId, project });
  }

  /**
   * 关闭所有画布窗口
   */
  async function closeAllWindows(): Promise<number> {
    return invoke<number>("close_all_canvas_windows");
  }

  /**
   * 判断窗口是否打开
   */
  function isWindowOpen(canvasId: string, project = false): boolean {
    return openWindows.value.has(labelFor(canvasId, project));
  }

  /**
   * 获取窗口 Label
   */
  function getWindowLabel(
    canvasId: string,
    project = false
  ): string | undefined {
    return openWindows.value.get(labelFor(canvasId, project))?.label;
  }

  // 自动初始化
  initListeners();

  return {
    openWindows: readonly(openWindows),
    openPreviewWindow: openCanvasPreviewWindow,
    closePreviewWindow,
    closeAllWindows,
    isWindowOpen,
    getWindowLabel,
  };
}
