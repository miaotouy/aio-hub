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
import { ref, computed } from "vue";
import type { ToolConfig } from "@/presentation/tools";
import { DEFAULT_TOOLS_ORDER } from "@/config/tools";
import { useAppSettingsStore } from "./appSettingsStore";
import { createModuleLogger } from "@/utils/logger";

// 内置工具的静态配置（模块私有）
// 注意：此数组已清空，工具配置将通过 autoRegisterServices 自动扫描注册
const initialTools: ToolConfig[] = [];
const logger = createModuleLogger("ToolsStore");
const OPENED_TOOLS_STORAGE_KEY = "app-opened-tools";

export const useToolsStore = defineStore("tools", () => {
  const appSettingsStore = useAppSettingsStore();
  // 使用浅拷贝以保留图标的 markRaw 状态
  // lodash-es 的 cloneDeep 会破坏 markRaw
  const tools = ref<ToolConfig[]>(initialTools.map((t) => ({ ...t })));
  const isReady = ref(false); // 新增状态，标记工具是否已加载完成

  // 响应式的工具顺序配置
  const toolsOrder = ref<string[]>([]);
  // 已打开的工具路径列表（标签页模式）
  const openedToolPaths = ref<string[]>([]);
  // 最近使用的工具路径列表
  const recentToolPaths = ref<string[]>([]);

  /**
   * 初始化工具顺序和已打开的工具（从配置文件和缓存加载）
   */
  function initializeOrder() {
    toolsOrder.value = appSettingsStore.toolsOrder || [];

    // 加载已打开的工具标签。仅恢复当前仍已注册的工具，避免旧版本、
    // 卸载插件或损坏缓存让侧边栏长期停留在一份过期列表中。
    try {
      const saved = localStorage.getItem(OPENED_TOOLS_STORAGE_KEY);
      if (saved !== null) {
        const parsed: unknown = JSON.parse(saved);
        const normalizedPaths = normalizeOpenedToolPaths(parsed);
        openedToolPaths.value = normalizedPaths;

        // 立即压实旧缓存：清空时删除 key，避免下次启动再次恢复旧记录。
        if (JSON.stringify(parsed) !== JSON.stringify(normalizedPaths)) {
          saveOpenedTools();
        }
      }
    } catch (e) {
      openedToolPaths.value = [];
      try {
        localStorage.removeItem(OPENED_TOOLS_STORAGE_KEY);
      } catch (removeError) {
        logger.error(
          "Failed to remove invalid opened tools cache",
          removeError
        );
      }
      logger.error("Failed to load opened tools from cache", e);
    }

    // 加载最近使用的工具
    try {
      const saved = localStorage.getItem("app-recent-tools");
      if (saved) {
        const parsed: unknown = JSON.parse(saved);
        if (Array.isArray(parsed)) {
          recentToolPaths.value = parsed
            .filter((path): path is string => typeof path === "string")
            .slice(0, 8);
        }
      }
    } catch (e) {
      logger.error("Failed to load recent tools from cache", e);
    }
  }

  /**
   * 更新工具顺序
   */
  function updateOrder(newOrder: string[]) {
    toolsOrder.value = newOrder;
    appSettingsStore.update({ toolsOrder: newOrder });
  }

  /**
   * 根据用户保存的顺序返回排序后的工具列表
   */
  const orderedTools = computed<ToolConfig[]>(() => {
    // 优先使用用户手动调整的顺序，如果没有则使用内置默认顺序
    const activeOrder =
      toolsOrder.value.length > 0 ? toolsOrder.value : DEFAULT_TOOLS_ORDER;

    // 创建工具路径到配置的映射
    const toolMap = new Map<string, ToolConfig>();
    tools.value.forEach((tool) => {
      toolMap.set(tool.path, tool);
    });

    // 按照确定的顺序排列工具
    const ordered: ToolConfig[] = [];
    activeOrder.forEach((path) => {
      const tool = toolMap.get(path);
      if (tool) {
        ordered.push(tool);
        toolMap.delete(path);
      }
    });

    // 将剩余的（新添加的）工具添加到末尾
    toolMap.forEach((tool) => {
      ordered.push(tool);
    });

    return ordered;
  });

  /**
   * 将工具加载状态设置为就绪
   */
  function setReady() {
    isReady.value = true;
  }

  /**
   * 规范化已打开工具路径：去重并过滤掉当前未注册的工具。
   */
  function normalizeOpenedToolPaths(paths: unknown): string[] {
    if (!Array.isArray(paths)) return [];

    const registeredToolPaths = new Set(tools.value.map((tool) => tool.path));
    const uniquePaths = new Set<string>();
    for (const path of paths) {
      if (typeof path === "string" && registeredToolPaths.has(path)) {
        uniquePaths.add(path);
      }
    }
    return [...uniquePaths];
  }

  /**
   * 保存已打开的工具到缓存。空列表删除存储项，避免旧记录在后续启动时被恢复。
   */
  function saveOpenedTools() {
    try {
      if (openedToolPaths.value.length === 0) {
        localStorage.removeItem(OPENED_TOOLS_STORAGE_KEY);
      } else {
        localStorage.setItem(
          OPENED_TOOLS_STORAGE_KEY,
          JSON.stringify(openedToolPaths.value)
        );
      }
    } catch (e) {
      logger.error("Failed to save opened tools to cache", e);
    }
  }

  /**
   * 更新已打开工具的顺序，并持久化规范化后的结果。
   */
  function setOpenedToolPaths(paths: string[]) {
    openedToolPaths.value = normalizeOpenedToolPaths(paths);
    saveOpenedTools();
  }

  /**
   * 打开一个工具标签
   */
  function openTool(toolPath: string) {
    // 如果不是有效的工具路径，不处理
    if (!tools.value.some((tool) => tool.path === toolPath)) return;

    if (!openedToolPaths.value.includes(toolPath)) {
      setOpenedToolPaths([...openedToolPaths.value, toolPath]);
    }
  }

  /**
   * 关闭一个工具标签
   */
  function closeTool(toolPath: string) {
    if (openedToolPaths.value.includes(toolPath)) {
      setOpenedToolPaths(
        openedToolPaths.value.filter((path) => path !== toolPath)
      );
    }
  }

  /** 清空所有已打开工具标签及其本地缓存。 */
  function clearOpenedTools() {
    setOpenedToolPaths([]);
  }

  /**
   * Adds a new tool to the store.
   * @param tool The tool configuration to add.
   */
  function addTool(tool: ToolConfig) {
    if (!tools.value.some((t) => t.path === tool.path)) {
      tools.value.push(tool);
    }
  }

  /**
   * Removes a tool from the store by its path.
   * @param toolPath The unique path of the tool to remove.
   */
  function removeTool(toolPath: string) {
    const index = tools.value.findIndex((t) => t.path === toolPath);
    if (index !== -1) {
      // 在工具从注册表移除前先关闭标签，以便规范化逻辑保留其他标签。
      closeTool(toolPath);
      tools.value.splice(index, 1);
    }
  }

  /**
   * 添加工具到最近使用列表
   */
  function addRecentTool(toolPath: string) {
    if (!tools.value.some((tool) => tool.path === toolPath)) return;

    const paths = recentToolPaths.value.filter((p) => p !== toolPath);
    paths.unshift(toolPath);
    recentToolPaths.value = paths.slice(0, 8);
    try {
      localStorage.setItem(
        "app-recent-tools",
        JSON.stringify(recentToolPaths.value)
      );
    } catch (e) {
      logger.error("Failed to save recent tools to cache", e);
    }
  }

  /**
   * 获取最近使用的工具配置列表
   */
  const recentTools = computed<ToolConfig[]>(() =>
    recentToolPaths.value
      .map((path) => tools.value.find((t) => t.path === path))
      .filter((t): t is ToolConfig => !!t)
  );

  const homeTiles = computed(() => appSettingsStore.settings.homeTiles ?? []);
  const pinnedPaths = computed(
    () => new Set(homeTiles.value.map((tile) => tile.path))
  );

  function toggleHomeTile(path: string) {
    if (pinnedPaths.value.has(path)) {
      appSettingsStore.update({
        homeTiles: homeTiles.value.filter((tile) => tile.path !== path),
      });
    } else if (tools.value.some((tool) => tool.path === path)) {
      appSettingsStore.update({ homeTiles: [...homeTiles.value, { path }] });
    }
  }

  function resizeHomeTile(path: string) {
    appSettingsStore.update({
      homeTiles: homeTiles.value.map((tile) => {
        if (tile.path !== path) return tile;
        return tile.size === "wide"
          ? { path }
          : { path, size: "wide" as const };
      }),
    });
  }

  /** 只改传入路径占用的槽位，保留隐藏工具和暂时离线的插件及其尺寸。 */
  function reorderHomeTiles(paths: string[]) {
    const byPath = new Map(homeTiles.value.map((tile) => [tile.path, tile]));
    const moved = new Set(paths);
    if (moved.size !== paths.length || paths.some((path) => !byPath.has(path)))
      return;
    let index = 0;
    appSettingsStore.update({
      homeTiles: homeTiles.value.map((tile) =>
        moved.has(tile.path) ? byPath.get(paths[index++])! : tile
      ),
    });
  }

  return {
    tools,
    orderedTools,
    toolsOrder,
    openedToolPaths,
    recentToolPaths,
    recentTools,
    homeTiles,
    pinnedPaths,
    isReady,
    setReady,
    initializeOrder,
    updateOrder,
    addTool,
    removeTool,
    openTool,
    closeTool,
    clearOpenedTools,
    setOpenedToolPaths,
    addRecentTool,
    toggleHomeTile,
    resizeHomeTile,
    reorderHomeTiles,
  };
});
