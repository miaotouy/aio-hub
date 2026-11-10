// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import type { StoredToolTask } from "./storage";
import { assertJson, ToolRuntimeError } from "./types";
import { dataObject } from "../storage/json-document";

export const LEGACY_ASYNC_FILE = "tool-calling/async-tasks.json";
export const LEGACY_ASYNC_BACKUP = "tool-calling/backups/async-tasks-";
const canonical = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(canonical)
    : dataObject(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, canonical(value[key])])
        )
      : value;
const hash = (value: unknown) =>
  createHash("sha256")
    .update(JSON.stringify(canonical(value)))
    .digest("hex");
const text = (v: unknown): v is string => typeof v === "string";
const time = (v: unknown) =>
  v === undefined || (Number.isSafeInteger(v) && (v as number) >= 0);
const id = (v: unknown): v is string => text(v) && !!v && v.length <= 128;
const invalid = (): never => {
  throw new ToolRuntimeError(
    "INVALID_LEGACY_TASKS",
    "旧异步任务记录损坏，原文件已保留，请检查后重新启动"
  );
};
export function validateLegacyAsyncMetadata(v: unknown): void {
  if (
    !dataObject(v) ||
    !text(v.requestId) ||
    !text(v.toolName) ||
    !time(v.startedAt) ||
    !time(v.completedAt) ||
    (v.retriedFrom !== undefined && !id(v.retriedFrom)) ||
    (v.resultAssetIds !== undefined &&
      (!Array.isArray(v.resultAssetIds) || !v.resultAssetIds.every(id)))
  )
    invalid();
}
/** Validate the complete source before importing any task; exact bytes remain in its backup. */
export function importLegacyAsyncTasks(value: unknown): StoredToolTask[] {
  assertJson(value);
  if (
    !dataObject(value) ||
    value.version !== "1.0.0" ||
    !dataObject(value.tasks)
  )
    return invalid();
  return Object.entries(value.tasks).map(([key, v]) => {
    if (
      !dataObject(v) ||
      !id(v.taskId) ||
      key !== v.taskId ||
      !text(v.requestId) ||
      !id(v.toolId) ||
      !id(v.methodName) ||
      !text(v.toolName) ||
      !dataObject(v.args) ||
      ![
        "pending",
        "running",
        "completed",
        "failed",
        "cancelled",
        "interrupted",
      ].includes(v.status as string) ||
      !Number.isSafeInteger(v.createdAt) ||
      (v.createdAt as number) < 0 ||
      !time(v.startedAt) ||
      !time(v.completedAt) ||
      typeof v.cancellable !== "boolean" ||
      (v.result !== undefined && !text(v.result)) ||
      (v.error !== undefined && !text(v.error)) ||
      (v.progressMessage !== undefined && !text(v.progressMessage)) ||
      (v.progress !== undefined &&
        (typeof v.progress !== "number" ||
          !Number.isFinite(v.progress) ||
          v.progress < 0 ||
          v.progress > 100)) ||
      (v.retriedFrom !== undefined && !id(v.retriedFrom)) ||
      (v.resultAssetIds !== undefined &&
        (!Array.isArray(v.resultAssetIds) || !v.resultAssetIds.every(id))) ||
      (v.progressLogs !== undefined &&
        (!Array.isArray(v.progressLogs) ||
          v.progressLogs.some(
            (log) =>
              !dataObject(log) ||
              !time(log.timestamp) ||
              log.timestamp === undefined ||
              !text(log.message) ||
              typeof log.percent !== "number" ||
              log.percent < 0 ||
              log.percent > 100
          )))
    )
      return invalid();
    const task =
      v as unknown as import("../../shared/runtime/async-task").AsyncTaskMetadata;
    const snapshot: StoredToolTask["snapshot"] = {
      id: task.taskId,
      operationId: "legacy-async:" + hash(task.taskId),
      toolId: task.toolId,
      method: task.methodName,
      status: task.status === "pending" ? "accepted" : task.status,
      createdAt: task.createdAt,
      updatedAt: Math.max(
        task.createdAt,
        task.startedAt ?? 0,
        task.completedAt ?? 0
      ),
      legacyAsync: {
        requestId: task.requestId,
        toolName: task.toolName,
        ...(task.startedAt === undefined ? {} : { startedAt: task.startedAt }),
        ...(task.completedAt === undefined
          ? {}
          : { completedAt: task.completedAt }),
        ...(task.retriedFrom === undefined
          ? {}
          : { retriedFrom: task.retriedFrom }),
        ...(task.resultAssetIds === undefined
          ? {}
          : { resultAssetIds: [...task.resultAssetIds] }),
      },
      ...(task.result === undefined ? {} : { result: task.result }),
      ...(task.error === undefined
        ? {}
        : { error: { code: "LEGACY_TASK_FAILED", message: task.error } }),
      ...(task.progress === undefined && task.progressMessage === undefined
        ? {}
        : {
            progress: {
              message: task.progressMessage ?? "",
              ...(task.progress === undefined ? {} : { value: task.progress }),
            },
          }),
    };
    return { fingerprint: hash(["legacy-async", task]), snapshot };
  });
}
