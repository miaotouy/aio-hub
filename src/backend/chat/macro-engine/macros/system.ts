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
 * 系统信息宏集合
 * 提供操作系统、环境等相关信息
 */

import type { MacroRegistry } from "../runtime/registry";
import {
  MacroPhase,
  MacroType,
  type MacroDefinition,
} from "../../../../shared/chat/macros/definitions";
import type { ContextLogger } from "../../../../shared/chat/pipeline/ports";
export interface SystemMacroPorts {
  type(): string;
  version(): string;
  arch(): string;
  platform(): string;
  hostname(): Promise<string | null>;
  locale(): Promise<string | null>;
  getVersion(): Promise<string>;
  workspacePath?(sessionId?: string): Promise<string>;
  logger: ContextLogger;
}

/**
 * 注册系统信息宏
 */
export function registerSystemMacros(
  registry: MacroRegistry,
  ports: SystemMacroPorts
): void {
  const {
    type,
    version,
    arch,
    platform,
    hostname,
    locale,
    getVersion,
    logger,
  } = ports;
  const systemMacros: MacroDefinition[] = [
    ...(["sessionWorkspace", "globalWorkspace"] as const).map(
      (name): MacroDefinition => ({
        name,
        type: MacroType.VALUE,
        phase: MacroPhase.SUBSTITUTE,
        description:
          name === "sessionWorkspace"
            ? "当前会话工作区的绝对路径（无会话时为空）"
            : "全局共享工作区的绝对路径",
        example: `{{${name}}}`,
        acceptsArgs: false,
        priority: 100,
        supported: true,
        dynamic: true,
        contextFree: name === "globalWorkspace",
        execute: async (context) => {
          const sessionId = context.detail?.id ?? context.index?.id;
          if (name === "sessionWorkspace" && !sessionId) return "";
          return (
            ports.workspacePath?.(
              name === "sessionWorkspace" ? sessionId : undefined
            ) ?? ""
          );
        },
      })
    ),
    // 操作系统类型
    {
      name: "os",
      type: MacroType.VALUE,
      phase: MacroPhase.SUBSTITUTE,
      description: "操作系统名称 (如 windows, macos, linux)",
      example: "{{os}}",
      acceptsArgs: false,
      priority: 100,
      supported: true,
      contextFree: true,
      execute: async () => {
        try {
          return type();
        } catch (error) {
          logger.warn("获取操作系统类型失败", { error });
          return "Unknown";
        }
      },
    },

    // 操作系统版本
    {
      name: "osVersion",
      type: MacroType.VALUE,
      phase: MacroPhase.SUBSTITUTE,
      description: "操作系统版本号",
      example: "{{osVersion}}",
      acceptsArgs: false,
      priority: 100,
      supported: true,
      contextFree: true,
      execute: async () => {
        try {
          return version();
        } catch (error) {
          logger.warn("获取操作系统版本失败", { error });
          return "Unknown";
        }
      },
    },

    // 系统架构
    {
      name: "arch",
      type: MacroType.VALUE,
      phase: MacroPhase.SUBSTITUTE,
      description: "CPU 架构 (如 x86_64, aarch64)",
      example: "{{arch}}",
      acceptsArgs: false,
      priority: 100,
      supported: true,
      contextFree: true,
      execute: async () => {
        try {
          return arch();
        } catch (error) {
          logger.warn("获取系统架构失败", { error });
          return "Unknown";
        }
      },
    },

    // 平台名称
    {
      name: "platform",
      type: MacroType.VALUE,
      phase: MacroPhase.SUBSTITUTE,
      description: "平台名称 (如 windows, linux, macos)",
      example: "{{platform}}",
      acceptsArgs: false,
      priority: 100,
      supported: true,
      contextFree: true,
      execute: async () => {
        try {
          return platform();
        } catch (error) {
          logger.warn("获取平台名称失败", { error });
          return "Unknown";
        }
      },
    },

    // 主机名
    {
      name: "hostname",
      type: MacroType.VALUE,
      phase: MacroPhase.SUBSTITUTE,
      description: "计算机主机名",
      example: "{{hostname}}",
      acceptsArgs: false,
      priority: 100,
      supported: true,
      contextFree: true,
      execute: async () => {
        try {
          const name = await hostname();
          return name || "Unknown";
        } catch (error) {
          logger.warn("获取主机名失败", { error });
          return "Unknown";
        }
      },
    },

    // 应用版本号
    {
      name: "appVersion",
      type: MacroType.VALUE,
      phase: MacroPhase.SUBSTITUTE,
      description: "AIO Hub 应用版本号",
      example: "{{appVersion}}",
      acceptsArgs: false,
      priority: 100,
      supported: true,
      contextFree: true,
      execute: async () => {
        try {
          return await getVersion();
        } catch (error) {
          logger.warn("获取应用版本号失败", { error });
          return "Unknown";
        }
      },
    },

    // 系统语言环境
    {
      name: "locale",
      type: MacroType.VALUE,
      phase: MacroPhase.SUBSTITUTE,
      description: "系统语言环境 (如 zh-CN, en-US)",
      example: "{{locale}}",
      acceptsArgs: false,
      priority: 100,
      supported: true,
      contextFree: true,
      execute: async () => {
        try {
          const loc = await locale();
          return loc || "Unknown";
        } catch (error) {
          logger.warn("获取系统语言环境失败", { error });
          return "Unknown";
        }
      },
    },
  ];

  registry.registerMany(systemMacros);
}
