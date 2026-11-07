// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { get } from "lodash-es";
export interface FilterCondition {
  key: string;
  operator:
    | "eq"
    | "ne"
    | "contains"
    | "truthy"
    | "falsy"
    | "gt"
    | "ge"
    | "lt"
    | "le"
    | "custom";
  value?: any;
  customScript?: string;
  enabled?: boolean; // 是否启用此条件，默认为 true
}
export interface FilterOptions {
  dataPath?: string; // 如果 JSON 是个大对象，数组在某个属性里，比如 "data.items"
  conditions: FilterCondition[];
  keepUnmatched?: boolean; // 是否保留不匹配的（通常是剔除，所以默认 false）
}
export interface FilterResult {
  data: any;
  total: number;
  filtered: number;
  error?: string;
}
export type PlainTextFilterMethod = "random-remove";
export interface PlainTextFilterOptions {
  method: PlainTextFilterMethod;
  removeCount?: number;
  removeRatio?: number;
  keepCount?: number;
  removeMode?: "count" | "ratio" | "keep";
  ignoreEmptyLines?: boolean;
  keepKeywords?: string[]; // 包含这些关键字的行不参与删除，始终保留
  keepKeywordsEnabled?: boolean; // 是否启用保留关键字，默认启用
  seed?: number;
}
export interface PlainTextFilterResult {
  text: string;
  total: number;
  filtered: number;
  removed: number;
  error?: string;
}
/** 将纯文本拆分为行，同时保留原始换行符风格和末尾换行。 */
function splitPlainTextLines(input: string): {
  lines: string[];
  newline: string;
  hasTrailingNewline: boolean;
} {
  const newlineMatch = input.match(/\r\n|\n|\r/);
  const newline = newlineMatch?.[0] ?? "\n";
  const hasTrailingNewline = /\r\n$|\r$|\n$/.test(input);
  const lines = input.length === 0 ? [] : input.split(/\r\n|\n|\r/);
  if (hasTrailingNewline) lines.pop();
  return { lines, newline, hasTrailingNewline };
}
function createSeededRandom(seed: number): () => number {
  let state = Math.trunc(seed) >>> 0 || 0x6d2b79f5;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}
/** 对纯文本按行执行筛选方法。当前支持随机删行，后续方法可在此扩展。 */
export function applyPlainTextFilter(
  input: string,
  options: PlainTextFilterOptions
): PlainTextFilterResult {
  const { lines, newline, hasTrailingNewline } = splitPlainTextLines(input);
  const keepKeywords =
    options.keepKeywordsEnabled === false
      ? []
      : (options.keepKeywords ?? []).filter(
          (keyword) => typeof keyword === "string" && keyword.trim().length > 0
        );
  const eligibleIndexes = lines.reduce<number[]>((indexes, line, index) => {
    if (options.ignoreEmptyLines && line.trim().length === 0) return indexes;
    if (keepKeywords.some((keyword) => line.includes(keyword))) return indexes;
    indexes.push(index);
    return indexes;
  }, []);
  if (options.method !== "random-remove") {
    return {
      text: input,
      total: lines.length,
      filtered: lines.length,
      removed: 0,
      error: `不支持的纯文本筛选方法：${options.method}`,
    };
  }
  const removeMode = options.removeMode ?? "ratio";
  const rawValue =
    removeMode === "count"
      ? options.removeCount
      : removeMode === "keep"
        ? options.keepCount
        : options.removeRatio;
  const value = Number(rawValue ?? 0);
  if (
    !Number.isFinite(value) ||
    value < 0 ||
    (removeMode === "ratio" && value > 100)
  ) {
    return {
      text: input,
      total: lines.length,
      filtered: lines.length,
      removed: 0,
      error:
        removeMode === "count"
          ? "删除行数必须是大于等于 0 的数字"
          : removeMode === "keep"
            ? "目标保留行数必须是大于等于 0 的数字"
            : "删除比例必须在 0 到 100 之间",
    };
  }
  const removeCount = Math.min(
    eligibleIndexes.length,
    removeMode === "count"
      ? Math.floor(value)
      : removeMode === "keep"
        ? eligibleIndexes.length -
          Math.min(eligibleIndexes.length, Math.floor(value))
        : Math.round((eligibleIndexes.length * value) / 100)
  );
  const random =
    options.seed === undefined ? Math.random : createSeededRandom(options.seed);
  const shuffled = [...eligibleIndexes];
  for (let index = shuffled.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(random() * (index + 1));
    [shuffled[index], shuffled[swapIndex]] = [
      shuffled[swapIndex],
      shuffled[index],
    ];
  }
  const removedIndexes = new Set(shuffled.slice(0, removeCount));
  const resultLines = lines.filter((_, index) => !removedIndexes.has(index));
  const text =
    resultLines.join(newline) +
    (hasTrailingNewline && resultLines.length > 0 ? newline : "");
  return {
    text,
    total: lines.length,
    filtered: resultLines.length,
    removed: removeCount,
  };
}
/**
 * 执行过滤逻辑
 */
export function applyFilter(input: any, options: FilterOptions): FilterResult {
  try {
    let target = input;
    // 1. 定位目标数组
    if (options.dataPath) {
      target = get(input, options.dataPath);
    }
    if (!Array.isArray(target)) {
      if (typeof target === "object" && target !== null) {
        // 如果不是数组但是对象，尝试自动找数组字段（可选增强）
        return {
          data: target,
          total: 0,
          filtered: 0,
          error: "目标路径不是一个数组",
        };
      }
      return { data: target, total: 0, filtered: 0, error: "输入数据不是数组" };
    }
    const total = target.length;
    // 2. 执行过滤
    const filteredData = target.filter((item) => {
      const matched = options.conditions.every((cond) => {
        // 跳过未启用的条件
        if (cond.enabled === false) {
          return true;
        }
        // 支持多键 OR 逻辑 (逗号分隔)
        const keys = cond.key
          .split(",")
          .map((k) => k.trim())
          .filter(Boolean);
        // 如果没有键且不是自定义脚本，默认通过
        if (keys.length === 0 && cond.operator !== "custom") {
          return true;
        }
        // 内部判断函数
        const checkSingleKey = (key: string) => {
          const itemValue = get(item, key);
          switch (cond.operator) {
            case "eq":
              return itemValue === cond.value;
            case "ne":
              return itemValue !== cond.value;
            case "contains":
              return String(itemValue).includes(String(cond.value));
            case "truthy":
              return !!itemValue;
            case "falsy":
              return !itemValue;
            case "gt":
              return Number(itemValue) > Number(cond.value);
            case "ge":
              return Number(itemValue) >= Number(cond.value);
            case "lt":
              return Number(itemValue) < Number(cond.value);
            case "le":
              return Number(itemValue) <= Number(cond.value);
            default:
              return true;
          }
        };
        if (cond.operator === "custom") {
          if (!cond.customScript) return true;
          try {
            const fn = new Function(
              "item",
              "value",
              `return ${cond.customScript}`
            );
            return fn(item, cond.value);
          } catch (e) {
            return true;
          }
        }
        // 只要有一个键满足条件即可 (OR 逻辑)
        return keys.some((key) => checkSingleKey(key));
      });
      return options.keepUnmatched ? !matched : matched;
    });
    return {
      data: filteredData,
      total,
      filtered: filteredData.length,
    };
  } catch (err: any) {
    return {
      data: input,
      total: 0,
      filtered: 0,
      error: err.message || "过滤执行失败",
    };
  }
}
/**
 * 从参数字典解析过滤选项
 */
export function parseFilterOptions(args: Record<string, string>): {
  dataPath?: string;
  conditions: FilterCondition[];
  keepUnmatched: boolean;
  error?: string;
} {
  const dataPath = args.dataPath;
  const conditionsStr = args.conditions;
  const keepUnmatchedStr = args.keepUnmatched;
  // 解析 conditions（JSON 字符串）
  let conditions: FilterCondition[] = [];
  if (conditionsStr) {
    try {
      conditions = JSON.parse(conditionsStr);
    } catch (e) {
      return {
        dataPath,
        conditions: [],
        keepUnmatched: false,
        error: `conditions 参数格式错误，应为 JSON 数组: ${(e as Error).message}`,
      };
    }
  }
  if (!Array.isArray(conditions)) {
    return {
      dataPath,
      conditions: [],
      keepUnmatched: false,
      error: "conditions 参数格式错误，应为 JSON 数组",
    };
  }
  const declarativeOperators = new Set([
    "eq",
    "ne",
    "contains",
    "truthy",
    "falsy",
    "gt",
    "ge",
    "lt",
    "le",
  ]);
  for (const [index, condition] of conditions.entries()) {
    if (!condition || typeof condition !== "object") {
      return {
        dataPath,
        conditions: [],
        keepUnmatched: false,
        error: `conditions[${index}] 必须是对象`,
      };
    }
    if (
      condition.operator === "custom" ||
      Object.prototype.hasOwnProperty.call(condition, "customScript")
    ) {
      return {
        dataPath,
        conditions: [],
        keepUnmatched: false,
        error: "Agent 调用不支持 custom 操作符或 customScript",
      };
    }
    if (!declarativeOperators.has(condition.operator)) {
      return {
        dataPath,
        conditions: [],
        keepUnmatched: false,
        error: `conditions[${index}].operator 不受支持`,
      };
    }
    if (typeof condition.key !== "string") {
      return {
        dataPath,
        conditions: [],
        keepUnmatched: false,
        error: `conditions[${index}].key 必须是字符串`,
      };
    }
  }
  const keepUnmatched = keepUnmatchedStr === "true";
  return {
    dataPath,
    conditions,
    keepUnmatched,
  };
}
/**
 * 格式化过滤结果为文本（Agent 专用）
 */
export function formatFilterResult(result: FilterResult): string {
  if (result.error) {
    return `❌ 过滤失败：${result.error}`;
  }
  const lines: string[] = [];
  lines.push("## 数据筛选结果");
  lines.push("");
  lines.push(`- **总条数**: ${result.total}`);
  lines.push(`- **筛选后条数**: ${result.filtered}`);
  lines.push(`- **剔除条数**: ${result.total - result.filtered}`);
  lines.push("");
  if (result.filtered > 0) {
    lines.push("### 筛选结果数据 (JSON)");
    lines.push("");
    lines.push("```json");
    lines.push(JSON.stringify(result.data, null, 2));
    lines.push("```");
  } else {
    lines.push("*没有匹配的数据。*");
  }
  return lines.join("\n");
}
