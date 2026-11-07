// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import {
  applyFilter,
  parseFilterOptions,
} from "../../../shared/tools/data-filter";
export {
  applyPlainTextFilter,
  applyFilter,
  parseFilterOptions,
  formatFilterResult,
} from "../../../shared/tools/data-filter";
import type { FilterResult } from "../../../shared/tools/data-filter";
export type {
  FilterCondition,
  FilterOptions,
  FilterResult,
  PlainTextFilterMethod,
  PlainTextFilterOptions,
  PlainTextFilterResult,
} from "../../../shared/tools/data-filter";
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
import { readTextFile } from "@/platform/native/fs";
import yaml from "js-yaml";
import { createModuleLogger } from "@/utils/logger";
const logger = createModuleLogger("tools/data-filter/logic");
/**
 * 加载并解析文件（JSON 或 YAML）
 */
export async function loadDataFile(path: string): Promise<{
  data: any;
  error?: string;
}> {
  try {
    logger.debug("开始加载数据文件", { path });
    const content = await readTextFile(path);
    let data: any;
    if (path.endsWith(".yaml") || path.endsWith(".yml")) {
      data = yaml.load(content);
    } else {
      try {
        data = JSON.parse(content);
      } catch (e) {
        // 如果 JSON 解析失败，尝试作为 YAML 解析（有些文件没后缀或者是 YAML）
        data = yaml.load(content);
      }
    }
    return { data };
  } catch (error: any) {
    return {
      data: null,
      error: `读取或解析文件失败: ${error.message}`,
    };
  }
}
/**
 * Agent 专用：从文件路径和参数字典执行完整过滤流程
 */
export async function applyFilterFromFile(
  args: Record<string, string>
): Promise<FilterResult> {
  const path = args.path;
  if (!path) {
    return {
      data: null,
      total: 0,
      filtered: 0,
      error: "缺少必要参数：path",
    };
  }
  // 1. 加载文件
  const { data, error: loadError } = await loadDataFile(path);
  if (loadError) {
    return {
      data: null,
      total: 0,
      filtered: 0,
      error: loadError,
    };
  }
  // 2. 解析过滤选项
  const options = parseFilterOptions(args);
  if (options.error) {
    return {
      data: null,
      total: 0,
      filtered: 0,
      error: options.error,
    };
  }
  // 3. 执行过滤
  return applyFilter(data, {
    dataPath: options.dataPath,
    conditions: options.conditions,
    keepUnmatched: options.keepUnmatched,
  });
}
