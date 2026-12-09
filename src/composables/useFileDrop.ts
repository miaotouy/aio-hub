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

import { ref, onMounted, onUnmounted, isRef, type Ref, watch } from "vue";
import { getCurrentWebview } from "@/platform/native/webview";
import { listen, type EventCallback } from "@/platform/native/events";
import { isElectronRuntime } from "@/platform/core/env";
import { invoke } from "@/platform/native/core";
import { parsePathsFromDataTransfer } from "@/utils/fileDropPaths";
import { customMessage } from "@/utils/customMessage";
import { createModuleErrorHandler } from "@/utils/errorHandler";

// 创建模块日志记录器
const errorHandler = createModuleErrorHandler("useFileDrop");

// 拖放选项接口
export interface FileDropOptions {
  // 元素引用或选择器
  element?: Ref<HTMLElement | undefined> | string;
  // 是否只接受目录
  directoryOnly?: boolean;
  // 是否只接受文件
  fileOnly?: boolean;
  // 是否接受多个文件
  multiple?: boolean;
  // 文件类型过滤
  accept?: string[];
  // accept 仅作为已知格式提示，未知扩展名继续交给调用方验证
  allowUnknownExtensions?: boolean;
  // 自动执行回调
  autoProcess?: boolean;
  // 成功回调
  onDrop?: (paths: string[]) => void | Promise<void>;
  // 按住 Alt 时仅交付路径，跳过文件导入。
  onPathsOnly?: (paths: string[]) => void | Promise<void>;
  // 成功回调（返回 File 对象，适用于无拦截器时的系统拖放）
  onFiles?: (files: File[]) => void | Promise<void>;
  // Electron 同时可取得路径与 File 时，设为 false 优先交给 onDrop。
  preferFileObjects?: boolean;
  // 拖入回调
  onDragEnter?: () => void;
  // 拖出回调
  onDragLeave?: () => void;
  // 错误回调
  onError?: (error: string) => void;
  // 自定义验证函数
  validator?: (paths: string[]) => Promise<boolean> | boolean;
  // 是否禁用
  disabled?: Ref<boolean> | boolean;
  // 是否静默处理错误（不弹窗提示）
  silent?: boolean;
}

// 拖放状态接口
export interface FileDropState {
  isDraggingOver: Ref<boolean>;
  isPathOnlyDrop: Ref<boolean>;
  isProcessing: Ref<boolean>;
  lastDroppedPaths: Ref<string[]>;
}

interface ListenerBatch {
  active: boolean;
  cleanups: (() => void)[];
}

/**
 * 文件拖放组合式函数
 *
 * === 设计架构：双信号融合 (Dual-Signal Fusion) ===
 *
 * 在 Tauri 环境中，文件拖放可能通过两条路径到达：
 *
 * 路径 A - H5 原生事件：当 H5 兼容模式启用时（disableDragDropHandler=true），
 *   HTML5 原生 dragenter/dragover/dragleave/drop 事件正常触发。
 *   - 优点：DOM 级别精准，即时响应，isDraggingOver 状态极其灵敏。
 *   - 缺点：drop 时通过 e.dataTransfer.files 只能拿到文件名、大小和 MIME 类型，
 *           拿不到文件系统绝对路径；需要通过 onFiles 走字节导入。
 *
 * 路径 B - Tauri 窗口级事件（默认路径优先模式）：
 *   - custom-drag-enter/custom-drag-over/custom-drag-leave（通过 Tauri 事件系统）
 *     只会在 Tauri 拖拽拦截器启用时触发。
 *   - getCurrentWebview().onDragDropEvent（Tauri v2 最底层 Webview 拖放事件）
 *     在 Tauri 拖拽拦截器启用时携带绝对路径；禁用拦截器后不能依赖它补路径。
 *
 * === 延迟融合去重算法 (Delayed Fusion & Deduplication) ===
 *
 * 当用户松开鼠标进行 Drop 时：
 *
 *   [用户松开鼠标 (Drop)]
 *        │
 *        ├─► H5 原生 drop 触发 ──► 有 onFiles? ──► 使用 File[] 导入 ✅
 *        │                         │
 *        │                         └─► 无 onFiles 时解析文件名并挂起 50ms ⏳
 *        │                                          │
 *        │                                    (50ms 内 Tauri drop 触发?)
 *        │                                          ▼
 *        └─► Tauri webview-file-drop 触发 ────► 取消挂起 ──► 使用绝对路径执行 onDrop! ✅
 *                                                   │
 *                                              (未触发?)
 *                                                   ▼
 *                                             提示无法获取绝对路径
 *
 * 对于 isDraggingOver 状态：H5 原生 dragenter/dragleave 用于精准控显，Tauri 事件作为兜底补充，
 * 两者互不干扰，让 isDraggingOver 始终保持最准确的值。
 *
 * @param options 拖放选项
 * @returns 拖放状态和方法
 */
export function useFileDrop(options: FileDropOptions = {}) {
  // 状态
  const isDraggingOver = ref(false);
  const isPathOnlyDrop = ref(false);
  const isProcessing = ref(false);
  const lastDroppedPaths = ref<string[]>([]);

  const updateAltKey = (event: { altKey?: boolean }) => {
    if (typeof event.altKey === "boolean") {
      isPathOnlyDrop.value = !!options.onPathsOnly && event.altKey;
    }
  };

  let disposed = false;
  let listenerBatch: ListenerBatch | null = null;

  // 迟到的注销句柄仍归原批次所有，清理后立即释放。
  const trackListener = (batch: ListenerBatch, unlisten: () => void) => {
    if (batch.active) batch.cleanups.push(unlisten);
    else unlisten();
  };
  const listenInBatch = async (
    batch: ListenerBatch,
    event: string,
    callback: EventCallback<unknown>
  ) => {
    trackListener(batch, await listen(event, callback));
  };

  // H5 原生事件监听器
  const nativeListenerCleanups: (() => void)[] = [];

  // ==================== 延迟融合去重状态 ====================
  // 当 H5 原生 drop 触发时，如果 pendingPaths 不为空，说明 Tauri drop 即将到来
  let pendingResolve: ((paths: string[]) => void) | null = null;
  let pendingTimer: ReturnType<typeof setTimeout> | null = null;
  const FUSION_WAIT_MS = 50; // 等待 Tauri 路径的毫秒数

  // Electron preload 在捕获阶段交付路径；消费标记保留到同次 DOM 冒泡结束。
  // onDrop 可能在两次回调之间完成，isProcessing 无法用于判断这是否是同一次拖放。
  let handledElectronDropTimer: ReturnType<typeof setTimeout> | null = null;
  const clearHandledElectronDrop = () => {
    if (handledElectronDropTimer !== null) {
      clearTimeout(handledElectronDropTimer);
      handledElectronDropTimer = null;
    }
  };

  /**
   * 挂起一个新的 drop 等待（延迟融合）
   * 返回一个 Promise，在 Tauri 路径到达或超时时 resolve
   */
  const createPendingDrop = (paths: string[]): Promise<string[]> => {
    // 清除任何之前的挂起
    clearPendingDrop();
    console.log("[useFileDrop] 创建挂起等待 Tauri 绝对路径, 初始路径:", paths);

    return new Promise<string[]>((resolve) => {
      pendingResolve = resolve;
      pendingTimer = setTimeout(() => {
        console.warn(
          "[useFileDrop] 等待 Tauri 绝对路径超时 (50ms), 降级使用初始路径:",
          paths
        );
        // 超时：使用当前路径（可能是文件名或已解析到的路径）
        const savedPaths = [...paths];
        pendingResolve = null;
        pendingTimer = null;
        resolve(savedPaths);
      }, FUSION_WAIT_MS);
    });
  };

  /**
   * 完成挂起的 drop（接收到 Tauri 路径）
   */
  const resolvePendingDrop = (paths: string[]): boolean => {
    if (pendingResolve) {
      console.log("[useFileDrop] 成功融合 Tauri 绝对路径:", paths);
      const savedPaths = [...paths];
      const resolve = pendingResolve;
      pendingResolve = null;
      if (pendingTimer) {
        clearTimeout(pendingTimer);
        pendingTimer = null;
      }
      resolve(savedPaths);
      return true;
    } else {
      console.log(
        "[useFileDrop] 收到 Tauri 绝对路径，但没有挂起的 H5 drop 任务:",
        paths
      );
      return false;
    }
  };

  /**
   * 清除挂起的 drop
   */
  const clearPendingDrop = () => {
    if (pendingTimer) {
      clearTimeout(pendingTimer);
      pendingTimer = null;
    }
    const resolve = pendingResolve;
    pendingResolve = null;
    resolve?.([]);
  };

  const clearDragState = () => {
    const wasDragging = isDraggingOver.value;
    isDraggingOver.value = false;
    isPathOnlyDrop.value = false;
    clearPendingDrop();
    if (wasDragging) options.onDragLeave?.();
  };

  // 辅助函数：判断位置是否在元素内
  const isPositionInRect = (
    position: { x: number; y: number },
    rect: DOMRect
  ) => {
    const ratio = window.devicePixelRatio || 1;
    return (
      position.x >= rect.left * ratio &&
      position.x <= rect.right * ratio &&
      position.y >= rect.top * ratio &&
      position.y <= rect.bottom * ratio
    );
  };

  // 获取目标元素
  const getTargetElement = (): HTMLElement | null => {
    if (!options.element) return null;

    if (typeof options.element === "string") {
      return document.querySelector(options.element) as HTMLElement;
    }

    const val = options.element.value;
    if (!val) return null;

    // 兼容 Vue 组件实例，获取其根 DOM 元素
    if (typeof val === "object" && "$el" in val) {
      return (val as any).$el || null;
    }

    return val as HTMLElement;
  };

  // 检查是否禁用
  const isDisabled = () => {
    if (options.disabled === undefined) return false;
    if (typeof options.disabled === "boolean") return options.disabled;
    return options.disabled.value;
  };

  // 验证文件路径
  const validatePaths = async (paths: string[]): Promise<string[]> => {
    // 验证文件数量
    if (!options.multiple && paths.length > 1) {
      paths = [paths[0]];
      if (!options.silent) {
        customMessage.warning("只能选择一个文件，已自动选择第一个");
      }
    }

    const validPaths: string[] = [];

    for (const path of paths) {
      let isValid = true;

      // 检查是否为目录
      if (options.directoryOnly || options.fileOnly) {
        try {
          const isDir = await invoke<boolean>("is_directory", { path });

          if (options.directoryOnly && !isDir) {
            if (!options.silent) customMessage.warning(`请拖入文件夹: ${path}`);
            isValid = false;
          } else if (options.fileOnly && isDir) {
            if (!options.silent) customMessage.warning(`请拖入文件: ${path}`);
            isValid = false;
          }
        } catch (error) {
          errorHandler.handle(error, {
            userMessage: "检查路径类型失败",
            context: { path },
            showToUser: false,
          });
          // 如果检查失败，仍然添加路径
        }
      }

      // 检查文件扩展名
      if (options.accept && options.accept.length > 0 && isValid) {
        const ext = path.substring(path.lastIndexOf(".")).toLowerCase();
        const isSupported = options.accept.some((acceptedExt) => {
          const normalized = acceptedExt.toLowerCase();
          return normalized.startsWith(".")
            ? ext === normalized
            : ext === `.${normalized}`;
        });

        if (!isSupported && !options.allowUnknownExtensions) {
          if (!options.silent)
            customMessage.warning(`不支持的文件类型: ${ext}`);
          isValid = false;
        }
      }

      if (isValid) {
        validPaths.push(path);
      }
    }

    // 自定义验证
    if (validPaths.length > 0 && options.validator) {
      const isValid = await options.validator(validPaths);
      if (!isValid) {
        return [];
      }
    }

    return validPaths;
  };

  const validateFiles = (files: File[]): File[] => {
    if (options.directoryOnly) {
      if (!options.silent) {
        customMessage.warning("当前拖放方式无法获取文件夹路径，请使用路径选择");
      }
      return [];
    }

    let validFiles = [...files];
    if (!options.multiple && validFiles.length > 1) {
      validFiles = [validFiles[0]];
      if (!options.silent) {
        customMessage.warning("只能选择一个文件，已自动选择第一个");
      }
    }

    if (options.accept && options.accept.length > 0) {
      validFiles = validFiles.filter((file) => {
        const lowerName = file.name.toLowerCase();
        const mimeType = file.type.toLowerCase();
        const isSupported = options.accept!.some((accepted) => {
          const normalized = accepted.toLowerCase();
          if (normalized.endsWith("/*")) {
            return mimeType.startsWith(normalized.slice(0, -1));
          }
          if (normalized.includes("/")) {
            return mimeType === normalized;
          }
          const ext = normalized.startsWith(".")
            ? normalized
            : `.${normalized}`;
          return lowerName.endsWith(ext);
        });

        if (!isSupported && !options.silent) {
          const ext = file.name.includes(".")
            ? file.name.substring(file.name.lastIndexOf(".")).toLowerCase()
            : file.type || "未知类型";
          customMessage.warning(`不支持的文件类型: ${ext}`);
        }

        return isSupported;
      });
    }

    return validFiles;
  };

  // 处理文件拖放（入口，可能由 H5 或 Tauri 触发）
  const handleFileDrop = async (
    paths: string[],
    pathsOnly = isPathOnlyDrop.value
  ) => {
    if (isProcessing.value) return;

    try {
      isProcessing.value = true;
      isPathOnlyDrop.value = false;

      // 验证路径
      const validPaths = await validatePaths(paths);
      if (validPaths.length === 0) {
        return;
      }

      // 保存最后拖放的路径
      lastDroppedPaths.value = validPaths;

      // 触发回调
      if (pathsOnly && options.onPathsOnly) {
        await options.onPathsOnly(validPaths);
      } else if (options.onDrop) {
        await options.onDrop(validPaths);
      }

      // 显示成功消息
      if (options.autoProcess) {
        const message =
          validPaths.length === 1
            ? `已添加: ${validPaths[0].split(/[/\\]/).pop()}`
            : `已添加 ${validPaths.length} 个项目`;
        customMessage.success(message);
      }
    } catch (error: any) {
      errorHandler.error(error, "处理拖放文件失败", { context: { paths } });
      const errorMsg = error.toString();
      if (options.onError) {
        options.onError(errorMsg);
      }
    } finally {
      isProcessing.value = false;
    }
  };

  const handleFilesDrop = async (files: File[]) => {
    if (isProcessing.value || !options.onFiles) return;

    try {
      isProcessing.value = true;

      const validFiles = validateFiles(files);
      if (validFiles.length === 0) {
        return;
      }

      lastDroppedPaths.value = validFiles.map((file) => file.name);
      await options.onFiles(validFiles);

      if (options.autoProcess) {
        const message =
          validFiles.length === 1
            ? `已添加: ${validFiles[0].name}`
            : `已添加 ${validFiles.length} 个项目`;
        customMessage.success(message);
      }
    } catch (error: any) {
      errorHandler.error(error, "处理拖放文件失败", {
        context: { files: files.map((file) => file.name) },
      });
      const errorMsg = error.toString();
      if (options.onError) {
        options.onError(errorMsg);
      }
    } finally {
      isProcessing.value = false;
    }
  };

  // ==================== H5 原生事件处理器 ====================
  const cleanupNativeListeners = () => {
    nativeListenerCleanups.splice(0).forEach((cleanup) => cleanup());
  };

  const setupNativeListeners = () => {
    cleanupNativeListeners();
    if (disposed) return;
    const element = getTargetElement();
    if (!element) return;

    const handleDragEnter = (e: DragEvent) => {
      if (isDisabled()) return;
      updateAltKey(e);
      e.preventDefault();
      if (!isDraggingOver.value) {
        isDraggingOver.value = true;
        options.onDragEnter?.();
      }
    };

    const handleDragOver = (e: DragEvent) => {
      if (isDisabled()) return;
      updateAltKey(e);
      e.preventDefault();
      // 导入优先使用复制语义，避免 copy-only 来源被浏览器取消 drop。
      if (e.dataTransfer) {
        const allowed = e.dataTransfer.effectAllowed;
        const canLink = [
          "all",
          "uninitialized",
          "link",
          "copyLink",
          "linkMove",
        ].includes(allowed);
        e.dataTransfer.dropEffect =
          isPathOnlyDrop.value && canLink
            ? "link"
            : allowed === "move" || allowed === "linkMove"
              ? "move"
              : "copy";
      }
    };

    const handleDragLeave = (e: DragEvent) => {
      if (isDisabled()) return;
      // 只在真正离开元素时触发（而不是进入子元素时）
      if (!element.contains(e.relatedTarget as Node)) {
        isDraggingOver.value = false;
        isPathOnlyDrop.value = false;
        options.onDragLeave?.();
      }
    };

    const handleNativeDrop = async (e: DragEvent) => {
      if (handledElectronDropTimer !== null) {
        clearHandledElectronDrop();
        e.preventDefault();
        return;
      }
      if (isProcessing.value) return;
      if (isDisabled()) {
        e.preventDefault();
        console.log("[useFileDrop] H5 原生 drop 触发，但组件已禁用");
        return;
      }
      e.preventDefault();
      updateAltKey(e);
      const pathsOnly = isPathOnlyDrop.value;
      isPathOnlyDrop.value = false;
      isDraggingOver.value = false;
      options.onDragLeave?.();

      console.log("[useFileDrop] H5 原生 drop 触发");

      // 尝试获取文件名或路径
      const dt = e.dataTransfer;
      if (!dt) {
        console.log("[useFileDrop] H5 原生 drop 触发，但 dataTransfer 为空");
        return;
      }

      // 1. 尝试从 DataTransfer 中解析绝对路径
      const parsedPaths = parsePathsFromDataTransfer(dt);
      console.log("[useFileDrop] H5 原生 drop 解析到的绝对路径:", parsedPaths);

      // 2. 尝试从 files 获取文件名
      const droppedFiles: File[] = [];
      const fileNames: { name: string; size: number; type: string }[] = [];
      if (dt.files && dt.files.length > 0) {
        for (let i = 0; i < dt.files.length; i++) {
          const f = dt.files[i];
          droppedFiles.push(f);
          fileNames.push({
            name: f.name,
            size: f.size,
            type: f.type || "未知",
          });
        }
      }
      console.log("[useFileDrop] H5 原生 drop 获取到的文件名列表:", fileNames);

      // 如果解析到了绝对路径，直接使用（通常是 VSCode 等编辑器拖拽）
      if (parsedPaths.length > 0) {
        console.log(
          "[useFileDrop] H5 原生 drop 直接使用解析到的绝对路径:",
          parsedPaths
        );
        await handleFileDrop(parsedPaths, pathsOnly);
        return;
      }

      // 禁用 Tauri 拦截后，系统拖放只能通过 H5 拿到 File 对象，不能拿到绝对路径。
      if (droppedFiles.length > 0 && options.onFiles && !pathsOnly) {
        console.log("[useFileDrop] H5 原生 drop 使用 File 对象处理");
        await handleFilesDrop(droppedFiles);
        return;
      }

      // 如果只有文件名，等待可能存在的 Tauri 路径；超时后不要把文件名当路径使用。
      if (fileNames.length > 0) {
        const paths = fileNames.map((f) => f.name);
        const finalPaths = await createPendingDrop(paths);
        if (!finalPaths.length) return;

        console.log(
          "[useFileDrop] H5 原生 drop 挂起等待结束，最终路径:",
          finalPaths
        );
        const resolvedToRealPaths =
          finalPaths.length > 0 &&
          (finalPaths.length !== paths.length ||
            finalPaths.some((path, index) => path !== paths[index]));

        if (resolvedToRealPaths) {
          await handleFileDrop(finalPaths, pathsOnly);
        } else {
          const message =
            "当前拖放只能读取文件名，无法获取文件绝对路径，请使用文件选择器添加";
          console.warn("[useFileDrop]", message, paths);
          options.onError?.(message);
          if (!options.silent) {
            customMessage.warning(message);
          }
        }
        return;
      }

      console.log("[useFileDrop] H5 原生 drop 未获取到任何有效文件或路径");
    };

    element.addEventListener("dragenter", handleDragEnter);
    element.addEventListener("dragover", handleDragOver);
    element.addEventListener("dragleave", handleDragLeave);
    element.addEventListener("drop", handleNativeDrop);

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") clearDragState();
      else updateAltKey(event);
    };
    window.addEventListener("keydown", handleEscape);
    window.addEventListener("keyup", updateAltKey);
    window.addEventListener("blur", clearDragState);

    nativeListenerCleanups.push(() => {
      element.removeEventListener("dragenter", handleDragEnter);
      element.removeEventListener("dragover", handleDragOver);
      element.removeEventListener("dragleave", handleDragLeave);
      element.removeEventListener("drop", handleNativeDrop);
      window.removeEventListener("keydown", handleEscape);
      window.removeEventListener("keyup", updateAltKey);
      window.removeEventListener("blur", clearDragState);
    });
  };

  // ==================== Tauri 事件监听器 ====================
  const setupTauriCustomListeners = async (batch: ListenerBatch) => {
    // 监听拖动进入事件
    if (!batch.active) return;
    await listenInBatch(batch, "custom-drag-enter", (event: any) => {
      if (!batch.active || isDisabled()) return;

      const element = getTargetElement();
      if (!element) return;

      const { position } = event.payload;
      updateAltKey(event.payload);
      const rect = element.getBoundingClientRect();

      if (isPositionInRect(position, rect)) {
        isDraggingOver.value = true;
        options.onDragEnter?.();
      }
    });

    // 监听拖动移动事件
    if (!batch.active) return;
    await listenInBatch(batch, "custom-drag-over", (event: any) => {
      if (!batch.active || isDisabled()) return;

      const element = getTargetElement();
      if (!element) return;

      const { position } = event.payload;
      updateAltKey(event.payload);
      const rect = element.getBoundingClientRect();
      const isInside = isPositionInRect(position, rect);

      if (isInside !== isDraggingOver.value) {
        isDraggingOver.value = isInside;
        if (!isInside) {
          options.onDragLeave?.();
        }
      }
    });

    // 监听拖动离开事件
    if (!batch.active) return;
    await listenInBatch(batch, "custom-drag-leave", () => {
      if (!batch.active || isDisabled()) return;

      isDraggingOver.value = false;
      isPathOnlyDrop.value = false;
      options.onDragLeave?.();
    });

    // 监听文件放下事件
    if (!batch.active) return;
    await listenInBatch(batch, "custom-file-drop", async (event: any) => {
      if (!batch.active || isDisabled()) return;

      const element = getTargetElement();
      if (!element) return;

      const { paths, position } = event.payload;
      updateAltKey(event.payload);
      const pathsOnly = isPathOnlyDrop.value;
      isPathOnlyDrop.value = false;

      // 清除高亮状态
      isDraggingOver.value = false;

      if (!paths || paths.length === 0) {
        return;
      }

      const rect = element.getBoundingClientRect();
      if (isPositionInRect(position, rect)) {
        if (!resolvePendingDrop(paths)) await handleFileDrop(paths, pathsOnly);
      }
    });
  };

  // ==================== Tauri webview.onDragDropEvent 监听器 ====================
  const setupWebviewDragDropListener = async (batch: ListenerBatch) => {
    try {
      if (!batch.active) return;
      const webview = getCurrentWebview();
      console.log(
        "[useFileDrop] 成功获取当前 Webview 实例，开始注册 onDragDropEvent"
      );

      const unlisten = await webview.onDragDropEvent((event: any) => {
        if (!batch.active) return;
        const { type, position, paths } = event.payload || {};
        updateAltKey(event.payload || {});
        console.log(
          `[useFileDrop] Webview 拖放事件触发: type=${type}, paths=`,
          paths,
          "position=",
          position
        );

        if (isDisabled()) {
          console.log("[useFileDrop] Webview 拖放事件触发，但组件已禁用");
          return;
        }

        const element = getTargetElement();
        if (!element) {
          console.log(
            "[useFileDrop] Webview 拖放事件触发，但未找到目标 DOM 元素"
          );
          return;
        }

        const coords = position
          ? { x: position.x, y: position.y }
          : { x: 0, y: 0 };

        if (type === "enter") {
          const rect = element.getBoundingClientRect();
          const isInside = isPositionInRect(coords, rect);
          console.log(
            "[useFileDrop] Webview dragenter, 是否在元素内:",
            isInside,
            "rect=",
            rect,
            "coords=",
            coords
          );
          if (isInside && !isDraggingOver.value) {
            isDraggingOver.value = true;
            options.onDragEnter?.();
          }
        } else if (type === "over") {
          const rect = element.getBoundingClientRect();
          const isInside = isPositionInRect(coords, rect);

          if (isInside !== isDraggingOver.value) {
            isDraggingOver.value = isInside;
            if (!isInside) {
              options.onDragLeave?.();
            }
          }
        } else if (type === "leave") {
          console.log("[useFileDrop] Webview dragleave");
          isDraggingOver.value = false;
          isPathOnlyDrop.value = false;
          options.onDragLeave?.();
        } else if (type === "drop") {
          // Tauri 的自定义事件携带原生 Alt 状态，由它交付这次路径拖放。
          if (options.onPathsOnly && !isElectronRuntime()) return;
          const pathsOnly = isPathOnlyDrop.value;
          isPathOnlyDrop.value = false;
          isDraggingOver.value = false;
          const rect = element.getBoundingClientRect();
          const isInside = isPositionInRect(coords, rect);
          console.log(
            "[useFileDrop] Webview drop 触发, 是否在元素内:",
            isInside,
            "paths=",
            paths
          );

          if (isInside) event.preventDefault?.();
          // Electron keeps native H5 File delivery available; let onFiles own that drop.
          if (
            isElectronRuntime() &&
            options.onFiles &&
            options.preferFileObjects !== false &&
            !options.directoryOnly &&
            !pathsOnly
          )
            return;
          if (paths && paths.length > 0) {
            // 只有当落点在元素内时，才进行处理
            if (isInside) {
              // 如果有挂起的 H5 drop，立即 resolve 它（使用绝对路径）
              const handledByPendingDrop = resolvePendingDrop(paths);
              if (!handledByPendingDrop) {
                if (isElectronRuntime()) {
                  clearHandledElectronDrop();
                  handledElectronDropTimer = setTimeout(
                    clearHandledElectronDrop,
                    0
                  );
                }
                handleFileDrop(paths, pathsOnly).catch((err) => {
                  console.debug("[useFileDrop] webview drop 处理异常:", err);
                });
              }
            } else {
              console.log(
                "[useFileDrop] Webview drop 触发，但落点不在元素内，忽略"
              );
            }
          }
        }
      });
      trackListener(batch, unlisten);
    } catch (err) {
      if (!batch.active) return;
      // webview.onDragDropEvent 不可用时静默降级
      console.warn(
        "[useFileDrop] webview.onDragDropEvent 注册失败，降级为纯 H5/自定义事件模式:",
        err
      );
    }
  };

  // ==================== 组合设置 ====================
  const setupFileDropListener = async () => {
    if (disposed) return;
    cleanup();
    const batch: ListenerBatch = { active: true, cleanups: [] };
    listenerBatch = batch;
    setupNativeListeners();

    try {
      // Electron uses the isolated preload stream; custom events remain for legacy consumers.
      if (!isElectronRuntime()) await setupTauriCustomListeners(batch);
      if (batch.active) await setupWebviewDragDropListener(batch);
    } catch (error) {
      if (!batch.active) return;
      cleanup();
      // Tauri 注册失败时保留 DOM 拖放，继续支持 File/URI 输入。
      setupNativeListeners();
      errorHandler.error(error, "注册文件拖放监听失败");
    }
  };

  // 清理当前批次并使所有在途注册失效；显式重新初始化会创建独立的新批次。
  const cleanup = () => {
    cleanupNativeListeners();
    clearHandledElectronDrop();
    if (listenerBatch) {
      listenerBatch.active = false;
      listenerBatch.cleanups.splice(0).forEach((unlisten) => unlisten());
      listenerBatch = null;
    }
    clearDragState();
  };

  // 监听 element 变化，动态重新绑定
  if (options.element && typeof options.element !== "string") {
    watch(options.element, (newVal, oldVal) => {
      if (newVal !== oldVal) {
        // 窗口级监听在回调中读取当前元素，ref 更新只需重绑 DOM 事件。
        clearDragState();
        setupNativeListeners();
      }
    });
  }

  if (isRef(options.disabled)) {
    watch(options.disabled, (disabled) => {
      if (disabled) clearDragState();
    });
  }

  // 生命周期
  onMounted(async () => {
    await setupFileDropListener();
  });

  onUnmounted(() => {
    disposed = true;
    cleanup();
  });

  // 返回状态和方法
  return {
    // 状态
    isDraggingOver,
    isPathOnlyDrop,
    isProcessing,
    lastDroppedPaths,
    // 方法
    handleFileDrop,
    cleanup,
    // 重新初始化
    reinitialize: setupFileDropListener,
  };
}

/**
 * 创建一个简单的路径输入拖放功能
 * @param pathRef 路径引用
 * @param options 额外选项
 */
export function usePathDrop(
  pathRef: Ref<string>,
  options: Omit<FileDropOptions, "onDrop"> & {
    autoLoad?: () => void | Promise<void>;
  } = {}
) {
  return useFileDrop({
    ...options,
    multiple: false,
    onDrop: async (paths) => {
      if (paths.length > 0) {
        pathRef.value = paths[0];
        const fileName = paths[0].split(/[/\\]/).pop() || paths[0];
        customMessage.success(`已设置路径: ${fileName}`);

        // 自动加载
        if (options.autoLoad) {
          setTimeout(() => {
            options.autoLoad!();
          }, 500);
        }
      }
    },
  });
}

/**
 * 创建一个文件列表拖放功能
 * @param filesRef 文件列表引用
 * @param options 额外选项
 */
export function useFileListDrop<T = string>(
  filesRef: Ref<T[]>,
  options: Omit<FileDropOptions, "onDrop"> & {
    // 转换函数，将路径转换为自定义类型
    transformer?: (path: string) => T;
    // 去重键函数
    keyGetter?: (item: T) => string;
  } = {}
) {
  return useFileDrop({
    multiple: true,
    ...options,
    onDrop: async (paths) => {
      const transformer =
        options.transformer || ((path: string) => path as unknown as T);
      const keyGetter = options.keyGetter || ((item: T) => String(item));

      const newItems = paths.map(transformer);

      // 去重
      const existingKeys = new Set(filesRef.value.map(keyGetter));
      const uniqueNewItems = newItems.filter(
        (item) => !existingKeys.has(keyGetter(item))
      );

      if (uniqueNewItems.length > 0) {
        filesRef.value.push(...uniqueNewItems);
        customMessage.success(`已添加 ${uniqueNewItems.length} 个项目`);
      } else {
        customMessage.info("所有项目都已存在");
      }
    },
  });
}
