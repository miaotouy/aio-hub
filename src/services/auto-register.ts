// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { createModuleLogger } from "@/utils/logger";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { useToolsStore } from "@/stores/tools";
import {
  toolPresentationRegistry,
  type ToolPresentation,
} from "@/presentation/tools";
import { toolCatalog } from "./tool-catalog";
import { createStartupTiming } from "@/shared/runtime/startup-timing";

const logger = createModuleLogger("services/auto-register");
const errorHandler = createModuleErrorHandler("services/auto-register");

const modules = import.meta.glob<{ default: ToolPresentation }>(
  "../tools/**/*.presentation.ts"
);

function toolModulePaths(toolId: string) {
  return Object.keys(modules).filter((path) => path.includes(`/${toolId}/`));
}

// 与窗口根组件并行加载目标模块。注册、状态同步和挂载仍由窗口初始化流程负责。
export async function preloadDetachedComponent(id: string) {
  const [toolId] = id.split(":");
  await Promise.all(
    toolModulePaths(toolId).map(async (path) => {
      const { default: presentation } = await modules[path]();
      await presentation.detachableComponents?.[id]?.component();
    })
  );
}

/** Register views only. Bun initializes business definitions and their resources. */
export async function autoRegisterServices(
  priorityToolId?: string
): Promise<() => Promise<void>> {
  const toolsStore = useToolsStore();
  const failed: string[] = [],
    loaded = new Set<string>();
  async function loadView(path: string) {
    if (loaded.has(path)) return;
    try {
      const { default: presentation } = await modules[path]();
      toolPresentationRegistry.register(presentation);
      if (presentation.toolConfig) toolsStore.addTool(presentation.toolConfig);
      loaded.add(path);
    } catch (error) {
      failed.push(path);
      errorHandler.error(error, "加载工具界面失败", { context: { path } });
    }
  }
  if (priorityToolId)
    await Promise.all(toolModulePaths(priorityToolId).map(loadView));
  let remaining: Promise<void> | undefined;
  const loadRemaining = () =>
    (remaining ??= (async () => {
      const timing = createStartupTiming();
      await timing.measure("toolViews", () =>
        Promise.all(Object.keys(modules).map(loadView))
      );
      try {
        await timing.measure("backendToolCatalog", () => toolCatalog.refresh());
      } catch (error) {
        errorHandler.error(error, "连接后台工具失败，请重试");
      }
      try {
        await timing.measure("pluginPresentation", async () => {
          const { pluginManager } = await import("./plugin-manager");
          await pluginManager.initialize();
        });
      } catch (error) {
        errorHandler.error(error, "读取插件状态失败，请在插件管理中刷新");
      }
      toolsStore.initializeOrder();
      toolsStore.setReady();
      logger.info("工具界面加载完成", {
        views: loaded.size,
        failed,
        ...timing.summary(),
      });
    })());
  if (!priorityToolId) {
    await loadRemaining();
    return async () => {};
  }
  return loadRemaining;
}
