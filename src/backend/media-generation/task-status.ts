// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  MEDIA_GENERATION_METHODS,
  mediaTaskKind,
  MEDIA_AGENT_TOOL_ID,
  isMediaGeneration,
} from "../../shared/runtime/media-generation";
import type { JsonValue, ToolTaskSnapshot } from "../../shared/runtime/tools";
import type { BackendToolRuntime } from "../tools/runtime";
import { ToolRuntimeError } from "../tools/types";

function summary(task: ToolTaskSnapshot, includeFiles = false) {
  const result = task.result;
  return {
    task_id: task.id,
    method: task.method,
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
  context: { chatSessionId?: string; agent?: { id: string } }
): Promise<JsonValue> {
  const session = context.chatSessionId;
  const agent = context.agent?.id;
  if (!session || !agent)
    throw new ToolRuntimeError("CHAT_REQUIRED", "请在角色聊天中查询生成任务");
  if (!id) {
    const { tasks } = await tools.history(
      { toolId: MEDIA_AGENT_TOOL_ID, limit: 20 },
      {
        sessionId: session,
        agentId: agent,
        methods: MEDIA_GENERATION_METHODS,
      }
    );
    return { tasks: tasks.map((task) => summary(task)) };
  }
  const { snapshot } = await tools.read(id);
  if (
    !isMediaGeneration(snapshot.toolId, snapshot.method) ||
    snapshot.owner?.sessionId !== session ||
    snapshot.agent?.id !== agent
  )
    throw new ToolRuntimeError("TASK_NOT_FOUND", "工具任务不存在");
  return summary(snapshot, true);
}
