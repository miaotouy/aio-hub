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
 * 插件系统核心类型定义
 *
 * 定义了插件清单、插件接口和相关的管理类型
 */

import type { ToolRegistry, MethodMetadata, ServiceMetadata } from "./types";
import type { SettingItem } from "@/types/settings-renderer";
import type { PluginEnvironmentAPI } from "./plugin-environment.service";

export type { PluginEnvironmentAPI } from "./plugin-environment.service";

// ==================== 插件清单类型 ====================

/**
 * 插件 UI 配置
 */
export interface PluginUiConfig {
  /** 显示名称, 如果不提供则使用插件主名称 */
  displayName?: string;
  /** UI 组件入口文件 (相对于插件根目录的路径，需为编译后的 ESM JS 文件) */
  component: string;
  /**
   * 图标配置
   * - Emoji: 单个 emoji 字符 (例如 "🎨")
   * - SVG 路径: 相对于插件根目录的 SVG 文件路径 (例如 "icon.svg")
   * - 图片路径: 相对于插件根目录的图片文件路径 (例如 "icon.png")
   */
  icon?: string;
}

/**
 * 插件类型
 */
export type PluginType = "javascript" | "sidecar" | "native";
/**
 * 配置项类型（保留用于向后兼容）
 * @deprecated 请直接使用 SettingItem 类型
 */
export type SettingsPropertyType = "string" | "number" | "boolean";

/**
 * 配置项定义（保留用于向后兼容）
 * @deprecated 请直接使用 SettingItem 类型
 */
export interface SettingsProperty {
  /** 配置项类型 */
  type: SettingsPropertyType;
  /** 默认值 */
  default: string | number | boolean;
  /** 显示标签 */
  label: string;
  /** 详细描述 */
  description?: string;
  /** 是否为敏感信息（如密码、API Key） */
  secret?: boolean;
  /** 是否为内部配置（不显示在设置界面） */
  internal?: boolean;
  /** 可选值列表（用于下拉选择） */
  enum?: string[];
}

/**
 * 插件配置模式
 *
 * 插件可以直接使用 SettingItem 类型来定义配置项，以获得更丰富的 UI 渲染能力
 */
export interface SettingsSchema {
  /** 配置模式版本 */
  version: string;
  /** 配置项定义 - 支持完整的 SettingItem 配置 */
  properties: Record<string, SettingItem | SettingsProperty>;
}

/**
 * 平台标识符 (OS-架构)
 */
export type PlatformKey =
  | "win32-x64"
  | "win32-arm64"
  | "darwin-x64"
  | "darwin-arm64"
  | "linux-x64"
  | "linux-arm64";

export interface PluginDiagnosticDetail {
  label: string;
  value: string;
}

export interface PluginDiagnostic {
  code: string;
  severity: "error" | "warning";
  title: string;
  message: string;
  details?: PluginDiagnosticDetail[];
  resolution?: string;
}

/**
 * Sidecar 插件配置
 */
export interface SidecarConfig {
  /** 按平台指定可执行文件路径 */
  executable: Partial<Record<PlatformKey, string>>;
  /** 命令行参数模板 */
  args?: string[];
  /**
   * 是否启用常驻进程模式
   *
   * 常驻模式会启动一个长期运行的进程，通过 JSON-RPC 协议通信。
   * 适用于需要低延迟重复调用或需要持续推送事件的场景（如 OCR 引擎、自动化引擎）。
   *
   * @default false
   */
  resident?: boolean;
  /**
   * 常驻模式的初始化/启动方法
   *
   * 进程启动后会自动执行此方法进行初始化（如加载模型）。
   * 仅当 resident 为 true 时有效。
   */
  startupMethod?: string;
  /**
   * 启动方法的参数
   *
   * 仅当 resident 为 true 时有效。
   */
  startupParams?: Record<string, unknown>;
}

/**
 * 原生插件配置
 */
export interface NativeConfig {
  /** 按平台指定动态库文件路径 */
  library: Partial<Record<PlatformKey, string>>;
  /**
   * 是否支持运行时安全重载
   *
   * 如果为 true，插件管理器将允许在不重启应用的情况下禁用和重新启用插件。
   * 这要求插件本身是无状态的，或者能够正确处理资源的清理和重新初始化。
   *
   * @default false
   */
  reloadable?: boolean;
}

export interface PluginOcrSelectOption {
  id: string;
  name: string;
  description?: string;
}

/**
 * 插件对主应用能力点的贡献声明。
 *
 * `type` 决定贡献会被哪个宿主模块消费，例如 Smart OCR 消费 `ocr-engine`。
 */
export type PluginContribution =
  | PluginOcrEngineContribution
  | {
      type: string;
      id?: string;
      name?: string;
      description?: string;
      [key: string]: unknown;
    };

export interface PluginOcrEngineContribution {
  type: "ocr-engine";
  /**
   * 插件内的 OCR 引擎 ID；同一插件暴露多个 OCR 引擎时用于区分。
   */
  id?: string;
  /** Smart OCR 引擎列表中显示的名称 */
  name?: string;
  description?: string;
  /** 插件方法名，方法需在 manifest.methods 或动态 metadata 中存在 */
  method: string;
  /** 可选模型 Profile 列表，由插件定义 */
  modelProfiles?: PluginOcrSelectOption[];
  /** 默认模型 Profile ID */
  defaultModelProfile?: string;
  /** 可选识别语言列表，由插件定义 */
  languages?: PluginOcrSelectOption[];
  /** 默认识别语言 ID */
  defaultLanguage?: string;
  /** 可选能力声明 */
  capabilities?: {
    batch?: boolean;
    /** 批量任务由宿主分片，或由插件接收完整任务后自行排队分片 */
    batchMode?: "host" | "plugin";
    detectionBoxes?: boolean;
    confidence?: boolean;
    preferredImageMimeTypes?: string[];
    /** host 模式为单次调用上限，plugin 模式为插件内部推理分片上限 */
    maxBatchSize?: number;
    maxImagePixels?: number;
    /** 插件是否会推送可关联的部分结果 */
    streamingResults?: boolean;
    /** 部分结果使用的 resident sidecar 自定义事件名 */
    progressEvent?: string;
    /** request 等待方法最终响应；job 由方法快速确认并通过事件结束 */
    executionMode?: "request" | "job";
    /** job 模式的完成事件 */
    completionEvent?: string;
    /** job 模式的失败事件 */
    failureEvent?: string;
    /** job 模式的取消事件 */
    cancelledEvent?: string;
    /** job 模式用于取消作业的方法 */
    cancelMethod?: string;
    /** job 模式连续多久无合法进度后视为失联 */
    idleTimeoutMs?: number;
  };
}

/**
 * 插件清单 (manifest.json)
 */
export interface PluginManifest {
  /** 插件唯一标识符 */
  id: string;
  /** 插件显示名称 */
  name: string;
  /** 插件版本 */
  version: string;
  /** 插件描述 */
  description: string;
  /** 作者名 */
  author: string;
  /** 插件图标（可以是emoji、图片URL或appdata://路径） */
  icon?: string;
  /** 标签列表，用于分类和搜索 */
  tags?: string[];
  /** 主机要求 */
  host: {
    /** 应用版本要求 (semver) */
    appVersion: string;
    /** 插件 API 版本要求 (整数) */
    apiVersion?: number;
    /** 支持的系统类型/平台列表 (可选，若不提供则默认支持所有平台) */
    platforms?: PlatformKey[];
  };

  /** 插件类型 */
  type: PluginType;

  /** JS 插件入口文件 (type='javascript' 时必需) */
  main?: string;

  /** Sidecar 配置 (type='sidecar' 时必需) */
  sidecar?: SidecarConfig;

  /** 原生插件配置 (type='native' 时必需) */
  native?: NativeConfig;

  /**
   * 插件方法元数据声明
   *
   * 对于 Native 和 Sidecar 插件，这是声明可用方法的唯一方式。
   * 对于 JS 插件，如果 index.ts 没有导出 getMetadata()，则以此处声明为准。
   */
  methods?: MethodMetadata[];

  /** 配置模式 (可选) */
  settingsSchema?: SettingsSchema;

  /** UI 配置 (可选) */
  ui?: PluginUiConfig;

  /** 插件向宿主贡献的能力点 (可选) */
  contributions?: PluginContribution[];

  /** 权限声明 (未来功能) */
  permissions?: string[];
}

// ==================== 插件接口 ====================

/**
 * JavaScript 插件导出对象
 *
 * JS 插件必须 export default 一个实现此接口的对象
 */
/**
 * 插件上下文对象
 *
 * 该对象作为 activate 钩子的参数被注入，为插件提供与宿主应用交互的核心 API
 */
/**
 * 插件配置 API 接口
 */
export interface PluginSettingsAPI {
  /**
   * 获取单个配置值
   */
  get: <T = any>(key: string) => Promise<T | undefined>;
  /**
   * 获取所有配置
   */
  getAll: () => Promise<Record<string, any> | undefined>;
  /**
   * 设置单个配置值
   */
  set: (key: string, value: any) => Promise<void>;
}

/**
 * 插件存储 API 接口
 *
 * 为插件提供专属的本地文件存储空间，用于存储大数据包、二进制文件或缓存
 */
export interface PluginStorageAPI {
  /**
   * 获取插件专属的数据目录路径
   */
  getDataDir: () => Promise<string>;
  /**
   * 读取文件内容 (文本)
   * @param path 相对路径（相对于插件数据目录）
   */
  readText: (path: string) => Promise<string>;
  /**
   * 读取文件内容 (二进制)
   * @param path 相对路径
   */
  readBinary: (path: string) => Promise<Uint8Array>;
  /**
   * 写入文件内容 (文本)
   * @param path 相对路径
   * @param data 文本内容
   */
  writeText: (path: string, data: string) => Promise<void>;
  /**
   * 写入文件内容 (二进制)
   * @param path 相对路径
   * @param data 二进制数据
   */
  writeBinary: (path: string, data: Uint8Array | ArrayBuffer) => Promise<void>;
  /**
   * 检查文件或目录是否存在
   * @param path 相对路径
   */
  exists: (path: string) => Promise<boolean>;
  /**
   * 删除文件或目录
   * @param path 相对路径
   */
  remove: (path: string) => Promise<void>;
  /**
   * 列出目录内容
   * @param path 相对路径
   */
  readDir: (
    path: string
  ) => Promise<Array<{ name: string; isDirectory: boolean }>>;
}

export interface PluginContext {
  /** 当前运行身份；开发插件包含 -dev 后缀。 */
  readonly pluginId: string;
  /**
   * 插件配置 API
   */
  settings: PluginSettingsAPI;
  /**
   * 插件专属存储 API
   */
  storage: PluginStorageAPI;
  /**
   * 宿主全局运行环境配置 API。
   *
   * 插件只能读取用户在“运行环境”设置页中配置的路径与运行时命令。
   */
  environment: PluginEnvironmentAPI;
  /**
   * 聊天上下文管道 API
   */
  chat: {
    /**
     * 注册由后台 JavaScript 插件进程执行的上下文处理器。
     * 预览与正式生成共用同一后台注册及执行入口。
     * @param processor 要注册的处理器对象
     */
    registerProcessor: (
      processor: import("../tools/llm-chat/types/pipeline").ContextProcessor
    ) => void;
    /**
     * 注销一个上下文处理器
     * @param processorId 处理器 ID
     */
    unregisterProcessor: (processorId: string) => void;
    /**
     * 动态注册聊天设置分区
     * @param section 设置分区配置
     */
    registerSettingsSection: (
      section: import("../shared/runtime/plugin-chat-settings").PluginChatSettingsSection
    ) => void;
    /**
     * 动态注册聊天设置项
     * @param sectionTitle 目标分区标题
     * @param item 设置项配置
     */
    registerSettingItem: (
      sectionTitle: string,
      item: import("../shared/runtime/plugin-chat-settings").PluginChatSettingItem
    ) => void;
    unregisterSettingsSection: (sectionTitle: string) => void;
    unregisterSettingItem: (sectionTitle: string, itemId: string) => void;
  };

  // 未来可扩展其他 API，例如 ui.showNotification, commands.registerCommand 等
}

/**
 * JavaScript 插件导出对象
 *
 * JS 插件必须 export default 一个实现此接口的对象
 */
export interface JsPluginExport {
  /**
   * 【可选】插件激活钩子
   *
   * 当插件被加载并启用时调用。这是插件注册监听器、处理器或执行初始化设置的理想位置。
   * @param context 插件上下文对象，包含与宿主应用交互的 API
   */
  activate?: (context: PluginContext) => Promise<void> | void;

  /**
   * 【可选】插件停用钩子
   *
   * 当插件被禁用或卸载时调用。用于清理资源，例如注销监听器或处理器。
   */
  deactivate?: () => Promise<void> | void;

  /**
   * 【可选】获取服务元数据
   *
   * JS 插件可以通过此方法动态返回方法声明，而无需在 manifest.json 中重复定义。
   * 格式应与内置工具的 getMetadata() 一致。
   */
  getMetadata?: () => ServiceMetadata;

  [methodName: string]: ((...args: any[]) => any) | undefined;
}

/**
 * 插件代理接口
 *
 * 将插件包装成符合 ToolRegistry 接口的代理对象
 */
export interface PluginProxy extends ToolRegistry {
  name?: string;
  description?: string;
  manifestRevision?: string;
  desiredEnabled?: boolean;
  runtimeStatus?: import("../shared/runtime/plugins").PluginRuntimeEntry["status"];
  runtimeMessage?: string;
  changing?: boolean;
  /** 插件清单 */
  manifest: PluginManifest;
  /** 插件安装路径 */
  installPath: string;
  /** 插件图标 URL (Emoji 或转换后的图片 URL) */
  iconUrl?: string;
  /** 插件是否已启用 */
  enabled: boolean;
  /** 是否为开发模式插件 */
  devMode: boolean;
  /** 插件因加载或兼容性错误而不可启用 */
  isBroken?: boolean;
  /** 插件加载或兼容性错误 */
  error?: Error;
  /** 可展示、可操作的插件诊断信息 */
  diagnostics?: PluginDiagnostic[];
  /** 展示给插件管理界面的兼容性说明 */
  compatibilityWarning?: string;
  /** 不可通过手动启用清除的协议或版本不兼容错误 */
  compatibilityError?: Error;
  /** 启用插件 */
  enable(context: PluginContext): Promise<void>;
  /** 禁用插件 */
  disable(): Promise<void>;
  /** 常驻 Sidecar 可选的自定义事件订阅能力 */
  onSidecarEvent?: (
    eventName: string,
    callback: (data: unknown) => void
  ) => () => void;
  /** 强制重启当前常驻 Sidecar，并重新执行启动握手 */
  restartSidecar?: () => Promise<void>;
}

// ==================== 插件加载与管理 ====================

/**
 * 插件安装信息
 */
export interface InstalledPlugin {
  /** 插件清单 */
  manifest: PluginManifest;
  /** 安装路径 (绝对路径) */
  installPath: string;
  /** 是否已启用 */
  enabled: boolean;
  /** 安装时间 */
  installedAt: number;
}

/**
 * 插件市场索引项
 */
export interface MarketPluginEntry {
  /** 插件 ID */
  id: string;
  /** 插件名称 */
  name: string;
  /** 版本 */
  version: string;
  /** 描述 */
  description: string;
  /** 作者 */
  author: string;
  /** 插件类型 */
  type: PluginType;
  /** 下载 URL (按平台) */
  downloadUrls: Partial<Record<PlatformKey, string>>;
  /** 支持的平台 */
  supportedPlatforms: PlatformKey[];
  /** 主机要求 */
  host: {
    appVersion: string;
    /** 插件 API 版本要求 (整数) */
    apiVersion?: number;
  };
}

/**
 * 插件市场索引
 */
export interface PluginMarketIndex {
  /** 索引版本 */
  version: string;
  /** 最后更新时间 */
  updatedAt: number;
  /** 插件列表 */
  plugins: MarketPluginEntry[];
}

/**
 * 插件加载选项
 */
export interface PluginLoadOptions {
  /** 是否为开发模式 */
  devMode: boolean;
  /** 开发模式下的插件源码目录 (相对于项目根目录) */
  devPluginsDir?: string;
  /** 生产模式下的插件安装目录 (绝对路径) */
  prodPluginsDir?: string;
}

/**
 * 插件加载结果
 */
export interface PluginLoadResult {
  /** 成功加载的插件代理列表 */
  plugins: PluginProxy[];
  /** 加载失败的插件列表 */
  failed: Array<{
    id: string;
    path: string;
    error: Error;
  }>;
}
