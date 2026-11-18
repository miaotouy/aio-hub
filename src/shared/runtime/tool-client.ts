// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import type {
  JsonValue,
  ToolArguments,
  ToolRuntimeRpc,
  ToolTaskCommand,
  ToolAgentTaskCommand,
  ToolTaskCursor,
  ToolTaskSnapshot,
} from "./tools";
export interface BackendToolTransport {
  call<M extends keyof ToolRuntimeRpc>(
    method: M,
    payload: ToolRuntimeRpc[M]["params"]
  ): Promise<ToolRuntimeRpc[M]["result"]>;
}
export interface ToolTaskObserver {
  signal?: AbortSignal;
  onProgress?(task: ToolTaskSnapshot): void;
  /** Returning no decision leaves the durable request pending. */
  onApproval?(
    task: ToolTaskSnapshot,
    signal: AbortSignal
  ): Promise<"approve" | "deny" | undefined>;
}
const terminal = (task: ToolTaskSnapshot) =>
  ["completed", "failed", "cancelled", "interrupted"].includes(task.status);
function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const finish = () => {
      signal?.removeEventListener("abort", abort);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    const abort = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      reject(signal?.reason);
    };
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
  });
}
export function createToolTaskWaiter(ports: {
  read(
    id: string,
    cursor?: ToolTaskCursor
  ): Promise<ToolRuntimeRpc["tools.getTask"]["result"]>;
  resolveApproval(
    command: ToolRuntimeRpc["tools.resolveApproval"]["params"]
  ): Promise<unknown>;
  wait(
    task: ToolTaskSnapshot,
    cursor: ToolTaskCursor,
    signal: AbortSignal
  ): Promise<void>;
}) {
  return async function waitForTask(
    taskId: string,
    observer?: ToolTaskObserver
  ): Promise<ToolTaskSnapshot> {
    let cursor: ToolTaskCursor | undefined;
    let decision: { id: string; controller: AbortController } | undefined;
    const failed = new AbortController();
    const signal = observer?.signal
      ? AbortSignal.any([observer.signal, failed.signal])
      : failed.signal;
    const stopDecision = () => {
      decision?.controller.abort();
      decision = undefined;
    };
    const abort = () => stopDecision();
    observer?.signal?.addEventListener("abort", abort, { once: true });
    try {
      for (;;) {
        observer?.signal?.throwIfAborted();
        signal.throwIfAborted();
        const next = await ports.read(taskId, cursor);
        const task = next.snapshot;
        cursor = next.cursor;
        observer?.signal?.throwIfAborted();
        observer?.onProgress?.(task);
        if (
          task.status !== "waitingApproval" ||
          task.approval?.id !== decision?.id
        )
          stopDecision();
        if (terminal(task)) return task;
        if (
          task.status === "waitingApproval" &&
          task.approval?.status === "pending" &&
          task.approval.phase !== "arbitrating" &&
          observer?.onApproval &&
          !decision
        ) {
          const pending = {
            id: task.approval.id,
            controller: new AbortController(),
          };
          decision = pending;
          // Continue observing while a window displays a prompt; another window may settle it.
          void Promise.resolve()
            .then(() => observer.onApproval!(task, pending.controller.signal))
            .then(async (choice) => {
              if (
                !choice ||
                pending.controller.signal.aborted ||
                observer.signal?.aborted
              )
                return;
              try {
                await ports.resolveApproval({
                  taskId,
                  approvalId: pending.id,
                  decision: choice,
                });
              } catch (error) {
                const code = (error as { code?: string })?.code;
                if (
                  ![
                    "APPROVAL_CONFLICT",
                    "APPROVAL_EXPIRED",
                    "APPROVAL_NOT_FOUND",
                  ].includes(code ?? "")
                )
                  throw error;
              }
            })
            .catch((error) => {
              if (!pending.controller.signal.aborted) failed.abort(error);
            });
        }
        await ports.wait(task, cursor, signal);
      }
    } finally {
      observer?.signal?.removeEventListener("abort", abort);
      stopDecision();
    }
  };
}
/** External callers can reconnect using only the public request/response transport. */
export function createBackendToolsClient(transport: BackendToolTransport) {
  const waitForTask = createToolTaskWaiter({
    read: (taskId, cursor) =>
      transport.call("tools.getTask", {
        taskId,
        ...(cursor ? { cursor } : {}),
      }),
    resolveApproval: (input) => transport.call("tools.resolveApproval", input),
    wait: (task, _cursor, signal) =>
      delay(task.status === "waitingApproval" ? 250 : 40, signal),
  });
  function resultOf<T>(task: ToolTaskSnapshot): T {
    if (task.status !== "completed")
      throw Object.assign(new Error(task.error?.message ?? "工具执行已结束"), {
        code: task.error?.code ?? task.status,
        taskId: task.id,
        taskSnapshot: task,
      });
    if (task.resultClearedAt !== undefined)
      throw Object.assign(new Error("任务结果已清除，请使用新的操作重新执行"), {
        code: "TASK_RESULT_CLEARED",
        taskId: task.id,
        taskSnapshot: task,
      });
    return task.result as T;
  }
  return {
    query: <T = JsonValue>(
      toolId: string,
      method: string,
      args: ToolArguments
    ) => transport.call("tools.query", { toolId, method, args }) as Promise<T>,
    list: () => transport.call("tools.list", null),
    describeAgent: (input: ToolRuntimeRpc["tools.describeAgent"]["params"]) =>
      transport.call("tools.describeAgent", input),
    getContext: (toolId: string, settings: ToolArguments) =>
      transport.call("tools.getContext", { toolId, settings }),
    listTasks: () => transport.call("tools.listTasks", null),
    taskHistory: (query: ToolRuntimeRpc["tools.taskHistory"]["params"] = {}) =>
      transport.call("tools.taskHistory", query),
    findTask: (operationId: string) =>
      transport.call("tools.findTask", { operationId }),
    listApprovals: () => transport.call("tools.listApprovals", null),
    resolveApproval: (
      decision: ToolRuntimeRpc["tools.resolveApproval"]["params"]
    ) => transport.call("tools.resolveApproval", decision),
    getToolSettings: (toolId: string) =>
      transport.call("tools.getToolSettings", { toolId }),
    saveToolSettings: (
      command: ToolRuntimeRpc["tools.saveToolSettings"]["params"]
    ) => transport.call("tools.saveToolSettings", command),
    getProcessPermissions: (agentId: string) =>
      transport.call("tools.getProcessPermissions", { agentId }),
    saveProcessPermissions: (
      command: ToolRuntimeRpc["tools.saveProcessPermissions"]["params"]
    ) => transport.call("tools.saveProcessPermissions", command),
    getSettings: () => transport.call("tools.getSettings", null),
    saveSettings: (settings: ToolRuntimeRpc["tools.saveSettings"]["params"]) =>
      transport.call("tools.saveSettings", settings),
    submit: (command: ToolTaskCommand) =>
      transport.call("tools.submit", command),
    submitUser: (command: ToolTaskCommand) =>
      transport.call("tools.submitUser", command),
    submitAgent: (command: ToolAgentTaskCommand) =>
      transport.call("tools.submitAgent", command),
    read: (taskId: string, cursor?: ToolTaskCursor) =>
      transport.call("tools.getTask", {
        taskId,
        ...(cursor ? { cursor } : {}),
      }),
    resolveFileRecovery: (taskId: string, expectedVersion: string) =>
      transport.call("tools.resolveFileRecovery", { taskId, expectedVersion }),
    clearTaskResult: (taskId: string) =>
      transport.call("tools.clearTaskResult", { taskId }),
    cancel: (taskId: string) => transport.call("tools.cancel", { taskId }),
    cancelAndDrain: (taskId: string) =>
      transport.call("tools.cancelAndDrain", { taskId }),
    waitForTask,
    async execute<T = JsonValue>(
      toolId: string,
      method: string,
      args: ToolArguments,
      observe?: ToolTaskObserver & { operationId?: string }
    ): Promise<T> {
      observe?.signal?.throwIfAborted();
      const receipt = await transport.call("tools.submit", {
        operationId: observe?.operationId ?? crypto.randomUUID(),
        toolId,
        method,
        args,
      });
      return resultOf<T>(await waitForTask(receipt.id, observe));
    },
    async executeAgent<T = JsonValue>(
      command: ToolAgentTaskCommand,
      observe?: ToolTaskObserver
    ): Promise<T> {
      observe?.signal?.throwIfAborted();
      const receipt = await transport.call("tools.submitAgent", command);
      return resultOf<T>(await waitForTask(receipt.id, observe));
    },
  };
}
