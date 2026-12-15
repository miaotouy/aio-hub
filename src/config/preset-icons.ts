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
 * 预设图标配置
 *
 * 这个文件定义了所有可用的预设图标信息。
 * 图标按分类组织，用于在 UI 中展示可选的预设图标。
 */

import type { PresetIconInfo } from "../types/model-metadata";
import { MANUAL_PRESET_ICONS, USER_ADDED_ICONS } from "./preset-icons-data";
import lobeIcons from "./lobe-icon-urls";

// public 目录按原路径提供资源，只需要文件名。
const localIcons = Object.keys(
  import.meta.glob("../../public/model-icons/*.{svg,png,jpg,webp}")
);

function modelIconPath(path: string) {
  return `/model-icons/${path.split("/").pop()}`;
}

export const LOBE_ICONS_MAP: Record<string, string> = Object.fromEntries(
  Object.entries(lobeIcons).map(([path, url]) => [modelIconPath(path), url])
);
export const LOCAL_ICONS_MAP: Record<string, string> = Object.fromEntries(
  localIcons.map(modelIconPath).map((path) => [path, path])
);

/**
 * 所有可用图标的列表（动态生成）
 * 仅包含带路径的完整名
 */
export const AVAILABLE_ICONS = [
  ...new Set([...Object.keys(LOBE_ICONS_MAP), ...Object.keys(LOCAL_ICONS_MAP)]),
].sort();

/**
 * 自动生成其他图标列表
 * 过滤掉已经在手动列表中存在的图标
 */
const manualPaths = new Set([
  ...MANUAL_PRESET_ICONS.map((i) =>
    i.path.startsWith("/") ? i.path : `/model-icons/${i.path}`
  ),
  ...USER_ADDED_ICONS.map((i) =>
    i.path.startsWith("/") ? i.path : `/model-icons/${i.path}`
  ),
]);

const autoIcons: PresetIconInfo[] = AVAILABLE_ICONS.filter(
  (path) => !manualPaths.has(path)
).map((path) => {
  // 简单的名称处理
  // 1. 移除路径前缀和扩展名
  let name = path
    .split("/")
    .pop()!
    .replace(/\.[^/.]+$/, "");

  // 2. 将连字符替换为空格，保留完整语义以区分不同变体（如 color, text）
  name = name.replace(/-/g, " ");

  // 3. 每个单词首字母大写 (Title Case)
  name = name.replace(/\b\w/g, (c) => c.toUpperCase());

  // 4. 特殊处理：将常见的 Color, Text 等词加上括号，使其更像变体说明（可选，视审美而定，这里选择直接展示更清晰）
  // 例如: "Openai Color" vs "Openai"

  return {
    name: name,
    path: path,
    suggestedFor: [],
    category: "未分类图标", // 统一归类到新分类
  };
});

/**
 * 最终导出的预设图标列表（包含手动精选、用户自建和自动生成的）
 * 此时 path 已经全部是带路径的完整名
 */
export const PRESET_ICONS: PresetIconInfo[] = [
  ...MANUAL_PRESET_ICONS.map((i) => ({
    ...i,
    path: i.path.startsWith("/") ? i.path : `/model-icons/${i.path}`,
  })),
  ...USER_ADDED_ICONS.map((i) => ({
    ...i,
    path: i.path.startsWith("/") ? i.path : `/model-icons/${i.path}`,
  })),
  ...autoIcons,
];
