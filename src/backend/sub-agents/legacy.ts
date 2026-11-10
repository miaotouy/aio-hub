// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { isEntityId } from "../../shared/runtime/entity-id";
import type { SessionRepositoryIssue } from "../../shared/runtime/sessions";
import {
  clearSubAgentSummary,
  type SubAgentTaskSnapshot,
} from "../../shared/runtime/sub-agents";
import type {
  MessageOrigin,
  BackgroundTaskActivity,
  BackgroundTaskOperation,
  BackgroundTaskApprovalRecord,
} from "../../services/background-tasks/types";
import type { SubAgentConversation } from "./journal";
import { subAgentTerminal } from "./journal";

export const LEGACY_SUB_AGENT_FILES = [
  "sub-agent/conversations.json",
  "background-tasks/tasks.json",
] as const;
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const date = (value: unknown): value is string =>
  typeof value === "string" && Number.isFinite(Date.parse(value));
function origin(value: unknown): value is MessageOrigin {
  return (
    object(value) &&
    ["user", "agent", "tool", "system"].includes(String(value.kind)) &&
    [
      "main_chat",
      "sub_agent",
      "background_task",
      "user_intervention",
      "system_event",
    ].includes(String(value.channel)) &&
    [
      "actorId",
      "actorName",
      "actorDisplayName",
      "taskId",
      "parentTaskId",
      "sourceMessageId",
    ].every((key) => value[key] === undefined || typeof value[key] === "string")
  );
}
function conversation(value: unknown): SubAgentConversation | undefined {
  if (
    !object(value) ||
    !isEntityId(value.conversationId) ||
    !isEntityId(value.agentId) ||
    !isEntityId(value.sessionId) ||
    !date(value.createdAt)
  )
    return;
  return {
    conversationId: value.conversationId,
    agentId: value.agentId,
    sessionId: value.sessionId,
    createdAt: value.createdAt,
    lastUsedAt: date(value.lastUsedAt) ? value.lastUsedAt : value.createdAt,
  };
}
function operation(value: unknown): BackgroundTaskOperation | undefined {
  if (
    !object(value) ||
    !["llm_generation", "tool_call", "approval", "waiting"].includes(
      String(value.kind)
    ) ||
    !date(value.startedAt) ||
    typeof value.summary !== "string"
  )
    return;
  return {
    kind: value.kind as BackgroundTaskOperation["kind"],
    startedAt: value.startedAt,
    summary: value.summary,
    ...(typeof value.name === "string" ? { name: value.name } : {}),
    ...(typeof value.requestId === "string"
      ? { requestId: value.requestId }
      : {}),
  };
}
function activity(value: unknown): value is BackgroundTaskActivity {
  return (
    object(value) &&
    typeof value.id === "string" &&
    typeof value.taskId === "string" &&
    typeof value.kind === "string" &&
    origin(value.actor) &&
    date(value.timestamp) &&
    typeof value.summary === "string"
  );
}
function approval(value: unknown): value is BackgroundTaskApprovalRecord {
  return (
    object(value) &&
    ["requestId", "toolId", "methodName", "toolName"].every(
      (key) => typeof value[key] === "string"
    ) &&
    ["approved", "rejected"].includes(String(value.decision)) &&
    ["rule", "jev", "llm", "manual", "timeout", "cancelled"].includes(
      String(value.origin)
    ) &&
    date(value.at)
  );
}
export function decodeStoredTaskSnapshot(
  raw: unknown,
  now: string,
  interrupt = true
): SubAgentTaskSnapshot | undefined {
  if (
    !object(raw) ||
    !isEntityId(raw.taskId) ||
    !isEntityId(raw.childSessionId) ||
    !isEntityId(raw.conversationId) ||
    !date(raw.createdAt) ||
    !Number.isSafeInteger(raw.seq) ||
    Number(raw.seq) < 0 ||
    !origin(raw.targetAgent) ||
    ![
      "created",
      "queued",
      "running",
      "waiting_input",
      "awaiting_approval",
      "paused",
      "completed",
      "failed",
      "cancelled",
      "interrupted",
    ].includes(String(raw.state))
  )
    return;
  const callerAgent: MessageOrigin = origin(raw.callerAgent)
    ? raw.callerAgent
    : { kind: "system", channel: "system_event" };
  const snapshot: SubAgentTaskSnapshot = {
    taskId: raw.taskId,
    seq: Number(raw.seq),
    owner: origin(raw.owner) ? raw.owner : callerAgent,
    callerAgent,
    targetAgent: raw.targetAgent,
    parentSessionId: isEntityId(raw.parentSessionId)
      ? raw.parentSessionId
      : null,
    childSessionId: raw.childSessionId,
    conversationId: raw.conversationId,
    executionLaneKey: `sub-agent:${raw.childSessionId}`,
    state: raw.state as SubAgentTaskSnapshot["state"],
    phase: typeof raw.phase === "string" ? raw.phase : String(raw.state),
    createdAt: raw.createdAt,
    updatedAt: date(raw.updatedAt) ? raw.updatedAt : raw.createdAt,
    lastOperationSummary:
      typeof raw.lastOperationSummary === "string"
        ? raw.lastOperationSummary
        : "",
    stale: raw.stale === true,
    recentActivity: Array.isArray(raw.recentActivity)
      ? raw.recentActivity
          .filter(activity)
          .map((item) => ({ ...item, operation: operation(item.operation) }))
          .slice(-8)
      : [],
    runtimeGeneration: Number.isSafeInteger(raw.runtimeGeneration)
      ? Number(raw.runtimeGeneration)
      : 1,
  };
  if (isEntityId(raw.parentTaskId)) snapshot.parentTaskId = raw.parentTaskId;
  if (date(raw.startedAt)) snapshot.startedAt = raw.startedAt;
  if (date(raw.lastActivityAt)) snapshot.lastActivityAt = raw.lastActivityAt;
  if (date(raw.lastProgressAt)) snapshot.lastProgressAt = raw.lastProgressAt;
  if (
    raw.staleReason === "no_progress" ||
    raw.staleReason === "runtime_heartbeat_lost"
  )
    snapshot.staleReason = raw.staleReason;
  if (
    object(raw.result) &&
    typeof raw.result.summary === "string" &&
    date(raw.result.completedAt)
  )
    snapshot.result = {
      summary: raw.result.summary,
      completedAt: raw.result.completedAt,
    };
  if (raw.resultClearedAt !== undefined) {
    if (
      !date(raw.resultClearedAt) ||
      !subAgentTerminal(snapshot.state) ||
      raw.result !== undefined
    )
      return;
    clearSubAgentSummary(snapshot, raw.resultClearedAt);
  }
  if (
    object(raw.error) &&
    typeof raw.error.message === "string" &&
    date(raw.error.failedAt)
  )
    snapshot.error = {
      message: raw.error.message,
      failedAt: raw.error.failedAt,
      ...(typeof raw.error.code === "string" ? { code: raw.error.code } : {}),
    };
  if (Array.isArray(raw.approvals))
    snapshot.approvals = raw.approvals.filter(approval).slice(-10);
  if (interrupt && !subAgentTerminal(snapshot.state)) {
    snapshot.state = "interrupted";
    snapshot.phase = "interrupted";
    snapshot.seq++;
    snapshot.updatedAt = snapshot.lastActivityAt = now;
    snapshot.stale = true;
    snapshot.staleReason = "runtime_heartbeat_lost";
    snapshot.error = {
      message: "任务执行窗口已结束，历史子任务已中断，可在子会话中继续处理",
      failedAt: now,
    };
    snapshot.recentActivity = [
      ...snapshot.recentActivity,
      {
        id: `legacy-interrupted-${snapshot.taskId}`,
        taskId: snapshot.taskId,
        kind: "state_changed" as const,
        actor: { kind: "system" as const, channel: "system_event" as const },
        timestamp: now,
        summary: snapshot.error.message,
      },
    ].slice(-8);
  }
  return snapshot;
}
/** Decode old window-owned files without loading any frontend owner or executing work. */
export function decodeLegacySubAgents(
  files: ReadonlyMap<string, string>,
  now = new Date().toISOString()
) {
  const conversations = new Map<string, SubAgentConversation>();
  const tasks = new Map<string, SubAgentTaskSnapshot>();
  const issues: SessionRepositoryIssue[] = [];
  const issue = (source: string, id: string, message: string) =>
    issues.push({ source, id, message });
  for (const source of LEGACY_SUB_AGENT_FILES) {
    const raw = files.get(source);
    if (raw === undefined) continue;
    const key =
      source === LEGACY_SUB_AGENT_FILES[0] ? "conversations" : "tasks";
    let entries: unknown[];
    try {
      const value: unknown = JSON.parse(raw);
      if (!object(value) || !Array.isArray(value[key]))
        throw new Error("invalid legacy file");
      entries = value[key];
    } catch {
      issue(
        source,
        "sub-agent-legacy",
        "历史子任务文件无法读取，原文已备份，请检查备份后恢复数据"
      );
      continue;
    }
    entries.forEach((entry, index) => {
      const location = `${source}#${key}[${index}]`;
      if (key === "conversations") {
        const value = conversation(entry);
        if (!value)
          issue(
            location,
            "sub-agent-legacy",
            "历史子对话索引项无效，原文已备份"
          );
        else if (conversations.has(value.conversationId))
          issue(
            location,
            value.conversationId,
            "历史子对话标识重复，已保留首条记录，请检查备份"
          );
        else conversations.set(value.conversationId, value);
      } else {
        const value = decodeStoredTaskSnapshot(entry, now);
        if (!value)
          issue(location, "sub-agent-legacy", "历史任务快照无效，原文已备份");
        else if (tasks.has(value.taskId))
          issue(
            location,
            value.taskId,
            "历史任务标识重复，已保留首条记录，请检查备份"
          );
        else tasks.set(value.taskId, value);
      }
    });
  }
  // Task snapshots can retain handles already pruned from the old conversation index.
  for (const value of tasks.values()) {
    if (
      !conversations.has(value.conversationId) &&
      isEntityId(value.targetAgent.actorId)
    )
      conversations.set(value.conversationId, {
        conversationId: value.conversationId,
        agentId: value.targetAgent.actorId,
        sessionId: value.childSessionId,
        createdAt: value.createdAt,
        lastUsedAt: value.updatedAt,
      });
  }
  return {
    conversations: [...conversations.values()],
    tasks: [...tasks.values()],
    issues,
  };
}
