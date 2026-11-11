// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { backendToolsClient } from "@/services/backend-tools-client";
import type { ToolArguments } from "@/shared/runtime/tools";
/** Receipt recovery retries observation; accepted work stays owned by the backend. */
export async function executeBackendTask<T>(
  toolId: string,
  method: string,
  args: ToolArguments,
  onAccepted?: () => void,
  onUnaccepted?: () => Promise<void>
): Promise<T> {
  const operationId = crypto.randomUUID();
  let receipt;
  try {
    receipt = await backendToolsClient.submit({
      operationId,
      toolId,
      method,
      args,
    });
  } catch (error) {
    try {
      receipt = await backendToolsClient.findTask(operationId);
    } catch {
      // Unknown acceptance keeps private input available to a possibly running task.
      throw error;
    }
    if (!receipt) {
      await onUnaccepted?.();
      throw error;
    }
  }
  onAccepted?.();
  let task = await backendToolsClient.waitForTask(receipt.id);
  if (task.status === "cancelled") {
    await backendToolsClient.cancelAndDrain(receipt.id);
    task = await backendToolsClient.waitForTask(receipt.id);
  }
  if (task.status !== "completed" || task.resultClearedAt !== undefined)
    throw Object.assign(
      Error(task.error?.message ?? "操作已结束，请在工具任务查看详情"),
      { code: task.error?.code, details: task.result }
    );
  return task.result as T;
}
