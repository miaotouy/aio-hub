// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  MEDIA_GENERATION_METHODS,
  mediaTaskKind,
  MEDIA_AGENT_TOOL_ID,
  MEDIA_AGENT_IMAGE_RETURN_SETTING,
  MEDIA_GENERATE,
  isMediaGeneration,
} from "../../shared/runtime/media-generation";
import type { JsonValue, ToolTaskSnapshot } from "../../shared/runtime/tools";
import type { BackendToolRuntime } from "../tools/runtime";
import { ToolRuntimeError, type ToolCallContext } from "../tools/types";

type MediaTaskAccess = Pick<
  ToolCallContext,
  "chatSessionId" | "allowAsyncMedia" | "asyncMediaServer"
> & {
  agent?: { id: string };
  settings?: ToolCallContext["settings"];
};

function isAsyncMediaTask(task: ToolTaskSnapshot) {
  return (
    task.toolId === MEDIA_AGENT_TOOL_ID &&
    task.method === MEDIA_GENERATE &&
    (task.caller === "agent" || task.caller === "vcp") &&
    !!task.owner &&
    task.requestSummary?.异步 === true
  );
}

function mayInspect(task: ToolTaskSnapshot, context: MediaTaskAccess) {
  if (!isAsyncMediaTask(task)) return true;
  return (
    !!context.allowAsyncMedia &&
    (task.caller === "vcp"
      ? !!context.asyncMediaServer &&
        task.source?.server === context.asyncMediaServer
      : !context.asyncMediaServer)
  );
}

export function hasMediaReceipt(task: ToolTaskSnapshot) {
  const data = task.progress?.data;
  return (
    isAsyncMediaTask(task) &&
    !!data &&
    typeof data === "object" &&
    !Array.isArray(data) &&
    data.mediaAccepted === true
  );
}

/** Project only the chat waiter's response. The stored task keeps running. */
export function chatMediaReceipt(task: ToolTaskSnapshot): ToolTaskSnapshot {
  if (
    !hasMediaReceipt(task) ||
    (task.status !== "running" && task.status !== "completed")
  )
    return task;
  return {
    ...task,
    status: "completed",
    result: {
      accepted: true,
      task_id: task.id,
      kind: mediaTaskKind(task.method, task.requestSummary) ?? null,
      status: task.status,
      next: "稍后在原会话用 get_task_status 并指定 task_id 取回成品",
    },
  };
}

function requireOwner(context: MediaTaskAccess) {
  const sessionId = context.chatSessionId;
  const agentId = context.agent?.id;
  if (!sessionId || !agentId)
    throw new ToolRuntimeError("CHAT_REQUIRED", "请在角色聊天中管理生成任务");
  return { sessionId, agentId };
}

async function ownedMediaTask(
  tools: Pick<BackendToolRuntime, "read">,
  id: string,
  context: MediaTaskAccess
) {
  const { sessionId, agentId } = requireOwner(context);
  const { snapshot } = await tools.read(id);
  if (
    !isMediaGeneration(snapshot.toolId, snapshot.method) ||
    snapshot.owner?.sessionId !== sessionId ||
    snapshot.agent?.id !== agentId ||
    !mayInspect(snapshot, context)
  )
    throw new ToolRuntimeError("TASK_NOT_FOUND", "工具任务不存在");
  return snapshot;
}

function summary(task: ToolTaskSnapshot, includeFiles = false) {
  const result =
    isAsyncMediaTask(task) && task.status !== "completed"
      ? undefined
      : task.result;
  return {
    task_id: task.id,
    method: task.method,
    ...(isAsyncMediaTask(task) && { async: true }),
    kind: mediaTaskKind(task.method, task.requestSummary) ?? null,
    status: task.status,
    ...(task.progress && {
      progress: {
        message: task.progress.message,
        ...(task.progress.value !== undefined && {
          value: task.progress.value,
        }),
      },
    }),
    ...(task.error && { error: task.error }),
    ...(result &&
      typeof result === "object" &&
      !Array.isArray(result) &&
      Array.isArray(result.assetIds) && {
        assetIds: result.assetIds,
        ...(typeof result.queue_ms === "number" &&
        typeof result.execution_ms === "number"
          ? { queue_ms: result.queue_ms, execution_ms: result.execution_ms }
          : {}),
        ...(typeof result.requested_size === "string"
          ? { requested_size: result.requested_size }
          : {}),
        ...(includeFiles && Array.isArray(result.assets)
          ? { assets: result.assets }
          : {}),
        ...(includeFiles && result.export ? { export: result.export } : {}),
      }),
    ...(task.resultClearedAt && { resultCleared: true }),
  };
}

export async function queryMediaTask(
  tools: Pick<BackendToolRuntime, "read" | "history">,
  id: string | undefined,
  context: MediaTaskAccess
): Promise<JsonValue> {
  if (!id) {
    const { tasks } = await tools.history(
      { toolId: MEDIA_AGENT_TOOL_ID, limit: 20 },
      {
        ...requireOwner(context),
        methods: MEDIA_GENERATION_METHODS,
      }
    );
    return {
      tasks: tasks
        .filter((task) => mayInspect(task, context))
        .map((task) => summary(task)),
    };
  }
  const snapshot = await ownedMediaTask(tools, id, context);
  const details = summary(snapshot, true);
  const result = snapshot.result;
  // Only explicitly deferred, successful calls can deliver new attachments.
  // Historical and synchronous status reads retain their metadata-only contract.
  if (
    !hasMediaReceipt(snapshot) ||
    snapshot.status !== "completed" ||
    !result ||
    typeof result !== "object" ||
    Array.isArray(result) ||
    result.success !== true ||
    !Array.isArray(result.localMedia)
  )
    return details;
  const allowImages =
    context.settings?.[MEDIA_AGENT_IMAGE_RETURN_SETTING] !== false;
  return {
    ...details,
    success: true,
    type: result.type,
    localMedia: result.localMedia.map((item) =>
      !allowImages &&
      item &&
      typeof item === "object" &&
      !Array.isArray(item) &&
      item.agentImageResult === "auto"
        ? { ...item, agentImageResult: "receipt" }
        : item
    ),
  };
}

export async function cancelMediaTask(
  tools: Pick<BackendToolRuntime, "read" | "cancel">,
  id: string,
  context: ToolCallContext
): Promise<JsonValue> {
  const task = await ownedMediaTask(tools, id, context);
  if (!hasMediaReceipt(task))
    throw new ToolRuntimeError("TASK_NOT_FOUND", "工具任务不存在");
  context.signal.throwIfAborted();
  const { status } = await tools.cancel(task.id);
  return { task_id: task.id, status };
}
