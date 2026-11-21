// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import type { createBackendToolsClient } from "../../shared/runtime/tool-client";
export type ToolRequestClient = Pick<
  ReturnType<typeof createBackendToolsClient>,
  "submitAgent" | "submitUser" | "waitForTask"
>;
import type { ToolArguments, ToolTaskSnapshot } from "@/shared/runtime/tools";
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
function present(
  task: ToolTaskSnapshot,
  request: ParsedToolRequest,
  started: number
): ToolExecutionResult {
  if (task.status !== "completed") {
    const result = failure(
      request,
      task.error?.message ?? "工具任务已结束",
      Date.now() - started,
      task.error?.code ?? task.status,
      task.id
    );
    result.metadata = {
      ...result.metadata,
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
    result: stringifyToolResult(value),
    durationMs: Date.now() - started,
    ...(localMedia?.length ? { localMedia } : {}),
    metadata: {
      ...structured?.executionMetadata,
      taskId: task.id,
      ...(task.approvalOrigin ? { approvalOrigin: task.approvalOrigin } : {}),
      ...(task.approval?.audit ? { approvalAudit: task.approval.audit } : {}),
    },
  };
}
async function executeSingle(
  request: ParsedToolRequest,
  options: ExecutorOptions,
  client: ToolRequestClient
): Promise<ToolExecutionResult> {
  const started = Date.now();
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
      args: args as ToolArguments,
    };
    if (options.caller !== "user" && !options.agent?.id)
      throw Object.assign(new Error("请选择已保存的智能体后调用工具"), {
        code: "AGENT_REQUIRED",
      });
    const receipt =
      options.caller === "user"
        ? await client.submitUser(command)
        : await client.submitAgent({
            ...command,
            agent: {
              id: options.agent!.id,
              ...(options.agent!.repositoryRevision === undefined
                ? {}
                : {
                    expectedRevision: options.agent!.repositoryRevision,
                  }),
            },
          });
    const task = await client.waitForTask(receipt.id, {
      signal: options.signal,
      onProgress: (current) => {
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
              : "executing",
            dispatch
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
    const result = present(task, request, started);
    options.onStatusChange?.(
      request.requestId,
      result.status === "success" ? "completed" : "error"
    );
    return result;
  } catch (error) {
    options.onStatusChange?.(request.requestId, "error");
    return failure(
      request,
      error instanceof Error ? error.message : String(error),
      Date.now() - started,
      error && typeof error === "object" && "code" in error
        ? String(error.code)
        : undefined
    );
  }
}
/** Shared submission, approval observation and result presentation for Bun-owned calls. */
export function createToolRequestExecutor(client: ToolRequestClient) {
  return async function executeToolRequests(
    requests: ParsedToolRequest[],
    options: ExecutorOptions
  ): Promise<ToolExecutionResult[]> {
    // An explicit protocol request ID may be reused in the same message.
    const execute = (request: ParsedToolRequest, index: number) =>
      executeSingle(
        request,
        {
          ...options,
          onStatusChange: (id, status, dispatch) =>
            options.onStatusChange?.(id, status, dispatch, index),
        },
        client
      );
    if (options.config.parallelExecution)
      return Promise.all(requests.map(execute));
    const results: ToolExecutionResult[] = [];
    for (const [index, request] of requests.entries())
      results.push(await execute(request, index));
    return results;
  };
}
