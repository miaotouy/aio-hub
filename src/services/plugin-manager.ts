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

/**
 * 插件管理服务
 *
 * 提供插件的加载、卸载等运行时管理功能
 */

import type { PluginProxy } from "./plugin-types";
import { useToolsStore } from "@/stores/tools";
import { getActivePinia, type Pinia } from "pinia";
import type { ToolConfig } from "@/presentation/tools";
import { markRaw, h, ref, type Component } from "vue";
import { createModuleLogger } from "@/utils/logger";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { pluginConfigService } from "./plugin-config.service";
import { pluginEnvironmentService } from "./plugin-environment.service";
import type { PluginContext, PluginStorageAPI } from "./plugin-types";
import {
  registerSettingsSection,
  registerSettingItem,
} from "@/tools/llm-chat/composables/settings/usePluginSettings";
import { getAppConfigDir } from "@/utils/appPath";
import { listen } from "@/platform/native/events";

import { backendPluginClient } from "./backend-plugin-client";
import { backendToolsClient } from "./backend-tools-client";
import { createPluginProjection } from "./plugin-projection";
import {
  PLUGIN_PACKAGE_TOOL_ID,
  type PluginPackagePreflight,
} from "../shared/runtime/plugins";
import { toolCatalog } from "./tool-catalog";
import type { ToolArguments, ToolTaskSnapshot } from "../shared/runtime/tools";
const componentModules = import.meta.glob<{ default: Component }>(
  "/plugins/*/*.vue"
);
async function userTask(
  method: string,
  args: ToolArguments,
  onProgress?: (task: ToolTaskSnapshot) => void
) {
  const receipt = await backendToolsClient.submit({
    operationId: crypto.randomUUID(),
    toolId: PLUGIN_PACKAGE_TOOL_ID,
    method,
    args,
  });
  const task = await backendToolsClient.waitForTask(receipt.id, { onProgress });
  if (task.status !== "completed")
    throw Object.assign(
      new Error(task.error?.message ?? "插件操作未完成，请刷新后检查"),
      { code: task.error?.code }
    );
  return task.result;
}
const logger = createModuleLogger("services/plugin-manager");
const errorHandler = createModuleErrorHandler("services/plugin-manager");

/**
 * 检查字符串是否为单个 Emoji
 */
function isEmoji(str: string): boolean {
  // 简单判断：长度较短且包含 emoji 范围的 Unicode
  const emojiRegex = /^[\p{Emoji}\p{Emoji_Component}]+$/u;
  return str.length <= 4 && emojiRegex.test(str);
}

/**
 * 解析插件图标 URL
 *
 * @param pluginPath 插件安装路径
 * @param iconConfig 图标配置
 */
export async function resolvePluginIconUrl(
  pluginPath: string,
  iconConfig?: string
): Promise<string | undefined> {
  if (!iconConfig) return undefined;

  // 判断是否为 Emoji
  if (isEmoji(iconConfig)) return iconConfig;

  // 处理文件路径（SVG 或图片）
  const isDevMode =
    pluginPath.startsWith("/plugins") || pluginPath.startsWith("plugins");

  try {
    const { join } = await import("@/platform/native/path");
    const { exists } = await import("@/platform/native/fs");

    if (isDevMode) {
      // 开发模式：直接使用 Vite 路径
      // 确保路径以 / 开头
      const basePluginPath = pluginPath.startsWith("/")
        ? pluginPath
        : `/${pluginPath}`;
      return `${basePluginPath}/${iconConfig}`;
    } else {
      // 生产模式：处理图标路径
      // 注意：插件在构建后，public 目录下的资源通常会被移动到根目录
      let iconPath = await join(pluginPath, iconConfig);

      // 如果 manifest 中配置了 public/ 前缀，但在安装目录下找不到该文件，尝试去掉 public/ 前缀
      if (!(await exists(iconPath)) && iconConfig.startsWith("public/")) {
        const fallbackConfig = iconConfig.replace("public/", "");
        const fallbackPath = await join(pluginPath, fallbackConfig);
        if (await exists(fallbackPath)) {
          iconPath = fallbackPath;
        }
      }

      // 返回本地绝对路径，让 Avatar 组件通过 read_file_binary 处理
      return iconPath;
    }
  } catch (error) {
    logger.error("解析插件图标 URL 失败", error, { pluginPath, iconConfig });
    return undefined;
  }
}

/**
 * 为插件创建图标组件
 *
 * @param pluginPath 插件安装路径（开发模式为 Vite 虚拟路径，生产模式为文件系统绝对路径）
 * @param iconConfig 图标配置（可以是 Emoji、SVG 路径或图片路径）
 */
async function createPluginIcon(
  pluginPath: string,
  iconConfig?: string
): Promise<Component> {
  try {
    const iconUrl = await resolvePluginIconUrl(pluginPath, iconConfig);

    if (!iconUrl) {
      // 默认插件图标
      return markRaw({
        setup() {
          return () =>
            h(
              "svg",
              { viewBox: "0 0 24 24", style: "width: 1em; height: 1em;" },
              [
                h("path", {
                  fill: "currentColor",
                  d: "M20.5 11H19V7c0-1.1-.9-2-2-2h-4V3.5C13 2.12 11.88 1 10.5 1S8 2.12 8 3.5V5H4c-1.1 0-1.99.9-1.99 2v3.8H3.5c1.49 0 2.7 1.21 2.7 2.7s-1.21 2.7-2.7 2.7H2V20c0 1.1.9 2 2 2h3.8v-1.5c0-1.49 1.21-2.7 2.7-2.7 1.49 0 2.7 1.21 2.7 2.7V22H17c1.1 0 2-.9 2-2v-4h1.5c1.38 0 2.5-1.12 2.5-2.5S21.88 11 20.5 11z",
                }),
              ]
            );
        },
      });
    }

    // 判断是否为 Emoji
    if (isEmoji(iconUrl)) {
      return markRaw({
        setup() {
          return () => h("span", { style: "line-height: 1;" }, iconUrl);
        },
      });
    }

    // 对于图片（SVG 或普通图片），我们需要处理本地路径加载问题
    // 生产模式下，iconUrl 可能是 C:\... 绝对路径，直接用 img 标签会报错
    return markRaw({
      setup() {
        const processedSrc = ref("");

        // 异步转换路径
        const init = async () => {
          // 判断是否为本地绝对路径 (Windows)
          const isLocalPath =
            /^[a-zA-Z]:[\\/]/.test(iconUrl) || iconUrl.startsWith("\\\\");
          if (isLocalPath) {
            const { convertFileSrc } = await import("@/platform/native/core");
            processedSrc.value = convertFileSrc(iconUrl);
          } else {
            processedSrc.value = iconUrl;
          }
        };

        init();

        return () => {
          if (!processedSrc.value)
            return h("div", { style: "width: 1em; height: 1em;" });

          return h("img", {
            src: processedSrc.value,
            style: {
              width: "1em",
              height: "1em",
              display: "block",
              objectFit: "contain",
              borderRadius: "2px",
            },
          });
        };
      },
    });
  } catch (error) {
    errorHandler.error(error, "创建插件图标失败", {
      context: { pluginPath, iconConfig },
    });
    // 返回默认图标
    return markRaw({
      template:
        '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M20.5 11H19V7c0-1.1-.9-2-2-2h-4V3.5C13 2.12 11.88 1 10.5 1S8 2.12 8 3.5V5H4c-1.1 0-1.99.9-1.99 2v3.8H3.5c1.49 0 2.7 1.21 2.7 2.7s-1.21 2.7-2.7 2.7H2V20c0 1.1.9 2 2 2h3.8v-1.5c0-1.49 1.21-2.7 2.7-2.7 1.49 0 2.7 1.21 2.7 2.7V22H17c1.1 0 2-.9 2-2v-4h1.5c1.38 0 2.5-1.12 2.5-2.5S21.88 11 20.5 11z"/></svg>',
    });
  }
}

/**
 * 为插件创建组件加载函数
 *
 * 开发模式：支持 .vue 文件，通过 Vite 的 import.meta.glob 动态导入，享受 HMR
 * 生产模式：仅支持编译后的 .js/.mjs 文件，通过宿主插件资源入口加载
 *
 * @param pluginPath 插件安装路径（开发模式为 Vite 虚拟路径，生产模式为文件系统绝对路径）
 * @param componentFile 组件文件相对于插件根目录的路径（例如 "MyComponent.vue" 或 "dist/MyComponent.js"）
 */
function createPluginComponentLoader(
  pluginPath: string,
  componentFile: string
) {
  // 判断是否为开发模式插件（路径以 plugins/ 开头）
  const isDevMode =
    pluginPath.startsWith("/plugins") || pluginPath.startsWith("plugins");

  return async () => {
    try {
      const { join } = await import("@/platform/native/path");

      if (isDevMode) {
        // 开发模式只加载已扫描的展示组件。
        const componentPath = `/${pluginPath.replace(/^\/+|\/+$/g, "")}/${componentFile}`;

        logger.info("加载开发模式插件组件", {
          pluginPath,
          componentFile,
          componentPath,
        });

        // 检查组件是否已被 glob 扫描
        const componentLoader = componentModules[componentPath];
        if (!componentLoader) {
          throw new Error(
            `未找到插件组件: ${componentPath}\n可用组件: ${Object.keys(componentModules).join(", ")}`
          );
        }

        // 使用 Vite 的动态导入（享受 HMR）
        const module = await componentLoader();

        if (!module.default) {
          throw new Error(`插件组件 ${componentFile} 必须有默认导出`);
        }

        logger.info("插件组件加载成功（开发模式，支持 HMR）", {
          componentFile,
        });

        return module.default;
      } else {
        // 生产模式：使用宿主插件资源入口。
        const { getPluginResourceUrl } =
          await import("@/platform/modules/plugin-resources");

        // 自动修正：如果组件文件名以 .vue 结尾，尝试寻找同名的 .js
        let finalComponentFile = componentFile;
        if (componentFile.endsWith(".vue")) {
          finalComponentFile = componentFile.replace(/\.vue$/, ".js");
        }

        // 调试：扫描并打印插件目录下的所有文件，帮助诊断分块丢失问题
        try {
          const { readDir } = await import("@/platform/native/fs");
          const files = await readDir(pluginPath);
          logger.info("【调试】扫描插件安装目录文件列表", {
            pluginId: pluginPath.split(/[/\\]/).pop(),
            files: files.map((f) => ({
              name: f.name,
              isFile: f.isFile,
              isDirectory: f.isDirectory,
            })),
          });

          // 自动寻找并加载配套的 CSS（不再硬编码 style.css）
          const cssFiles = files.filter((f) => f.name.endsWith(".css"));
          for (const cssFile of cssFiles) {
            const stylePath = await join(pluginPath, cssFile.name);
            const styleUrl = await getPluginResourceUrl(pluginPath, stylePath);

            if (!document.querySelector(`link[href="${styleUrl}"]`)) {
              const link = document.createElement("link");
              link.rel = "stylesheet";
              link.href = styleUrl;
              document.head.appendChild(link);
              logger.info("【调试】已自动加载插件样式表", {
                cssFile: cssFile.name,
                styleUrl,
              });
            }
          }
        } catch (e) {
          logger.warn("【调试】扫描插件目录或加载样式表失败", e);
        }

        // 直接使用插件根目录下的组件文件
        const componentPath = await join(pluginPath, finalComponentFile);

        logger.info("加载生产模式插件组件", {
          pluginPath,
          componentFile: finalComponentFile,
          fullPath: componentPath,
        });

        const componentUrl = await getPluginResourceUrl(
          pluginPath,
          componentPath
        );

        logger.info("插件组件 URL 已生成", { componentUrl });

        // 动态导入 ESM 模块
        const module = await import(/* @vite-ignore */ componentUrl);

        logger.info("插件模块导入结果", {
          componentFile,
          hasDefault: !!module.default,
          keys: Object.keys(module),
          moduleType: typeof module.default,
        });

        if (!module.default) {
          throw new Error(`插件组件 ${componentFile} 必须有默认导出`);
        }

        return module.default;
      }
    } catch (error) {
      errorHandler.error(error, "插件组件加载失败", {
        context: {
          pluginPath,
          componentFile,
        },
      });
      throw new Error(
        `加载插件组件失败: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  };
}

/**
 * 从插件代理注册UI到工具store
 */
async function registerPluginUi(
  plugin: PluginProxy,
  current: () => boolean = () => true,
  pinia?: Pinia
): Promise<void> {
  const { manifest, installPath, id: pluginId } = plugin;

  if (!manifest.ui) {
    return; // 没有UI配置，跳过
  }

  const toolsStore = useToolsStore(pinia);

  // 创建插件图标
  const icon = await createPluginIcon(installPath, manifest.ui.icon);
  if (!current()) return;

  // 构造 ToolConfig 对象
  const toolConfig: ToolConfig = {
    name: manifest.ui.displayName || manifest.name,
    // 使用 pluginId 而不是 manifest.id，以区分开发版和生产版
    path: `/plugin-${pluginId}`,
    icon,
    component: createPluginComponentLoader(installPath, manifest.ui.component),
    description: manifest.description,
    category: "插件工具",
    version: manifest.version,
  };

  toolsStore.addTool(toolConfig);

  logger.info(`插件UI已注册: ${pluginId}`, {
    name: toolConfig.name,
    path: toolConfig.path,
    hasCustomIcon: !!manifest.ui.icon,
  });
}
/**
 * 从工具store移除插件UI
 */
export function unregisterPluginUi(pluginId: string, pinia?: Pinia): void {
  const toolsStore = useToolsStore(pinia);
  // 注意：这里的 pluginId 应该是带后缀的（如果是开发版）
  const toolPath = `/plugin-${pluginId}`;

  toolsStore.removeTool(toolPath);

  logger.info(`插件UI已移除: ${pluginId}`, { path: toolPath });
}

/**
 * 插件管理器类
 */
class PluginManager {
  private projection = createPluginProjection({
    ...backendPluginClient,
    observe: (changed) => listen("plugins://changed", changed),
    async invoke(id, method, args) {
      const receipt = await backendToolsClient.submit({
        operationId: crypto.randomUUID(),
        toolId: id,
        method,
        args,
      });
      const task = await backendToolsClient.waitForTask(receipt.id);
      if (task.status !== "completed")
        throw Object.assign(
          new Error(task.error?.message ?? "插件调用未完成"),
          { code: task.error?.code }
        );
      return task.result;
    },
    restart: async (id, expectedRevision) => {
      await userTask("restart_plugin", { id, expectedRevision });
    },
  });
  public pluginStates = this.projection.states;
  public error = this.projection.error;
  public catalogFailures = this.projection.failures;
  private uiRevisions = new Map<string, string>();
  private iconRevisions = new Map<string, string>();
  private presentationPinia?: Pinia;
  private disposed = false;
  constructor() {
    this.projection.subscribe(() => {
      void this.syncPresentation().catch((e) =>
        logger.warn("插件界面更新失败", e)
      );
    });
  }
  private async syncPresentation() {
    if (this.disposed || !this.presentationPinia) return;
    const plugins = this.getInstalledPlugins(),
      keep = new Map(
        plugins
          .filter((p) => p.enabled && p.manifest.ui)
          .map((p) => [p.id, p.manifestRevision])
      );
    for (const [id, revision] of this.uiRevisions)
      if (keep.get(id) !== revision) {
        unregisterPluginUi(id, this.presentationPinia);
        this.uiRevisions.delete(id);
      }
    await Promise.all(
      plugins.map(async (plugin) => {
        const revision = plugin.manifestRevision!;
        const sameEntry = () =>
          !this.disposed &&
          this.getPlugin(plugin.id) === plugin &&
          plugin.manifestRevision === revision;
        if (this.iconRevisions.get(plugin.id) !== revision) {
          const iconUrl = await resolvePluginIconUrl(
            plugin.installPath,
            plugin.manifest.icon
          );
          if (!sameEntry()) return;
          plugin.iconUrl = iconUrl;
          this.iconRevisions.set(plugin.id, revision);
        }
        if (
          !plugin.enabled ||
          !plugin.manifest.ui ||
          this.uiRevisions.get(plugin.id) === revision
        )
          return;
        const current = () =>
          !this.disposed &&
          this.getPlugin(plugin.id) === plugin &&
          plugin.enabled &&
          plugin.manifestRevision === revision;
        await registerPluginUi(plugin, current, this.presentationPinia);
        if (current()) this.uiRevisions.set(plugin.id, revision);
      })
    );
    await toolCatalog.refresh();
  }
  subscribe(listener: () => void) {
    return this.projection.subscribe(listener);
  }
  async initialize() {
    this.presentationPinia ??= getActivePinia();
    await this.projection.connect();
    await this.syncPresentation();
  }
  async loadAllPlugins() {
    await this.projection.reload();
  }
  async refresh() {
    await this.projection.refresh();
  }
  setEnabled(id: string, enabled: boolean) {
    return this.projection.setEnabled(id, enabled);
  }
  dispose() {
    this.disposed = true;
    this.projection.dispose();
    for (const id of this.uiRevisions.keys())
      unregisterPluginUi(id, this.presentationPinia);
    this.uiRevisions.clear();
    this.iconRevisions.clear();
  }

  /**
   * 创建插件专属的存储 API
   * @param pluginId 插件 ID
   */
  private async createPluginStorageAPI(
    pluginId: string
  ): Promise<PluginStorageAPI> {
    const { join } = await import("@/platform/native/path");
    const fs = await import("@/platform/native/fs");

    // 获取应用配置目录
    const appConfigDir = await getAppConfigDir();
    // 插件数据根目录：appDataDir/plugins-data/pluginId
    const dataDir = await join(appConfigDir, "plugins-data", pluginId);

    // 内部辅助函数：确保目录存在并返回完整路径
    const resolvePath = async (subPath: string) => {
      // 确保基础目录存在
      if (!(await fs.exists(dataDir))) {
        await fs.mkdir(dataDir, { recursive: true });
      }
      return await join(dataDir, subPath);
    };

    return {
      getDataDir: async () => {
        if (!(await fs.exists(dataDir))) {
          await fs.mkdir(dataDir, { recursive: true });
        }
        return dataDir;
      },
      readText: async (path: string) => {
        const fullPath = await resolvePath(path);
        return await fs.readTextFile(fullPath);
      },
      readBinary: async (path: string) => {
        const fullPath = await resolvePath(path);
        return await fs.readFile(fullPath);
      },
      writeText: async (path: string, data: string) => {
        const fullPath = await resolvePath(path);
        // 确保父目录存在
        const parentDir = fullPath.substring(
          0,
          fullPath.lastIndexOf(
            /[/\\]/.test(fullPath) ? fullPath.match(/[/\\]/)![0] : ""
          )
        );
        if (
          parentDir &&
          parentDir !== dataDir &&
          !(await fs.exists(parentDir))
        ) {
          await fs.mkdir(parentDir, { recursive: true });
        }
        await fs.writeTextFile(fullPath, data);
      },
      writeBinary: async (path: string, data: Uint8Array | ArrayBuffer) => {
        const fullPath = await resolvePath(path);
        const uint8Data =
          data instanceof Uint8Array ? data : new Uint8Array(data);
        await fs.writeFile(fullPath, uint8Data);
      },
      exists: async (path: string) => {
        const fullPath = await resolvePath(path);
        return await fs.exists(fullPath);
      },
      remove: async (path: string) => {
        const fullPath = await resolvePath(path);
        if (await fs.exists(fullPath)) {
          // 判断是文件还是目录
          const metadata = await fs.stat(fullPath);
          if (metadata.isDirectory) {
            await fs.remove(fullPath, { recursive: true });
          } else {
            await fs.remove(fullPath);
          }
        }
      },
      readDir: async (path: string) => {
        const fullPath = await resolvePath(path);
        const entries = await fs.readDir(fullPath);
        return entries.map((e) => ({
          name: e.name,
          isDirectory: e.isDirectory,
        }));
      },
    };
  }

  /**
   * 创建注入给插件的上下文对象
   * @param pluginId 插件 ID
   */
  public createPluginContext(pluginId: string): PluginContext {
    // 预创建 storage（由于 context 接口不能是 Promise，我们通过 Proxy 或延迟加载来处理，
    // 或者直接在这里使用已经初始化的 storage，但 createPluginContext 往往是同步调用的。
    // 为了保持兼容性，我们返回一个包含异步方法的 storage 对象）
    const storagePromise = this.createPluginStorageAPI(pluginId);

    return {
      settings: pluginConfigService.createPluginSettingsAPI(pluginId),
      environment: pluginEnvironmentService,
      storage: {
        getDataDir: async () => (await storagePromise).getDataDir(),
        readText: async (path) => (await storagePromise).readText(path),
        readBinary: async (path) => (await storagePromise).readBinary(path),
        writeText: async (path, data) =>
          (await storagePromise).writeText(path, data),
        writeBinary: async (path, data) =>
          (await storagePromise).writeBinary(path, data),
        exists: async (path) => (await storagePromise).exists(path),
        remove: async (path) => (await storagePromise).remove(path),
        readDir: async (path) => (await storagePromise).readDir(path),
      },
      chat: {
        registerProcessor: (processor: any) => {
          logger.info(
            `插件正在注册上下文处理器: ${processor.id} (Plugin: ${pluginId})`
          );
          throw new Error(
            "请在后台 JavaScript 插件的 activate 中注册上下文处理器"
          );
        },
        unregisterProcessor: (processorId: string) => {
          logger.info(
            `插件正在注销上下文处理器: ${processorId} (Plugin: ${pluginId})`
          );
          // Executable registrations are owned by the backend plugin host.
        },
        registerSettingsSection: (section: any) => {
          logger.info(
            `插件正在注册聊天设置分区: ${section.title} (Plugin: ${pluginId})`
          );
          registerSettingsSection(section);
        },
        registerSettingItem: (sectionTitle: string, item: any) => {
          logger.info(
            `插件正在向分区 "${sectionTitle}" 注册设置项: ${item.id} (Plugin: ${pluginId})`
          );
          registerSettingItem(sectionTitle, item);
        },
      },
    };
  }

  /** Compatibility notification; executable adapters cannot mutate the projection. */
  async updateRuntimeState(_id: string, _enabled: boolean, _remote = false) {
    await this.refresh();
  }
  getInstalledPlugins(): PluginProxy[] {
    return this.projection.list.value;
  }
  getPlugin(id: string) {
    return this.getInstalledPlugins().find((p) => p.id === id);
  }
  isPluginInstalled(id: string) {
    return !!this.getPlugin(id);
  }
  getActivePlugin(id: string) {
    const base = id.endsWith("-dev") ? id.slice(0, -4) : id;
    const dev = this.getPlugin(base + "-dev"),
      prod = this.getPlugin(base);
    return (
      [dev, prod].find((p) => p?.enabled) ?? this.getPlugin(id) ?? prod ?? dev
    );
  }
  async uninstallPlugin(id: string, _silent = false) {
    const plugin = this.getPlugin(id);
    if (!plugin?.manifestRevision) throw Error("插件已变化，请刷新后重试");
    await userTask("uninstall_plugin", {
      id,
      expectedRevision: plugin.manifestRevision,
    });
    await this.refresh();
  }
  async preflightPlugin(zipPath: string): Promise<PluginPackagePreflight> {
    return backendToolsClient.query(
      PLUGIN_PACKAGE_TOOL_ID,
      "preflight_plugin_package",
      { zipPath }
    );
  }
  async installPluginFromZip(
    zipPath: string,
    preflight?: PluginPackagePreflight,
    onProgress?: (task: ToolTaskSnapshot) => void
  ) {
    const checked = preflight ?? (await this.preflightPlugin(zipPath));
    const result = await userTask(
      "install_plugin_from_zip",
      {
        zipPath,
        id: checked.manifest.id,
        expectedRevision: checked.expectedRevision,
        archiveRevision: checked.archiveRevision,
      },
      onProgress
    );
    await this.refresh();
    return result as unknown as {
      pluginId: string;
      pluginName: string;
      version: string;
      installPath: string;
    };
  }
}
export const pluginManager = new PluginManager();

if (import.meta.hot) import.meta.hot.dispose(() => pluginManager.dispose());
