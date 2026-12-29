// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { textMessageParts } from "../../shared/chat/content";
import { clearSubAgentSummary } from "../../shared/runtime/sub-agents";
import type { GenerationJournalPorts } from "../chat/generation-journal";
import type { ChatMessageNode } from "../../shared/chat/types/message";
import type { SessionWriteReceipt } from "../../shared/runtime/sessions";
import type { SessionDocument } from "../../shared/runtime/sessions";
import type { ExternalAgentTerminalStatus } from "../../shared/runtime/external-agents";
import type { ChatGenerationSnapshot } from "../../shared/runtime/chat-generation";
import type {
  SubAgentHistoryQuery,
  SubAgentHistoryPage,
  SubAgentTaskSnapshot,
} from "../../shared/runtime/sub-agents";
import {
  identity,
  fail,
  fingerprint,
  normalizeDocument,
} from "../chat/document";
import type { SubAgentSessionNavigation } from "../../shared/chat/session";

export function subAgentSessionTitle(message: string, fallback: string) {
  const firstLine = message.trim().split(/\r?\n/, 1)[0].trim();
  const characters = Array.from(firstLine);
  return characters.length > 40
    ? `${characters.slice(0, 40).join("")}…`
    : firstLine || fallback;
}

export interface SubAgentConversation {
  conversationId: string;
  agentId: string;
  sessionId: string;
  createdAt: string;
  lastUsedAt: string;
  parentSessionId?: string | null;
  parentTaskId?: string;
  title?: string;
  defaultName?: string;
}
export interface SubAgentExecutionRecord {
  epoch?: string;
  source?: "runtime";
  operationId: string;
  requestHash: string;
  snapshot: SubAgentTaskSnapshot;
  agent: { id: string; expectedRevision: number };
  model: { profileId: string; modelId: string };
  depth: number;
  mode: "foreground" | "background";
  message: string;
  /** Parent generation checkpoint that issued this background dispatch. */
  dispatchNodeId?: string;
  generationOperationId: string;
  generationId?: string;
  delivery: "pending" | "delivered" | "none" | "unavailable";
}
/** Imported snapshots have no executable binding or pending delivery. */
export interface LegacySubAgentRecord {
  epoch?: string;
  source: "legacy";
  operationId: string;
  requestHash: string;
  snapshot: SubAgentTaskSnapshot;
  delivery: "none";
  generationId?: never;
}
export type SubAgentRecord = SubAgentExecutionRecord | LegacySubAgentRecord;
export const SUB_AGENT_HOT_LIMIT = 1000;
export const SUB_AGENT_HOT_BYTES = 64 * 1024 * 1024;
export const SUB_AGENT_HOT_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const terminalSql =
  "json_extract(body_json,'$.snapshot.state') IN ('completed','failed','cancelled','interrupted')";
export const SUB_AGENT_SCHEMA = `CREATE TABLE IF NOT EXISTS sub_agent_tasks(id TEXT PRIMARY KEY,operation_id TEXT UNIQUE NOT NULL,body_json TEXT NOT NULL);CREATE TABLE IF NOT EXISTS sub_agent_conversations(id TEXT PRIMARY KEY,body_json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sub_agent_archives(task_id TEXT PRIMARY KEY,archived_at INTEGER NOT NULL);
CREATE TRIGGER IF NOT EXISTS sub_agent_reheat AFTER UPDATE OF body_json ON sub_agent_tasks BEGIN DELETE FROM sub_agent_archives WHERE task_id=NEW.id; END;
CREATE INDEX IF NOT EXISTS sub_agent_history ON sub_agent_tasks(json_extract(body_json,'$.snapshot.createdAt') DESC,id DESC) WHERE json_valid(body_json);
CREATE INDEX IF NOT EXISTS sub_agent_conversation ON sub_agent_tasks(json_extract(body_json,'$.snapshot.conversationId')) WHERE json_valid(body_json);
CREATE INDEX IF NOT EXISTS sub_agent_session ON sub_agent_conversations(json_extract(body_json,'$.sessionId'));
CREATE INDEX IF NOT EXISTS sub_agent_generation ON sub_agent_tasks(json_extract(body_json,'$.generationId')) WHERE json_valid(body_json);
CREATE INDEX IF NOT EXISTS sub_agent_generation_operation ON sub_agent_tasks(json_extract(body_json,'$.generationOperationId')) WHERE json_valid(body_json);`;
export const subAgentTerminal = (state: string) =>
  ["completed", "failed", "cancelled", "interrupted"].includes(state);
export interface SubAgentAppendCommand {
  operationId: string;
  sessionId: string;
  node: ChatMessageNode;
}
export interface SubAgentJournalPorts extends GenerationJournalPorts {
  /** Called only inside the journal's existing transaction. */
  appendMessageNow(command: SubAgentAppendCommand): SessionWriteReceipt;
}
/** Follow the continuation of this dispatch, stopping where the user forked again. */
function receiptParent(session: SessionDocument, dispatchNodeId?: string) {
  let node = session.nodes[dispatchNodeId ?? session.rootNodeId];
  while (node?.childrenIds.length === 1)
    node = session.nodes[node.childrenIds[0]];
  // Older pending jobs have no dispatch anchor. Only a linear session is unambiguous.
  return !dispatchNodeId && node?.childrenIds.length ? undefined : node;
}
/** Subtask admission and its new child session share the session transaction. */
export class SubAgentJournal {
  constructor(private ports: SubAgentJournalPorts) {}
  private navigationChanged?: () => void;
  onNavigationChanged(listener: () => void) {
    this.navigationChanged = listener;
  }
  private get db() {
    return this.ports.database();
  }
  private stored(id: string): SubAgentRecord {
    identity(id);
    const row = this.db
      .prepare("SELECT body_json FROM sub_agent_tasks WHERE id=?")
      .get(id);
    if (!row) fail("SUB_AGENT_TASK_NOT_FOUND", "子任务不存在，请刷新任务列表");
    return JSON.parse(String(row.body_json));
  }
  private write(record: SubAgentRecord) {
    this.db
      .prepare(
        "INSERT INTO sub_agent_tasks(id,operation_id,body_json) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET body_json=excluded.body_json"
      )
      .run(record.snapshot.taskId, record.operationId, JSON.stringify(record));
  }
  async find(operationId: string) {
    await this.ports.ready();
    const row = this.db
      .prepare("SELECT body_json FROM sub_agent_tasks WHERE operation_id=?")
      .get(operationId);
    return row
      ? (JSON.parse(String(row.body_json)) as SubAgentRecord)
      : undefined;
  }
  async get(id: string) {
    await this.ports.ready();
    return this.stored(id);
  }
  async list() {
    await this.ports.ready();
    return this.db
      .prepare("SELECT body_json FROM sub_agent_tasks ORDER BY rowid")
      .all()
      .map((row) => JSON.parse(String(row.body_json)) as SubAgentRecord);
  }
  /** Only unfinished execution and undelivered outcomes participate in scheduling. */
  async working(conversationId?: string) {
    await this.ports.ready();
    return this.db
      .prepare(
        "SELECT body_json FROM sub_agent_tasks WHERE id NOT IN (SELECT task_id FROM sub_agent_archives) AND (NOT (" +
          terminalSql +
          ") OR json_extract(body_json,'$.delivery')='pending')" +
          (conversationId
            ? " AND json_extract(body_json,'$.snapshot.conversationId')=?"
            : "") +
          " ORDER BY rowid"
      )
      .all(...(conversationId ? [conversationId] : []))
      .map((row) => JSON.parse(String(row.body_json)) as SubAgentRecord);
  }
  async ownerOfConversation(id: string) {
    await this.ports.ready();
    const row = this.db
      .prepare(
        "SELECT body_json FROM sub_agent_tasks WHERE json_valid(body_json) AND json_extract(body_json,'$.snapshot.conversationId')=? ORDER BY rowid LIMIT 1"
      )
      .get(id);
    return row
      ? (JSON.parse(String(row.body_json)) as SubAgentRecord)
      : undefined;
  }
  async ownerOfGeneration(id: string, operationId: string) {
    await this.ports.ready();
    const row = this.db
      .prepare(
        "SELECT body_json FROM sub_agent_tasks WHERE json_valid(body_json) AND (json_extract(body_json,'$.generationId')=? OR json_extract(body_json,'$.generationOperationId')=?) ORDER BY rowid LIMIT 1"
      )
      .get(id, operationId);
    return row
      ? (JSON.parse(String(row.body_json)) as SubAgentRecord)
      : undefined;
  }
  /** Cold membership never deletes receipts, conversation ownership or result bytes. */
  hot(
    usesGeneration: (id: string) => boolean = () => false,
    workingOnly = false
  ) {
    return this.ports.track(async () => {
      await this.ports.ready();
      return this.ports.atomic(() => {
        const now = Date.now();
        const candidates = this.db
          .prepare(
            "SELECT id,json_extract(body_json,'$.generationId') AS generation,json_extract(body_json,'$.snapshot.updatedAt') AS updated,length(CAST(body_json AS BLOB)) AS bytes FROM sub_agent_tasks WHERE id NOT IN (SELECT task_id FROM sub_agent_archives) AND " +
              terminalSql +
              " AND json_extract(body_json,'$.delivery')!='pending' ORDER BY json_extract(body_json,'$.snapshot.updatedAt') DESC,id DESC"
          )
          .all();
        let count = 0,
          bytes = 0;
        const archive = this.db.prepare(
          "INSERT INTO sub_agent_archives(task_id,archived_at) VALUES(?,?)"
        );
        for (const row of candidates) {
          if (row.generation && usesGeneration(String(row.generation)))
            continue;
          const size = Number(row.bytes);
          if (
            Date.parse(String(row.updated)) < now - SUB_AGENT_HOT_AGE_MS ||
            count >= SUB_AGENT_HOT_LIMIT ||
            bytes + size > SUB_AGENT_HOT_BYTES
          )
            archive.run(String(row.id), now);
          else {
            count++;
            bytes += size;
          }
        }
        return this.db
          .prepare(
            "SELECT body_json FROM sub_agent_tasks WHERE id NOT IN (SELECT task_id FROM sub_agent_archives)" +
              (workingOnly
                ? " AND (NOT (" +
                  terminalSql +
                  ") OR json_extract(body_json,'$.delivery')='pending')"
                : "") +
              " ORDER BY rowid"
          )
          .all()
          .map((row) => JSON.parse(String(row.body_json)) as SubAgentRecord);
      });
    });
  }
  async history(query: SubAgentHistoryQuery): Promise<SubAgentHistoryPage> {
    await this.ports.ready();
    const rows = this.db
      .prepare(
        "SELECT json_extract(body_json,'$.snapshot') AS snapshot, substr(json_extract(body_json,'$.message'),1,41) AS preview FROM sub_agent_tasks WHERE json_valid(body_json)" +
          (query.childSessionId
            ? " AND json_extract(body_json,'$.snapshot.childSessionId')=?"
            : "") +
          (query.before
            ? " AND (json_extract(body_json,'$.snapshot.createdAt'),id)<(?,?)"
            : "") +
          " ORDER BY json_extract(body_json,'$.snapshot.createdAt') DESC,id DESC LIMIT ?"
      )
      .all(
        ...(query.childSessionId ? [query.childSessionId] : []),
        ...(query.before ? [query.before.createdAt, query.before.taskId] : []),
        query.limit + 1
      );
    const tasks = rows.slice(0, query.limit).map((row) => {
      const snapshot = JSON.parse(String(row.snapshot)) as SubAgentTaskSnapshot;
      if (typeof row.preview === "string")
        snapshot.requestPreview = subAgentSessionTitle(row.preview, "");
      return snapshot;
    });
    const last = tasks[tasks.length - 1];
    return {
      tasks,
      ...(rows.length > query.limit && last
        ? { next: { createdAt: last.createdAt, taskId: last.taskId } }
        : {}),
    };
  }
  async conversation(id: string) {
    identity(id);
    await this.ports.ready();
    return this.conversationNow(id);
  }
  private conversationNow(id: string) {
    const row = this.db
      .prepare("SELECT body_json FROM sub_agent_conversations WHERE id=?")
      .get(id);
    return row
      ? (JSON.parse(String(row.body_json)) as SubAgentConversation)
      : undefined;
  }
  private navigationSql = `SELECT c.body_json, (
    SELECT t.id FROM sub_agent_tasks t
    WHERE json_valid(t.body_json)
      AND json_extract(t.body_json,'$.snapshot.conversationId')=c.id
    ORDER BY t.rowid DESC LIMIT 1
  ) AS latest_task_id FROM sub_agent_conversations c`;
  private navigation(
    row: Record<string, unknown>
  ): [string, SubAgentSessionNavigation] {
    const value = JSON.parse(String(row.body_json)) as SubAgentConversation;
    return [
      value.sessionId,
      {
        parentSessionId: value.parentSessionId ?? null,
        ...(value.parentTaskId ? { parentTaskId: value.parentTaskId } : {}),
        title: value.title ?? "",
        defaultName: value.defaultName ?? "",
        agentId: value.agentId,
        ...(typeof row.latest_task_id === "string"
          ? { latestTaskId: row.latest_task_id }
          : {}),
        lastUsedAt: value.lastUsedAt,
      },
    ];
  }
  navigationNow(): Map<string, SubAgentSessionNavigation> {
    return new Map(
      this.db
        .prepare(this.navigationSql)
        .all()
        .map((row) => this.navigation(row))
    );
  }
  sessionNavigationNow(id: string) {
    const row = this.db
      .prepare(
        `${this.navigationSql} WHERE json_extract(c.body_json,'$.sessionId')=?`
      )
      .get(id);
    return row ? this.navigation(row)[1] : undefined;
  }
  backfillNavigationNow() {
    const rows = this.db
      .prepare(
        `SELECT c.body_json,
      json_extract(s.index_json,'$.name') AS session_name,
      json_extract(t.body_json,'$.snapshot.parentSessionId') AS parent_session_id,
      json_extract(t.body_json,'$.snapshot.parentTaskId') AS parent_task_id,
      json_extract(t.body_json,'$.snapshot.targetAgent.actorDisplayName') AS agent_name,
      substr(json_extract(t.body_json,'$.message'),1,41) AS message
      FROM sub_agent_conversations c
      LEFT JOIN sessions s ON s.id=json_extract(c.body_json,'$.sessionId')
      LEFT JOIN sub_agent_tasks t ON t.rowid=(
        SELECT MIN(first.rowid) FROM sub_agent_tasks first
        WHERE json_valid(first.body_json)
          AND json_extract(first.body_json,'$.snapshot.conversationId')=c.id
      )
      WHERE json_type(c.body_json,'$.parentSessionId') IS NULL
         OR json_type(c.body_json,'$.defaultName') IS NULL
         OR json_type(c.body_json,'$.title') IS NULL`
      )
      .all();
    const update = this.db.prepare(
      "UPDATE sub_agent_conversations SET body_json=? WHERE id=?"
    );
    for (const row of rows) {
      const value = JSON.parse(String(row.body_json)) as SubAgentConversation;
      const name =
        typeof row.session_name === "string" ? row.session_name : "子会话";
      if (value.parentSessionId === undefined)
        value.parentSessionId =
          typeof row.parent_session_id === "string"
            ? row.parent_session_id
            : null;
      value.parentTaskId ??=
        typeof row.parent_task_id === "string" ? row.parent_task_id : undefined;
      value.defaultName ??=
        typeof row.agent_name === "string" && row.agent_name
          ? `子智能体：${row.agent_name}`
          : name;
      value.title ??= subAgentSessionTitle(
        typeof row.message === "string" ? row.message : "",
        name
      );
      update.run(JSON.stringify(value), value.conversationId);
    }
  }
  accept(
    record: SubAgentExecutionRecord,
    conversation: SubAgentConversation,
    child?: SessionDocument,
    source?: SubAgentExecutionRecord
  ) {
    return this.ports.track(async () => {
      await this.ports.ready();
      const accepted = this.ports.atomic(() => {
        const previous = this.db
          .prepare("SELECT body_json FROM sub_agent_tasks WHERE operation_id=?")
          .get(record.operationId);
        if (previous) {
          const saved = JSON.parse(
            String(previous.body_json)
          ) as SubAgentExecutionRecord;
          if (saved.requestHash !== record.requestHash)
            fail("SUB_AGENT_OPERATION_CONFLICT", "同一派发操作已用于其他输入");
          return { record: saved, changed: false };
        }
        if (child) {
          this.ports.put(normalizeDocument(child), 1);
          conversation = {
            ...conversation,
            parentSessionId: record.snapshot.parentSessionId,
            parentTaskId: record.snapshot.parentTaskId,
            title: child.name,
            defaultName: child.name,
          };
        } else {
          this.ports.latest(conversation.sessionId);
          const existing = this.conversationNow(conversation.conversationId);
          if (
            source &&
            (this.stored(source.snapshot.taskId).epoch !== source.epoch ||
              existing?.agentId !== conversation.agentId ||
              existing.sessionId !== conversation.sessionId)
          )
            fail("SUB_AGENT_RECORD_CHANGED", "子对话已变化，请刷新后重新发送");
          if (existing)
            conversation = { ...existing, lastUsedAt: conversation.lastUsedAt };
        }
        this.db
          .prepare(
            "INSERT INTO sub_agent_conversations(id,body_json) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET body_json=excluded.body_json"
          )
          .run(conversation.conversationId, JSON.stringify(conversation));
        this.write(record);
        return { record: structuredClone(record), changed: true };
      });
      if (accepted.changed) this.navigationChanged?.();
      return accepted.record;
    });
  }
  patch(
    id: string,
    update: (record: SubAgentRecord) => void,
    expected?: { epoch: string | undefined }
  ) {
    return this.ports.track(async () => {
      await this.ports.ready();
      return this.ports.atomic(() => {
        const record = this.stored(id),
          before = JSON.stringify(record);
        if (expected && record.epoch !== expected.epoch) return record;
        update(record);
        if (JSON.stringify(record) !== before) {
          record.snapshot.seq++;
          record.snapshot.updatedAt = new Date().toISOString();
          this.write(record);
        }
        return structuredClone(record);
      });
    });
  }
  appendGuidance(
    id: string,
    epoch: string | undefined,
    command: SubAgentAppendCommand
  ) {
    return this.ports.track(async () => {
      await this.ports.ready();
      return this.ports.atomic(() => {
        const record = this.stored(id);
        if (
          record.epoch !== epoch ||
          record.snapshot.childSessionId !== command.sessionId
        )
          fail(
            "SUB_AGENT_RECORD_CHANGED",
            "子任务已从备份恢复，请刷新后重新提交指导"
          );
        return this.ports.appendMessageNow(command);
      });
    });
  }
  clearResult(id: string, guard: (record: SubAgentRecord) => void) {
    return this.ports.track(async () => {
      await this.ports.ready();
      return this.ports.atomic(() => {
        const record = this.stored(id);
        if (
          !subAgentTerminal(record.snapshot.state) ||
          record.delivery === "pending"
        )
          fail(
            "SUB_AGENT_RESULT_IN_USE",
            "任务结果仍在使用或等待投递，请稍后重试"
          );
        guard(record);
        if (record.snapshot.resultClearedAt) return record.snapshot;
        if (!record.snapshot.result)
          fail("SUB_AGENT_RESULT_MISSING", "此任务没有可清除的结果摘要");
        const cold = this.db
          .prepare("SELECT archived_at FROM sub_agent_archives WHERE task_id=?")
          .get(id);
        clearSubAgentSummary(record.snapshot, new Date().toISOString());
        record.snapshot.seq++;
        this.write(record);
        if (cold)
          this.db
            .prepare(
              "INSERT INTO sub_agent_archives(task_id,archived_at) VALUES(?,?)"
            )
            .run(id, Number(cold.archived_at));
        return structuredClone(record.snapshot);
      });
    });
  }
  deliver(id: string, epoch: string | undefined) {
    return this.ports.track(async () => {
      await this.ports.ready();
      let appended = false;
      const settled = this.ports.atomic(() => {
        const record = this.stored(id);
        if (
          record.epoch !== epoch ||
          record.source === "legacy" ||
          record.delivery !== "pending" ||
          !subAgentTerminal(record.snapshot.state)
        )
          return record;
        const parentId = record.snapshot.parentSessionId;
        let parent: SessionDocument | undefined;
        if (parentId) {
          try {
            parent = this.ports.latest(parentId).document;
          } catch (error) {
            if ((error as { code?: string }).code !== "SESSION_NOT_FOUND")
              throw error;
          }
        }
        if (!parent || !parentId) record.delivery = "unavailable";
        else {
          const nodeId = `sub-result-${id}`;
          const existing = parent.nodes[nodeId];
          if (existing && existing.metadata?.origin?.taskId !== id)
            fail(
              "SESSION_NODE_CONFLICT",
              "子任务结果消息标识已被使用，请检查父会话"
            );
          const target = !existing
            ? receiptParent(parent, record.dispatchNodeId)
            : undefined;
          if (target) {
            this.ports.appendMessageNow({
              operationId: record.epoch
                ? `sub-delivery-${fingerprint([id, record.epoch])}`
                : `sub-delivery-${id}`,
              sessionId: parentId,
              node: {
                id: nodeId,
                parentId: target.id,
                childrenIds: [],
                role: "system",
                content: textMessageParts(
                  `子任务「${record.snapshot.targetAgent.actorDisplayName || record.snapshot.targetAgent.actorId || "智能体"}」${record.snapshot.state === "completed" ? "已完成" : "已结束"}：\n${record.snapshot.result?.summary || record.snapshot.error?.message || ""}\nconversationId: ${record.snapshot.conversationId}`
                ),
                status: "complete",
                isEnabled: true,
                metadata: {
                  origin: {
                    kind: "system",
                    channel: "system_event",
                    taskId: id,
                  },
                },
              },
            });
            appended = true;
          }
          record.delivery = existing || target ? "delivered" : "unavailable";
        }
        record.snapshot.seq++;
        record.snapshot.updatedAt = new Date().toISOString();
        this.write(record);
        return record;
      });
      if (appended) this.navigationChanged?.();
      return settled;
    });
  }
  deliverExternal(input: {
    taskId: string;
    sessionId: string;
    dispatchNodeId: string;
    executor: string;
    status: ExternalAgentTerminalStatus;
    text: string;
  }) {
    return this.ports.track(async () => {
      await this.ports.ready();
      let appended = false;
      const delivered = this.ports.atomic(() => {
        let session: SessionDocument;
        try {
          session = this.ports.latest(input.sessionId).document;
        } catch (error) {
          if ((error as { code?: string }).code === "SESSION_NOT_FOUND")
            return false;
          throw error;
        }
        const nodeId = `external-result-${input.taskId}`;
        const existing = session.nodes[nodeId];
        if (existing) return existing.metadata?.origin?.taskId === input.taskId;
        const parent = receiptParent(session, input.dispatchNodeId);
        if (!parent || parent.childrenIds.length) return false;
        this.ports.appendMessageNow({
          operationId: nodeId,
          sessionId: input.sessionId,
          node: {
            id: nodeId,
            parentId: parent.id,
            childrenIds: [],
            role: "assistant",
            content: textMessageParts(input.text),
            status: "complete",
            isEnabled: true,
            metadata: {
              origin: {
                kind: "agent",
                channel: "sub_agent",
                actorDisplayName: input.executor,
                taskId: input.taskId,
              },
              externalTaskStatus: input.status,
            },
          },
        });
        appended = true;
        return true;
      });
      if (appended) this.navigationChanged?.();
      return delivered;
    });
  }
  importLegacy(
    conversations: SubAgentConversation[],
    snapshots: SubAgentTaskSnapshot[]
  ) {
    for (const conversation of conversations)
      this.db
        .prepare(
          "INSERT OR IGNORE INTO sub_agent_conversations(id,body_json) VALUES(?,?)"
        )
        .run(conversation.conversationId, JSON.stringify(conversation));
    for (const snapshot of snapshots) {
      const record: LegacySubAgentRecord = {
        source: "legacy",
        operationId: `legacy-subagent:${snapshot.taskId}`,
        requestHash: "",
        snapshot,
        delivery: "none",
      };
      this.db
        .prepare(
          "INSERT OR IGNORE INTO sub_agent_tasks(id,operation_id,body_json) VALUES(?,?,?)"
        )
        .run(snapshot.taskId, record.operationId, JSON.stringify(record));
    }
  }
  recover() {
    return this.ports.track(async () => {
      await this.ports.ready();
      this.ports.atomic(() => {
        for (const row of this.db
          .prepare(
            "SELECT body_json FROM sub_agent_tasks WHERE id NOT IN (SELECT task_id FROM sub_agent_archives) AND NOT (" +
              terminalSql +
              ")"
          )
          .all()) {
          const record = JSON.parse(String(row.body_json)) as SubAgentRecord;
          if (
            record.source === "legacy" ||
            subAgentTerminal(record.snapshot.state)
          )
            continue;
          const generationRow = this.db
            .prepare(
              "SELECT body_json FROM chat_generations WHERE json_extract(body_json,'$.operationId')=? LIMIT 1"
            )
            .get(record.generationOperationId);
          const generation = generationRow
            ? (JSON.parse(
                String(generationRow.body_json)
              ) as ChatGenerationSnapshot)
            : undefined;
          if (generation) {
            record.generationId = generation.id;
            record.snapshot.generationId = generation.id;
          }
          if (!generation) {
            record.snapshot.state = "interrupted";
            record.snapshot.phase = "interrupted";
            record.snapshot.error = {
              message: "应用已重启，子任务已中断",
              failedAt: new Date().toISOString(),
            };
            delete record.snapshot.currentOperation;
          }
          record.snapshot.seq++;
          record.snapshot.updatedAt = new Date().toISOString();
          this.write(record);
        }
      });
    });
  }
}
