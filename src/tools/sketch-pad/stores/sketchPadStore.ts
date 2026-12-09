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

import { ref } from "vue";
import { defineStore } from "pinia";
import { useSketchSettings } from "../composables/useSketchSettings";
import { useSketchStorage } from "../composables/useSketchStorage";
import type { SketchProject } from "../types";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { customMessage } from "@/utils/customMessage";

const errorHandler = createModuleErrorHandler("SketchPad/Store");

export const useSketchPadStore = defineStore("sketchPad", () => {
  // ─── 项目索引（画廊用） ───
  const projects = ref<SketchProject[]>([]);

  // ─── 全局设置 ───
  const { settings, loadSettings, saveSettings, resetSettings } =
    useSketchSettings();

  // ─── 多实例管理预留 ───
  const activeSessionId = ref<string | null>(null);

  // ─── 存储引擎 ───
  const storage = useSketchStorage();

  // ─── 项目级操作 ───

  /** 同步索引与实际目录状态 */
  async function syncIndex(): Promise<void> {
    await errorHandler.wrapAsync(
      async () => {
        const index = await storage.syncIndex();
        projects.value = index.projects;
      },
      { userMessage: "同步画板项目失败，请检查索引文件后重试" }
    );
  }

  /** 加载索引 */
  async function loadIndex(): Promise<void> {
    await errorHandler.wrapAsync(
      async () => {
        const index = await storage.loadIndex();
        projects.value = index.projects;
      },
      { userMessage: "加载画板项目失败，请检查索引文件后重试" }
    );
  }

  /** 删除项目 */
  async function deleteProject(id: string): Promise<boolean> {
    const success = await storage.deleteProject(id);
    if (success) {
      projects.value = projects.value.filter((p) => p.id !== id);
      customMessage.success("删除成功");
    }
    return !!success;
  }

  /** 重命名项目 */
  async function renameProject(id: string, newName: string): Promise<boolean> {
    const result = await errorHandler.wrapAsync(
      async () => {
        const manifest = await storage.loadProject(id);
        if (!manifest) return false;

        manifest.project.name = newName;
        manifest.project.updatedAt = new Date().toISOString();

        // 更新本地索引
        const idx = projects.value.findIndex((p) => p.id === id);
        if (idx !== -1) {
          projects.value[idx].name = newName;
          projects.value[idx].updatedAt = manifest.project.updatedAt;
        }

        // 注意：完整保存需要 canvases 和 stage，这里只更新 manifest
        // 实际的 manifest 写入由调用方在编辑器上下文中完成
        // 这里仅更新索引
        const index = await storage.loadIndex();
        projects.value = index.projects;
        return true;
      },
      { userMessage: "重命名项目失败" }
    );

    if (result) {
      customMessage.success("重命名成功");
    }
    return !!result;
  }

  return {
    // 状态
    projects,
    settings,
    activeSessionId,

    // 项目操作
    syncIndex,
    loadIndex,
    deleteProject,
    renameProject,

    // 设置操作
    loadSettings,
    saveSettings,
    resetSettings,

    // 存储引擎（供 session 内部使用）
    storage,
  };
});
