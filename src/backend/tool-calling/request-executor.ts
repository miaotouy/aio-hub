// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import type { createBackendToolsClient } from "../../shared/runtime/tool-client";
export type ToolRequestClient = Pick<
  ReturnType<typeof createBackendToolsClient>,
  "submitUser" | "waitForTask"
> & {
  queuesAfterApproval?: true;
  submitAgent(
    command: ToolAgentTaskCommand,
    after?: Promise<void>
  ): Promise<ToolTaskSnapshot>;
};
import type {
  ToolAgentTaskCommand,
  ToolArguments,
  ToolTaskSnapshot,
} from "@/shared/runtime/tools";
import type {
  ToolContext,
  ToolMethodResult,
  ToolResultWithLocalMedia,
} from "@/services/types";
import type {
  ParsedToolRequest,
  ToolExecutionResult,
  ToolApprovalResult,
  ToolApprovalSecurityContext,
  ToolStatusObserver,
} from "../../shared/tool-calling/types";
import type { ToolCallConfig } from "../../shared/agents/types";
import { stringifyToolResult } from "../../utils/toolResult";

export interface ExecutorOptions {
  /** Only native composition needs the unformatted JSON of each child. */
  captureResult?: boolean;
  config: ToolCallConfig;
  agent?: ToolContext["agent"];
  /** Explicit user action in the tool tester; chat always supplies a saved Agent. */
  caller?: "user";
  delegationDepth?: number;
  modelBinding?: ToolContext["modelBinding"];
  /** Stops this observer; accepted work is cancelled through the task command. */
  signal?: AbortSignal;
  onBeforeExecute?: (
    request: ParsedToolRequest,
    security?: ToolApprovalSecurityContext
  ) => Promise<ToolApprovalResult | boolean>;
  onStatusChange?: ToolStatusObserver;
}
function failure(
  request: ParsedToolRequest,
  message: string,
  durationMs: number,
  code?: string,
  taskId?: string
): ToolExecutionResult {
  return {
    requestId: request.requestId,
    toolName: request.toolName,
    status: code === "APPROVAL_DENIED" ? "denied" : "error",
    result: message,
    durationMs,
    metadata: {
      ...(code ? { failureType: code } : {}),
      ...(taskId ? { taskId } : {}),
    },
  };
}
/** Keep the exit status and both ends of diagnostics ahead of the chat budget. */
function processReceipt(task: ToolTaskSnapshot) {
  const data = task.result;
  if (
    task.toolId !== "process" ||
    !data ||
    typeof data !== "object" ||
    Array.isArray(data) ||
    typeof data.stdout !== "string" ||
    typeof data.stderr !== "string"
  )
    return;
  const {
    exitCode,
    stdout,
    stderr,
    truncated,
    durationMs: _duration,
    ...rest
  } = data;
  const failed = task.status !== "completed" || exitCode !== 0;
  let shortened = false;
  const excerpt = (text: string) => {
    if (!failed || text.length <= 4096) return text;
    shortened = true;
    const head = text.slice(0, 2048).replace(/[\ud800-\udbff]$/, "");
    const tail = text.slice(-2048).replace(/^[\udc00-\udfff]/, "");
    return `${head}\n[…省略 ${text.length - head.length - tail.length} 字符…]\n${tail}`;
  };
  const text = JSON.stringify({
    exitCode,
    ...(truncated && { truncated }),
    ...rest,
    ...(stderr && { stderr: excerpt(stderr) }),
    ...(stdout && { stdout: excerpt(stdout) }),
  });
  return { text, shortened };
}
function present(
  task: ToolTaskSnapshot,
  request: ParsedToolRequest,
  started: number,
  { caller, captureResult }: ExecutorOptions
): ToolExecutionResult {
  const output =
    caller !== "user" &&
    (task.status === "completed" || task.status === "failed")
      ? processReceipt(task)
      : undefined;
  const outputMetadata = output?.shortened
    ? { shortenedProcessOutput: true }
    : {};
  if (task.status !== "completed") {
    const result = failure(
      request,
      task.error?.message ?? "工具任务已结束",
      Date.now() - started,
      task.error?.code ?? task.status,
      task.id
    );
    if (captureResult && task.status !== "failed") result.interrupted = true;
    if (output) result.result += "\n" + output.text;
    result.metadata = {
      ...result.metadata,
      ...outputMetadata,
      ...(task.approvalOrigin ? { approvalOrigin: task.approvalOrigin } : {}),
      ...(task.approval?.audit ? { approvalAudit: task.approval.audit } : {}),
    };
    return result;
  }
  const data = task.result;
  const structured =
    data !== null &&
    typeof data === "object" &&
    "executionMetadata" in data &&
    "result" in data
      ? (data as unknown as ToolMethodResult)
      : undefined;
  let value = structured ? structured.result : data;
  let localMedia = structured?.localMedia;
  if (
    value !== null &&
    typeof value === "object" &&
    "localMedia" in value &&
    Array.isArray(value.localMedia)
  ) {
    const { localMedia: media, ...text } = value as ToolResultWithLocalMedia &
      Record<string, unknown>;
    localMedia ??= media;
    value = text;
  }
  const failed =
    value !== null &&
    typeof value === "object" &&
    "success" in value &&
    value.success === false;
  return {
    requestId: request.requestId,
    toolName: request.toolName,
    status: failed ? "error" : "success",
    result: output?.text ?? stringifyToolResult(value),
    ...(captureResult ? { structuredResult: value } : {}),
    durationMs: Date.now() - started,
    ...(localMedia?.length ? { localMedia } : {}),
    metadata: {
      ...structured?.executionMetadata,
      ...outputMetadata,
      taskId: task.id,
      ...(task.approvalOrigin ? { approvalOrigin: task.approvalOrigin } : {}),
      ...(task.approval?.audit ? { approvalAudit: task.approval.audit } : {}),
    },
  };
}
async function executeSingle(
  request: ParsedToolRequest,
  options: ExecutorOptions,
  client: ToolRequestClient,
  index: number,
  after?: Promise<void>
): Promise<ToolExecutionResult> {
  const started = Date.now();
  let taskId: string | undefined;
  let queued = false;
  if (request.validation && !request.validation.isValid)
    return failure(
      request,
      "工具请求解析失败：" +
        (request.validation.errors?.join("; ") ||
          request.validation.reason ||
          "请求格式无效"),
      0
    );
  try {
    options.signal?.throwIfAborted();
    // VCP's command field selects the method; method parameters use their declared names.
    const { command: _command, ...args } = request.args ?? {};
    const command = {
      operationId: (request.operationId ??=
        "agent-tool:" + crypto.randomUUID()),
      toolId: request.toolId,
      method: request.methodName,
      args: request.nativeArgs ?? (args as ToolArguments),
    };
    if (options.caller !== "user" && !options.agent?.id)
      throw Object.assign(new Error("请选择已保存的智能体后调用工具"), {
        code: "AGENT_REQUIRED",
      });
    let waiting = !!after;
    after?.then(() => {
      waiting = false;
      if (queued && !options.signal?.aborted)
        options.onStatusChange?.(
          request.requestId,
          "executing",
          undefined,
          index,
          { startedAt: Date.now() }
        );
    });
    const receipt =
      options.caller === "user"
        ? await client.submitUser(command)
        : await client.submitAgent(
            {
              ...command,
              agent: { id: options.agent!.id },
            },
            after
          );
    taskId = receipt.id;
    const task = await client.waitForTask(receipt.id, {
      signal: options.signal,
      onProgress: (current) => {
        queued =
          waiting &&
          (current.status === "accepted" || current.status === "running");
        const data = current.progress?.data;
        const dispatch =
          current.toolId === "sub-agent" &&
          current.method === "ask" &&
          data &&
          typeof data === "object" &&
          !Array.isArray(data) &&
          typeof data.taskId === "string" &&
          typeof data.childSessionId === "string"
            ? { taskId: data.taskId, childSessionId: data.childSessionId }
            : undefined;
        if (
          !["completed", "failed", "cancelled", "interrupted"].includes(
            current.status
          )
        )
          options.onStatusChange?.(
            request.requestId,
            current.status === "waitingApproval"
              ? "awaiting_approval"
              : queued
                ? "pending"
                : "executing",
            dispatch,
            index,
            { startedAt: started }
          );
      },
      ...(options.onBeforeExecute
        ? {
            onApproval: async (
              current: ToolTaskSnapshot,
              signal: AbortSignal
            ) => {
              const approval = current.approval!;
              const details = approval.details;
              const projected =
                details.type === "canvasFileEdit"
                  ? {
                      ...request,
                      args: {
                        type: "canvasFileEdit",
                        candidateId: String(details.candidateId),
                        path: String(details.path),
                      },
                    }
                  : request;
              const result = await options.onBeforeExecute!(projected, {
                backendPolicyOwned: approval.policyOwner === "backend",
                backendAudit: approval.audit,
                forceApproval: approval.kind !== "tool",
                effectiveArgs: (approval.kind === "tool"
                  ? (details.args ?? details)
                  : details) as Record<string, unknown>,
                toolDescription:
                  typeof details.description === "string"
                    ? details.description
                    : approval.title,
                signal,
              });
              return result === true || result === "approved"
                ? ("approve" as const)
                : ("deny" as const);
            },
          }
        : {}),
    });
    const result = present(task, request, started, options);
    options.onStatusChange?.(
      request.requestId,
      result.status === "success" ? "completed" : "error",
      undefined,
      index,
      { durationMs: result.durationMs }
    );
    return result;
  } catch (error) {
    queued = false;
    const durationMs = Date.now() - started;
    options.onStatusChange?.(request.requestId, "error", undefined, index, {
      durationMs,
    });
    const result = failure(
      request,
      error instanceof Error ? error.message : String(error),
      durationMs,
      error && typeof error === "object" && "code" in error
        ? String(error.code)
        : undefined,
      taskId
    );
    if (options.captureResult) result.interrupted = true;
    return result;
  }
}
/** Shared submission, approval observation and result presentation for Bun-owned calls. */
export function createToolRequestExecutor(client: ToolRequestClient) {
  return async function executeToolRequests(
    requests: ParsedToolRequest[],
    options: ExecutorOptions
  ): Promise<ToolExecutionResult[]> {
    // Only the chat owner can queue an accepted request inside the backend.
    if (!client.queuesAfterApproval || options.caller === "user") {
      const results = [];
      for (const [index, request] of requests.entries())
        results.push(await executeSingle(request, options, client, index));
      return results;
    }
    // Submit together for review. A rejected or invalid middle request can finish
    // early, so each execution must still wait for all its predecessors.
    let after: Promise<void> | undefined;
    const results = requests.map((request, index) => {
      const task = executeSingle(request, options, client, index, after);
      after = Promise.allSettled([after, task]).then(() => {});
      return task;
    });
    return Promise.all(results);
  };
}
