// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolTaskHistoryQuery } from "../../shared/runtime/tools";
import { ToolRuntimeError } from "./types";
import { isToolId } from "../../shared/runtime/tool-id";

export const TOOL_HOT_TASK_LIMIT = 1000;
export const TOOL_HOT_BYTES = 64 * 1024 ** 2;
export const TOOL_HOT_AGE_MS = 30 * 24 * 60 * 60 * 1000;
export function taskHistoryQuery(
  value: ToolTaskHistoryQuery
): Required<Pick<ToolTaskHistoryQuery, "limit">> & ToolTaskHistoryQuery {
  const invalid = (): never => {
    throw new ToolRuntimeError(
      "INVALID_TASK_HISTORY",
      "任务历史查询无效，请刷新后重试"
    );
  };
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).some(
      (key) => !["limit", "before", "toolId"].includes(key)
    ) ||
    (value.limit !== undefined &&
      (!Number.isSafeInteger(value.limit) ||
        value.limit < 1 ||
        value.limit > 100)) ||
    (value.toolId !== undefined && !isToolId(value.toolId))
  )
    invalid();
  if (
    value.before !== undefined &&
    (!value.before ||
      typeof value.before !== "object" ||
      Array.isArray(value.before) ||
      Object.keys(value.before).some(
        (key) => !["createdAt", "id"].includes(key)
      ) ||
      !Number.isSafeInteger(value.before.createdAt) ||
      value.before.createdAt < 0 ||
      typeof value.before.id !== "string" ||
      !value.before.id ||
      value.before.id.length > 128)
  )
    invalid();
  return {
    limit: value.limit ?? 50,
    ...(value.before ? { before: { ...value.before } } : {}),
    ...(value.toolId ? { toolId: value.toolId } : {}),
  };
}
