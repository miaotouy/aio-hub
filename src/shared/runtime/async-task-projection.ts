// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { AsyncTaskMetadata } from "./async-task";
import type { ToolTaskSnapshot } from "./tools";
/** Read-only compatibility projection for saved tool messages and their context. */
export function projectAsyncTask(task: ToolTaskSnapshot): AsyncTaskMetadata {
  const legacy = task.legacyAsync;
  const active = ["accepted", "running", "waitingApproval"].includes(
    task.status
  );
  return {
    taskId: task.id,
    requestId: legacy?.requestId ?? task.operationId,
    toolId: task.toolId,
    methodName: task.method,
    toolName: legacy?.toolName ?? task.toolId + "." + task.method,
    args: {},
    createdAt: task.createdAt,
    status:
      task.status === "accepted"
        ? "pending"
        : task.status === "waitingApproval"
          ? "running"
          : task.status,
    cancellable: active,
    ...(legacy?.startedAt === undefined ? {} : { startedAt: legacy.startedAt }),
    ...(!active ? { completedAt: legacy?.completedAt ?? task.updatedAt } : {}),
    ...(task.progress
      ? {
          progress: task.progress.value,
          progressMessage: task.progress.message,
        }
      : {}),
    ...(task.resultClearedAt !== undefined
      ? { result: "任务结果已清理" }
      : task.result === undefined
        ? {}
        : {
            result:
              typeof task.result === "string"
                ? task.result
                : JSON.stringify(task.result),
          }),
    ...(task.error ? { error: task.error.message } : {}),
    ...(task.resultClearedAt === undefined && legacy?.resultAssetIds
      ? { resultAssetIds: [...legacy.resultAssetIds] }
      : {}),
    ...(legacy?.retriedFrom ? { retriedFrom: legacy.retriedFrom } : {}),
  };
}
