// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { subAgentOutcome } from "./outcome";
import { clearSubAgentSummary } from "../../shared/runtime/sub-agents";
import type { SessionDatabase } from "../chat/database";
import type { SessionDocument } from "../../shared/runtime/sessions";
import type { ChatGenerationSnapshot } from "../../shared/runtime/chat-generation";
import { documentFromRow, fail, fingerprint, identity } from "../chat/document";
import { decodeStoredTaskSnapshot } from "./legacy";
import {
  subAgentTerminal,
  type SubAgentRecord,
  type SubAgentConversation,
} from "./journal";
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const integer = (value: unknown) =>
  Number.isSafeInteger(value) && Number(value) > 0;
const date = (value: unknown): value is string =>
  typeof value === "string" && Number.isFinite(Date.parse(value));
const invalid = (): never =>
  fail("INVALID_SESSION_ARCHIVE", "子任务备份数据无效，请检查备份");
const parse = (value: unknown): Record<string, unknown> => {
  try {
    const data: unknown = JSON.parse(String(value));
    if (object(data)) return data;
  } catch {
    /* Normalize parse failures to the archive boundary. */
  }
  return invalid();
};
function readTask(row: Record<string, unknown>, now: string): SubAgentRecord {
  const value = parse(row.body_json);
  const snapshot = decodeStoredTaskSnapshot(value.snapshot, now, false);
  if (
    !snapshot ||
    snapshot.taskId !== row.id ||
    value.operationId !== row.operation_id ||
    typeof value.operationId !== "string" ||
    !value.operationId ||
    value.operationId.length > 256 ||
    typeof value.requestHash !== "string" ||
    (snapshot.resultClearedAt !== undefined && value.delivery === "pending")
  )
    return invalid();
  if (value.epoch !== undefined) identity(value.epoch);
  if (value.source === "legacy") {
    if (
      value.delivery !== "none" ||
      value.generationId !== undefined ||
      !subAgentTerminal(snapshot.state)
    )
      return invalid();
    return {
      source: "legacy",
      operationId: value.operationId,
      requestHash: value.requestHash,
      snapshot,
      delivery: "none",
    };
  }
  if (
    (value.source !== undefined && value.source !== "runtime") ||
    !/^[a-f0-9]{64}$/.test(value.requestHash) ||
    !object(value.agent) ||
    !integer(value.agent.expectedRevision) ||
    !object(value.model) ||
    typeof value.model.profileId !== "string" ||
    !value.model.profileId ||
    typeof value.model.modelId !== "string" ||
    !value.model.modelId ||
    !integer(value.depth) ||
    Number(value.depth) > 3 ||
    !["foreground", "background"].includes(String(value.mode)) ||
    typeof value.message !== "string" ||
    !value.message.trim() ||
    value.message.length > 200000 ||
    !["pending", "delivered", "none", "unavailable"].includes(
      String(value.delivery)
    )
  )
    return invalid();
  identity(value.agent.id);
  identity(value.generationOperationId);
  if (value.dispatchNodeId !== undefined) identity(value.dispatchNodeId);
  if (value.generationId !== undefined) identity(value.generationId);
  if (
    object(value.snapshot) &&
    value.snapshot.generationId !== undefined &&
    value.snapshot.generationId !== value.generationId
  )
    return invalid();
  if (value.generationId) snapshot.generationId = String(value.generationId);
  return {
    operationId: value.operationId,
    requestHash: value.requestHash,
    snapshot,
    agent: {
      id: value.agent.id,
      expectedRevision: Number(value.agent.expectedRevision),
    },
    model: { profileId: value.model.profileId, modelId: value.model.modelId },
    depth: Number(value.depth),
    mode: value.mode as "foreground" | "background",
    message: value.message,
    generationOperationId: value.generationOperationId,
    ...(typeof value.dispatchNodeId === "string"
      ? { dispatchNodeId: value.dispatchNodeId }
      : {}),
    ...(value.generationId ? { generationId: String(value.generationId) } : {}),
    delivery: value.delivery as
      "pending" | "delivered" | "none" | "unavailable",
  };
}
function readConversation(row: Record<string, unknown>): SubAgentConversation {
  const value = parse(row.body_json);
  identity(value.conversationId);
  identity(value.agentId);
  identity(value.sessionId);
  if (value.parentSessionId != null) identity(value.parentSessionId);
  if (value.parentTaskId !== undefined) identity(value.parentTaskId);
  if (
    (value.title !== undefined && typeof value.title !== "string") ||
    (value.defaultName !== undefined &&
      typeof value.defaultName !== "string") ||
    value.conversationId !== row.id ||
    !date(value.createdAt) ||
    !date(value.lastUsedAt)
  )
    return invalid();
  return {
    conversationId: value.conversationId,
    agentId: value.agentId,
    sessionId: value.sessionId,
    createdAt: value.createdAt,
    lastUsedAt: value.lastUsedAt,
    ...(value.parentSessionId !== undefined
      ? { parentSessionId: value.parentSessionId }
      : {}),
    ...(value.parentTaskId !== undefined
      ? { parentTaskId: value.parentTaskId }
      : {}),
    ...(typeof value.title === "string" ? { title: value.title } : {}),
    ...(typeof value.defaultName === "string"
      ? { defaultName: value.defaultName }
      : {}),
  };
}
const acceptedIdentity = (record: SubAgentRecord) =>
  fingerprint([
    record.source === "legacy" ? "legacy" : "runtime",
    record.operationId,
    record.requestHash,
    record.snapshot.childSessionId,
    record.snapshot.conversationId,
    record.snapshot.createdAt,
    record.snapshot.targetAgent.actorId ?? null,
    record.snapshot.owner.kind,
    record.snapshot.owner.actorId ?? null,
    ...(record.source !== "legacy"
      ? [
          record.generationOperationId,
          record.agent,
          record.model,
          record.dispatchNodeId ?? null,
        ]
      : []),
  ]);
function interrupted(record: SubAgentRecord, now: string) {
  const snapshot = record.snapshot;
  snapshot.state = "interrupted";
  snapshot.phase = "interrupted";
  snapshot.lastOperationSummary = "会话数据已恢复，子任务已中断";
  snapshot.error = { message: snapshot.lastOperationSummary, failedAt: now };
  delete snapshot.result;
  snapshot.lastActivityAt = now;
  snapshot.recentActivity = [
    ...snapshot.recentActivity,
    {
      id: crypto.randomUUID(),
      taskId: snapshot.taskId,
      kind: "state_changed" as const,
      actor: { kind: "system" as const, channel: "system_event" as const },
      timestamp: now,
      summary: snapshot.lastOperationSummary,
    },
  ].slice(-8);
}
/** Runs inside the session restore transaction, after generation epochs have advanced. */
export function restoreSubAgentsNow(
  db: SessionDatabase,
  imported: Map<string, { sourceRevision: number; revision: number }>,
  replaceAll: boolean
) {
  const now = new Date().toISOString();
  const tables = new Set(
    db
      .prepare(
        "SELECT name FROM restored.sqlite_master WHERE type='table' AND name IN ('sub_agent_tasks','sub_agent_conversations')"
      )
      .all()
      .map((row) => row.name)
  );
  if (tables.size === 1) invalid();
  const tasks = tables.size
    ? db
        .prepare(
          "SELECT id,operation_id,body_json FROM restored.sub_agent_tasks"
        )
        .all()
        .map((row) => readTask(row, now))
    : [];
  const conversations = new Map<string, SubAgentConversation>(
    (tables.size
      ? db
          .prepare("SELECT id,body_json FROM restored.sub_agent_conversations")
          .all()
          .map(readConversation)
      : []
    ).map((value) => [value.conversationId, value])
  );
  const local = new Map(
    db
      .prepare("SELECT id,body_json FROM sub_agent_tasks")
      .all()
      .map((row) => [
        String(row.id),
        JSON.parse(String(row.body_json)) as SubAgentRecord,
      ])
  );
  const session = (id: string): SessionDocument | undefined => {
    const row = db
      .prepare(
        "SELECT s.document_json,COALESCE(h.index_json,s.index_json) AS index_json FROM sessions s LEFT JOIN session_headers h ON h.id=s.id WHERE s.id=?"
      )
      .get(id);
    return row?.document_json ? documentFromRow(row) : undefined;
  };
  const write = (record: SubAgentRecord) => {
    db.prepare(
      "INSERT INTO sub_agent_tasks(id,operation_id,body_json) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET body_json=excluded.body_json"
    ).run(record.snapshot.taskId, record.operationId, JSON.stringify(record));
  };
  // Preserve identities/receipts for local-only work, but invalidate all pre-restore async callbacks.
  for (const original of local.values()) {
    const record = structuredClone(original);
    if (!replaceAll && !imported.has(record.snapshot.childSessionId)) continue;
    record.epoch = crypto.randomUUID();
    if (!subAgentTerminal(record.snapshot.state)) interrupted(record, now);
    delete record.snapshot.currentOperation;
    delete record.snapshot.attention;
    if (record.source !== "legacy" && record.delivery === "pending")
      record.delivery = "unavailable";
    record.snapshot.seq++;
    record.snapshot.updatedAt = now;
    write(record);
  }
  const localConversations = new Map(
    db
      .prepare("SELECT id,body_json FROM sub_agent_conversations")
      .all()
      .map((row) => [
        String(row.id),
        JSON.parse(String(row.body_json)) as SubAgentConversation,
      ])
  );
  if (replaceAll) db.exec("DELETE FROM sub_agent_conversations");
  for (const record of tasks) {
    const snapshot = record.snapshot;
    if (!imported.has(snapshot.childSessionId)) continue;
    const previous = local.get(snapshot.taskId);
    if (previous && acceptedIdentity(previous) !== acceptedIdentity(record))
      fail("INVALID_SESSION_ARCHIVE", "子任务记录标识冲突，请检查备份");
    const duplicate = db
      .prepare("SELECT id FROM sub_agent_tasks WHERE operation_id=?")
      .get(record.operationId);
    if (duplicate && duplicate.id !== snapshot.taskId)
      fail("INVALID_SESSION_ARCHIVE", "子任务操作标识冲突，请检查备份");
    record.epoch = crypto.randomUUID();
    snapshot.seq = Math.max(snapshot.seq, previous?.snapshot.seq ?? 0) + 1;
    snapshot.updatedAt = now;
    delete snapshot.currentOperation;
    delete snapshot.attention;
    snapshot.stale = false;
    delete snapshot.staleReason;
    if (record.source !== "legacy") {
      const row = record.generationId
        ? db
            .prepare("SELECT body_json FROM chat_generations WHERE id=?")
            .get(record.generationId)
        : db
            .prepare(
              "SELECT body_json FROM chat_generations WHERE json_extract(body_json,'$.operationId')=?"
            )
            .get(record.generationOperationId);
      const generation = row
        ? (JSON.parse(String(row.body_json)) as ChatGenerationSnapshot)
        : undefined;
      if (
        generation &&
        (generation.operationId !== record.generationOperationId ||
          generation.sessionId !== snapshot.childSessionId)
      )
        invalid();
      if (generation) {
        record.generationId = snapshot.generationId = generation.id;
      }
      if (!subAgentTerminal(snapshot.state)) {
        const outcome =
          generation?.status === "completed"
            ? subAgentOutcome(
                generation.nodeIds,
                session(snapshot.childSessionId)?.nodes
              )
            : undefined;
        if (generation && outcome?.summary) {
          snapshot.state = snapshot.phase = "completed";
          snapshot.lastOperationSummary = outcome.summary;
          snapshot.result = {
            summary: snapshot.lastOperationSummary,
            completedAt: new Date(generation.updatedAt).toISOString(),
          };
          delete snapshot.error;
        } else if (
          generation?.status === "cancelled" ||
          generation?.status === "error" ||
          (generation && outcome?.error)
        ) {
          snapshot.state = snapshot.phase =
            generation.status === "cancelled" ? "cancelled" : "failed";
          snapshot.lastOperationSummary =
            outcome?.error ||
            generation.error ||
            (generation.status === "cancelled"
              ? "子任务已取消"
              : "子任务执行失败");
          snapshot.error = {
            message: snapshot.lastOperationSummary,
            failedAt: new Date(generation.updatedAt).toISOString(),
          };
          delete snapshot.result;
        } else interrupted(record, now);
      }
      if (
        record.delivery === "pending" &&
        (!snapshot.parentSessionId ||
          !imported.has(snapshot.parentSessionId) ||
          !session(snapshot.parentSessionId))
      )
        record.delivery = "unavailable";
    }
    const clearedAt =
      previous?.snapshot.resultClearedAt ?? snapshot.resultClearedAt;
    if (clearedAt) {
      clearSubAgentSummary(snapshot, clearedAt);
      if (record.source !== "legacy" && previous?.snapshot.resultClearedAt)
        record.delivery =
          previous.delivery === "pending" ? "unavailable" : previous.delivery;
    }
    const conversation = conversations.get(snapshot.conversationId);
    if (
      conversation &&
      (conversation.sessionId !== snapshot.childSessionId ||
        conversation.agentId !== snapshot.targetAgent.actorId)
    )
      invalid();
    if (!conversation && snapshot.targetAgent.actorId)
      conversations.set(snapshot.conversationId, {
        conversationId: snapshot.conversationId,
        agentId: snapshot.targetAgent.actorId,
        sessionId: snapshot.childSessionId,
        createdAt: snapshot.createdAt,
        lastUsedAt: snapshot.updatedAt,
      });
    write(record);
  }
  for (const value of conversations.values()) {
    if (!imported.has(value.sessionId)) continue;
    const previous = localConversations.get(value.conversationId);
    if (previous) {
      if (
        previous.sessionId !== value.sessionId ||
        previous.agentId !== value.agentId
      )
        fail("INVALID_SESSION_ARCHIVE", "子对话句柄已用于其他会话，请检查备份");
    }
    db.prepare(
      "INSERT INTO sub_agent_conversations(id,body_json) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET body_json=excluded.body_json"
    ).run(value.conversationId, JSON.stringify(value));
  }
}
