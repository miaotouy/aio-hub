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
import { appDataDir, join } from "@/platform/native/path";
// 注意：此文件不能导入 logger.ts，因为 logger.ts 依赖本文件（会造成循环依赖导致 TDZ 错误）
// 使用 console.log/warn 代替

let cachedConfigDir: string | null = null;
// Promise 缓存：防止并发调用时多次触发后端请求
let pendingPromise: Promise<string> | null = null;

/**
 * 获取应用数据根目录。
 *
 * 安装器选择的位置、便携模式和平台默认目录均由后端统一解析。
 * 后端不可用时回退到 Tauri 默认的 appDataDir()。
 * 使用 Promise 缓存确保并发调用只触发一次后端请求。
 */
export async function getAppConfigDir(): Promise<string> {
  if (cachedConfigDir) {
    return cachedConfigDir;
  }
  if (pendingPromise) {
    return pendingPromise;
  }

  pendingPromise = (async () => {
    try {
      const configDir = await invoke<string>("get_app_config_dir");
      cachedConfigDir = configDir;
      console.debug("[AppPath] 已通过后端获取应用配置目录", {
        path: configDir,
      });
      return configDir;
    } catch (error) {
      console.warn(
        "[AppPath] 通过后端获取应用配置目录失败，将使用默认路径",
        error
      );
      const defaultDir = await appDataDir();
      cachedConfigDir = defaultDir;
      return defaultDir;
    } finally {
      pendingPromise = null;
    }
  })();

  return pendingPromise;
}

let pendingWorkDir: Promise<string> | null = null;

export async function getDefaultAppWorkDir(): Promise<string> {
  const root = await getAppConfigDir();
  if (!root) throw new Error("无法获取应用数据目录");
  return join(root, "workspace");
}

/** 按需创建应用数据目录内的默认任务工作目录。 */
export async function getAppWorkDir(): Promise<string> {
  if (pendingWorkDir) return pendingWorkDir;
  pendingWorkDir = (async () => {
    const path = await getDefaultAppWorkDir();
    await invoke("create_dir_force", { path });
    return path;
  })();
  try {
    return await pendingWorkDir;
  } finally {
    // 后续任务可重新创建被用户清理的工作目录；并发创建复用同一次请求。
    pendingWorkDir = null;
  }
}
