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

import { defineStore } from "pinia";
import { listen } from "@/platform/native/events";
import { ref, computed, h } from "vue";
import { useLocalStorage } from "@vueuse/core";
import type {
  CanvasListItem,
  CanvasFileNode,
} from "../../../shared/canvas/types";
import { DEFAULT_CANVAS_CONFIG } from "../config";
import type { CanvasConfig } from "../types/config";
import { createModuleLogger } from "@/utils/logger";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { Command } from "@/platform/native/shell";
import { revealItemInDir } from "@/platform/native/opener";
import { openCanvasPreviewWindow } from "../composables/useCanvasWindowManager";
import { useCanvasStorage } from "../composables/useCanvasStorage";

import { backendCanvasProjectsClient } from "@/services/backend-canvas-projects-client";
import type {
  CanvasProjectCatalog,
  CanvasTemplateOption,
  CanvasProjectRecovery,
} from "@/shared/canvas/projects";
import { ElMessageBox } from "element-plus";
import { backendCanvasFilesClient } from "@/services/backend-canvas-files-client";

import { customMessage } from "@/utils/customMessage";
import { reportCanvasError } from "../utils/reportError";

const logger = createModuleLogger("Canvas/Store");
const errorHandler = createModuleErrorHandler("Canvas/Store");

// 文件变更事件 system
type FileChangeHandler = (canvasId: string, filepath: string) => void;
const fileChangeHandlers = new Set<FileChangeHandler>();

export const useCanvasStore = defineStore("canvas", () => {
  const storage = useCanvasStorage();

  // --- 状态 ---

  // 所有画布列表
  const canvasList = ref<CanvasListItem[]>([]);
  // 当前激活的画布 ID
  const activeCanvasId = ref<string | null>(null);
  // 当前正在编辑的文件路径
  const activeFile = ref<string | null>(null);
  // 未提交的文件状态，按画布隔离：canvasId -> (filepath -> status)
  const dirtyFilesByCanvas = ref<Map<string, Map<string, string>>>(new Map());
  const emptyDirtyFiles = new Map<string, string>();
  // 兼容现有界面：默认暴露当前激活画布的变更状态。
  const dirtyFiles = computed(
    () =>
      dirtyFilesByCanvas.value.get(activeCanvasId.value || "") ||
      emptyDirtyFiles
  );
  // 是否正在加载
  const isLoading = ref(false);

  // --- 配置 ---
  const config = useLocalStorage<CanvasConfig>("aio-canvas-config", {
    ...DEFAULT_CANVAS_CONFIG,
  });

  /**
   * 重置配置
   */
  function resetConfig() {
    config.value = { ...DEFAULT_CANVAS_CONFIG };
  }

  // --- 子模块 ---
  const projectCatalog = ref<CanvasProjectCatalog | null>(null);
  const pendingCommands = new Map<
    string,
    { method: string; args: Record<string, string>; id: string }
  >();
  const pendingCreation = ref<{
    name: string;
    templateKey: string;
    templateRevision: string;
  } | null>(null);
  async function command(
    slot: string,
    method: string,
    args: Record<string, string>
  ) {
    const previous = pendingCommands.get(slot);
    if (
      previous &&
      (previous.method !== method || previous.args.action !== args.action)
    )
      throw new Error("上次操作结果待确认，请先重试原操作");
    const pending = previous ?? {
      method,
      args: { ...args },
      id: crypto.randomUUID(),
    };
    pendingCommands.set(slot, pending);
    try {
      const receipt = await backendCanvasProjectsClient.execute(
        pending.method,
        pending.args,
        pending.id
      );
      pendingCommands.delete(slot);
      return receipt;
    } catch (error) {
      if ((error as { taskSnapshot?: unknown })?.taskSnapshot)
        pendingCommands.delete(slot);
      throw error;
    }
  }
  async function refreshProjectsAfterReceipt() {
    try {
      await loadCanvasList();
    } catch (error) {
      logger.warn("项目已保存，列表刷新失败", error);
      customMessage.warning("项目已保存，请刷新列表查看");
    }
  }

  // --- 计算属性 ---

  // 当前激活的画布对象
  const activeCanvas = computed(() =>
    canvasList.value.find((c) => c.metadata.id === activeCanvasId.value)
  );

  // 当前激活画布是否有未提交的更改
  const hasPendingChanges = computed(() => dirtyFiles.value.size > 0);

  function getDirtyFiles(canvasId: string): Map<string, string> {
    return dirtyFilesByCanvas.value.get(canvasId) || emptyDirtyFiles;
  }

  // 外部编辑器（例如 VS Code）修改项目文件时的监听状态。
  let watchedCanvasId: string | null = null;
  let stopCanvasFileWatch: (() => void) | null = null;
  let externalChangeTimer: ReturnType<typeof setTimeout> | null = null;

  function stopWatchingCanvasFiles() {
    stopCanvasFileWatch?.();
    stopCanvasFileWatch = null;
    watchedCanvasId = null;
    if (externalChangeTimer) {
      clearTimeout(externalChangeTimer);
      externalChangeTimer = null;
    }
  }

  async function startWatchingCanvasFiles(canvasId: string) {
    if (watchedCanvasId === canvasId && stopCanvasFileWatch) return;

    stopWatchingCanvasFiles();
    try {
      const unlisten = await listen("canvas-files://changed", () => {
        if (activeCanvasId.value !== canvasId) return;
        if (externalChangeTimer) clearTimeout(externalChangeTimer);
        externalChangeTimer = setTimeout(() => {
          externalChangeTimer = null;
          void refreshGitStatus(canvasId).catch((error) =>
            logger.warn("画布 Git 状态刷新失败", error)
          );
          emitFileChanged(canvasId, "*");
        }, 300);
      });
      if (activeCanvasId.value !== canvasId) {
        unlisten();
        return;
      }
      stopCanvasFileWatch = unlisten;
      watchedCanvasId = canvasId;
    } catch (error) {
      logger.warn("启动画布文件监听失败", { canvasId, error });
    }
  }

  // --- Actions ---

  /**
   * 注册文件变更监听器
   */
  function onFileChanged(handler: FileChangeHandler) {
    fileChangeHandlers.add(handler);
    return () => fileChangeHandlers.delete(handler);
  }

  /**
   * 发送文件变更事件
   */
  function emitFileChanged(canvasId: string, filepath: string) {
    fileChangeHandlers.forEach((handler) => handler(canvasId, filepath));
  }

  /**
   * 刷新 Git 状态
   */
  async function refreshGitStatus(canvasId: string) {
    const matrix = await backendCanvasProjectsClient.gitStatus(canvasId);

    const dirty = new Map<string, string>();
    if (matrix) {
      for (const [filepath, head, workdir, stage] of matrix) {
        if (head !== workdir || stage !== head) {
          if (head === 0 && workdir === 2) dirty.set(filepath, "new");
          else if (head === 1 && workdir === 2) dirty.set(filepath, "modified");
          else if (head === 1 && workdir === 0) dirty.set(filepath, "deleted");
          else dirty.set(filepath, "modified");
        }
      }
    }
    const nextDirtyFilesByCanvas = new Map(dirtyFilesByCanvas.value);
    nextDirtyFilesByCanvas.set(canvasId, dirty);
    dirtyFilesByCanvas.value = nextDirtyFilesByCanvas;

    // 更新列表中的状态
    const item = canvasList.value.find((c) => c.metadata.id === canvasId);
    if (item) {
      item.dirtyFileCount = dirty.size;
      if (dirty.size > 0) {
        if (item.status === "idle") item.status = "dirty";
      } else {
        if (item.status === "dirty") item.status = "open";
      }

      // 顺便更新文件总数（如果发生了文件增删）
      const tree = (await backendCanvasFilesClient.state(canvasId)).files;
      const countFiles = (nodes: CanvasFileNode[]): number => {
        let count = 0;
        for (const node of nodes) {
          if (!node.isDirectory) count++;
          if (node.children) count += countFiles(node.children);
        }
        return count;
      };
      const totalCount = countFiles(tree);
      if (item.metadata.fileCount !== totalCount) {
        item.metadata.fileCount = totalCount;
      }
    }
  }

  /**
   * 加载所有画布列表
   */
  let listGeneration = 0;
  async function loadCanvasList() {
    const generation = ++listGeneration;
    isLoading.value = true;
    try {
      const catalog = await backendCanvasProjectsClient.list();
      if (generation !== listGeneration) return;
      projectCatalog.value = catalog;
      canvasList.value = catalog.projects.map((item) => ({
        ...item,
        status: item.metadata.id === activeCanvasId.value ? "open" : "idle",
      }));
      if (
        activeCanvasId.value &&
        !canvasList.value.some(
          (item) =>
            item.metadata.id === activeCanvasId.value &&
            item.health !== "missing"
        )
      ) {
        activeCanvasId.value = null;
        activeFile.value = null;
        stopWatchingCanvasFiles();
      }
      // 如果有激活的画布，刷新其状态
      if (activeCanvasId.value) {
        await refreshGitStatus(activeCanvasId.value);
      }
    } finally {
      if (generation === listGeneration) isLoading.value = false;
    }
  }

  /**
   * 执行健康检查
   */
  async function performHealthCheck() {
    await loadCanvasList();
  }

  function suggestCanvasName(templateName: string) {
    const names = new Set(canvasList.value.map((item) => item.metadata.name));
    let name = templateName;
    for (let n = 2; names.has(name); n++) name = `${templateName} ${n}`;
    return name;
  }
  async function createCanvas(title?: string, template?: CanvasTemplateOption) {
    if (!pendingCreation.value) {
      const selected =
        template ??
        (await backendCanvasProjectsClient.templates()).templates.find(
          (item) => item.key === "builtin:blank-html"
        );
      if (!selected) throw new Error("默认模板缺失，请在画布面板检查模板资源");
      pendingCreation.value = {
        name: title ?? suggestCanvasName(selected.name),
        templateKey: selected.key,
        templateRevision: selected.revision,
      };
    }
    try {
      const receipt = await command("create", "create_canvas_project", {
        ...pendingCreation.value,
      });
      pendingCreation.value = null;
      const metadata = receipt.metadata;
      if (!metadata) throw new Error("项目创建回执缺少元数据，请刷新项目列表");
      await refreshProjectsAfterReceipt();
      try {
        await openCanvas(receipt.canvasId);
      } catch (error) {
        logger.warn("项目已创建，打开失败", error);
        customMessage.warning("项目已创建，请从列表重新打开");
      }
      return metadata;
    } catch (error) {
      if (!pendingCommands.has("create")) pendingCreation.value = null;
      throw error;
    }
  }

  /**
   * 打开画布
   */
  let openGeneration = 0;
  async function openCanvas(canvasId: string) {
    const generation = ++openGeneration;
    const previousSelection = activeCanvasId.value;

    // 重新读取元数据以确保信息最新
    const metadata = await storage.readCanvasMetadata(canvasId);
    if (
      generation !== openGeneration ||
      activeCanvasId.value !== previousSelection
    )
      return;
    if (!metadata)
      throw Object.assign(
        new Error("项目目录或元数据异常，请先在项目列表中修复"),
        { code: "CANVAS_PROJECT_INVALID" }
      );
    const item = canvasList.value.find((c) => c.metadata.id === canvasId);
    if (item) item.metadata = metadata;

    await activateCanvas(canvasId);
  }

  // 已打开的标签可以立即切换，后台再更新当前作品的版本状态。
  async function activateCanvas(canvasId: string | null) {
    const generation = ++openGeneration;
    activeCanvasId.value = canvasId;
    activeFile.value = null;
    stopWatchingCanvasFiles();
    if (!canvasId) return;
    await refreshGitStatus(canvasId);
    if (generation !== openGeneration || activeCanvasId.value !== canvasId)
      return;
    await startWatchingCanvasFiles(canvasId);
    if (generation !== openGeneration || activeCanvasId.value !== canvasId)
      return;

    // 更新列表中的状态
    canvasList.value.forEach((item) => {
      if (item.metadata.id === canvasId) {
        item.status = dirtyFiles.value.size > 0 ? "dirty" : "open";
      } else {
        item.status = "idle";
      }
    });
    logger.info("画布已打开", { canvasId });
  }

  /**
   * 打开并聚焦独立预览窗口
   */
  async function openPreviewWindow(canvasId: string) {
    // 1. 确保它是激活的
    if (activeCanvasId.value !== canvasId) {
      await openCanvas(canvasId);
    }

    await openCanvasPreviewWindow(canvasId);
  }

  /**
   * 删除画布
   */
  async function deleteCanvas(canvasId: string) {
    const snapshot = await backendCanvasProjectsClient.read(canvasId);
    try {
      await ElMessageBox.confirm(
        `将画布「${snapshot.metadata.name}」移到回收站？`,
        "删除画布",
        {
          confirmButtonText: "删除",
          cancelButtonText: "取消",
          type: "warning",
          lockScroll: false,
        }
      );
    } catch {
      return false;
    }
    await command("delete:" + canvasId, "change_canvas_project", {
      canvasId,
      expectedRevision: snapshot.revision,
      action: "delete",
    });
    if (watchedCanvasId === canvasId) stopWatchingCanvasFiles();
    if (activeCanvasId.value === canvasId) {
      activeCanvasId.value = null;
      activeFile.value = null;
    }
    const next = new Map(dirtyFilesByCanvas.value);
    next.delete(canvasId);
    dirtyFilesByCanvas.value = next;
    await refreshProjectsAfterReceipt();
    return true;
  }

  /**
   * 提交更改到物理磁盘并创建 Git 提交
   */
  async function checkpoint(
    canvasId: string,
    action: "commit" | "discard",
    message?: string
  ) {
    const snapshot = await backendCanvasProjectsClient.read(canvasId);
    if (action === "commit" && !pendingCommands.has("checkpoint:" + canvasId)) {
      const changes = await backendCanvasProjectsClient.gitStatus(canvasId);
      if (!changes.length) {
        customMessage.info("项目没有待提交的改动");
        return null;
      }
      try {
        const result = await ElMessageBox.prompt(
          h("div", [
            h(
              "p",
              `提交项目全部 ${changes.length} 个文件的改动。待审工作稿会继续保留。`
            ),
            h(
              "ul",
              {
                style: {
                  maxHeight: "32vh",
                  overflow: "auto",
                  overflowWrap: "anywhere",
                },
              },
              changes.map(([path, head, workdir]) =>
                h(
                  "li",
                  `${!workdir ? "删除" : !head ? "新增" : "修改"} · ${path}`
                )
              )
            ),
          ]),
          "保存项目版本",
          {
            lockScroll: false,
            confirmButtonText: "保存版本",
            cancelButtonText: "取消",
            inputPlaceholder: "版本说明",
            inputValue: message || `更新 ${changes.length} 个文件`,
            inputPattern: /\S/,
            inputErrorMessage: "请填写版本说明",
          }
        );
        message = result.value.trim();
      } catch {
        return null;
      }
    }
    if (action === "discard") {
      try {
        await ElMessageBox.confirm(
          "丢弃工作区更改并回到上次提交？操作前的项目会保留在恢复记录中。",
          "丢弃更改",
          { lockScroll: false, type: "warning" }
        );
      } catch {
        return null;
      }
    }
    await command("checkpoint:" + canvasId, "checkpoint_canvas_project", {
      canvasId,
      action,
      expectedRevision: snapshot.revision,
      ...(message ? { message } : {}),
    });
    emitFileChanged(canvasId, "*");
    await refreshProjectsAfterReceipt();
    return true;
  }
  async function commitChanges(canvasId: string, message?: string) {
    try {
      return await checkpoint(canvasId, "commit", message);
    } catch (error) {
      reportCanvasError(error, "保存更改失败");
      return null;
    }
  }
  async function discardChanges(canvasId: string) {
    try {
      return await checkpoint(canvasId, "discard");
    } catch (error) {
      reportCanvasError(error, "丢弃更改失败");
      return null;
    }
  }

  /**
   * 获取文件树
   */
  async function getFileTree(canvasId: string): Promise<CanvasFileNode[]> {
    const physicalTree = (await backendCanvasFilesClient.state(canvasId)).files;
    const dirty = getDirtyFiles(canvasId);

    const markStatus = (nodes: CanvasFileNode[]): CanvasFileNode[] => {
      return nodes.map((node) => ({
        ...node,
        status: (dirty.get(node.path) as any) || "clean",
        children: node.children ? markStatus(node.children) : undefined,
      }));
    };

    return markStatus(physicalTree);
  }

  /**
   * 修复项目
   */
  async function repairProject(
    canvasId: string,
    action: "remove_index" | "reindex" | "restore_metadata"
  ) {
    const snapshot = await backendCanvasProjectsClient.read(canvasId);
    let entryFile: string | undefined;
    if (action === "restore_metadata") {
      try {
        entryFile = (
          await ElMessageBox.prompt(
            "确认恢复后的入口文件，项目原有元数据会保留备份。",
            "恢复项目元数据",
            {
              inputValue: snapshot.metadata.entryFile,
              inputValidator: (value) => !!value.trim() || "请输入入口文件",
              lockScroll: false,
            }
          )
        ).value;
      } catch {
        return false;
      }
    }
    await command("repair:" + canvasId, "change_canvas_project", {
      canvasId,
      action,
      expectedRevision: snapshot.revision,
      ...(entryFile ? { entryFile } : {}),
    });
    await refreshProjectsAfterReceipt();
    return true;
  }
  async function restoreProject(recovery: CanvasProjectRecovery) {
    if (!recovery.revision) throw new Error("恢复目录已变化，请刷新后重试");
    try {
      await ElMessageBox.confirm(
        `恢复「${recovery.name}」？当前项目也会保留在恢复目录。`,
        "恢复画布",
        { lockScroll: false, type: "warning" }
      );
    } catch {
      return false;
    }
    await command("restore:" + recovery.operationId, "restore_canvas_project", {
      operationId: recovery.operationId,
      expectedRevision: recovery.revision,
    });
    await refreshProjectsAfterReceipt();
    return true;
  }
  async function emptyTrash() {
    const ids =
      projectCatalog.value?.recovery
        .filter((item) => item.status === "deleted")
        .map((item) => item.operationId) ?? [];
    if (!ids.length) return 0;
    try {
      await ElMessageBox.confirm(
        `永久删除回收站中的 ${ids.length} 个画布及其文件？清空后无法恢复。`,
        "清空回收站",
        {
          lockScroll: false,
          type: "warning",
          confirmButtonText: "永久删除",
          cancelButtonText: "取消",
        }
      );
    } catch {
      return 0;
    }
    try {
      return await backendCanvasProjectsClient.emptyTrash(ids);
    } finally {
      await loadCanvasList();
    }
  }
  async function inspectRecovery(recovery: CanvasProjectRecovery) {
    const location = await backendCanvasProjectsClient.recoveryLocation(
      recovery.operationId
    );
    if (!location) throw new Error("保留文件已移动，请扫描后重试");
    await revealItemInDir(location);
  }
  async function rebuildIndex() {
    const catalog = projectCatalog.value;
    if (!catalog) return false;
    try {
      await ElMessageBox.confirm(
        "将根据可读取的项目重建索引。当前索引会保留备份，请先检查列表中的异常项目。",
        "重建项目索引",
        { lockScroll: false, type: "warning" }
      );
    } catch {
      return false;
    }
    await command("rebuild", "rebuild_canvas_index", {
      expectedRevision: catalog.revision,
    });
    await refreshProjectsAfterReceipt();
    return true;
  }

  /**
   * 在 VSCode 中打开画布项目
   */
  async function openInVSCode(canvasId: string) {
    return await errorHandler.wrapAsync(
      async () => {
        if (!config.value.vscodePath) {
          customMessage.warning("请先在设置中配置 VSCode 路径");
          return;
        }

        const basePath = await storage.getCanvasBasePath(canvasId);
        logger.info("正在 VSCode 中打开项目", {
          canvasId,
          basePath,
          vscodePath: config.value.vscodePath,
        });

        // 使用 Command 启动 VSCode
        // 注意：code.cmd / code.exe 后面跟路径即可
        const command = Command.create(config.value.vscodePath, [basePath]);
        const child = await command.spawn();

        logger.info("VSCode 已启动", { pid: child.pid });
        customMessage.success("正在打开 VSCode...");
      },
      { userMessage: "打开 VSCode 失败，请检查路径配置是否正确" }
    );
  }

  return {
    canvasList,
    activeCanvasId,
    activeFile,
    dirtyFiles,
    getDirtyFiles,
    isLoading,
    activeCanvas,
    hasPendingChanges,
    onFileChanged,
    emitFileChanged,
    refreshGitStatus,
    loadCanvasList,
    projectCatalog,
    pendingCreation,
    suggestCanvasName,
    emptyTrash,
    restoreProject,
    inspectRecovery,
    rebuildIndex,
    createCanvas,
    openCanvas,
    activateCanvas,
    openPreviewWindow,
    deleteCanvas,
    commitChanges,
    discardChanges,
    getFileTree,
    repairProject,
    performHealthCheck,
    openInVSCode,
    // 运行时错误管理（转发子模块）
    // 配置
    config,
    resetConfig,
  };
});
