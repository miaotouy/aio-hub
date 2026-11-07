// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { GenerationJournalPorts } from "../chat/generation-journal";
import type { SessionDocument } from "../../shared/runtime/sessions";
import type { ChatGenerationSnapshot } from "../../shared/runtime/chat-generation";
import type { SubAgentTaskSnapshot } from "../../shared/runtime/sub-agents";
import { identity, fail, normalizeDocument } from "../chat/document";
export interface SubAgentConversation {
  conversationId: string;
  agentId: string;
  sessionId: string;
  createdAt: string;
  lastUsedAt: string;
}
export interface SubAgentExecutionRecord {
  source?: "runtime";
  operationId: string;
  requestHash: string;
  snapshot: SubAgentTaskSnapshot;
  agent: { id: string; expectedRevision: number };
  model: { profileId: string; modelId: string };
  depth: number;
  mode: "foreground" | "background";
  message: string;
  generationOperationId: string;
  generationId?: string;
  delivery: "pending" | "delivered" | "none" | "unavailable";
}
/** Imported snapshots have no executable binding or pending delivery. */
export interface LegacySubAgentRecord {
  source: "legacy";
  operationId: string;
  requestHash: string;
  snapshot: SubAgentTaskSnapshot;
  delivery: "none";
  generationId?: never;
}
export type SubAgentRecord = SubAgentExecutionRecord | LegacySubAgentRecord;
export const SUB_AGENT_SCHEMA = `CREATE TABLE IF NOT EXISTS sub_agent_tasks(id TEXT PRIMARY KEY,operation_id TEXT UNIQUE NOT NULL,body_json TEXT NOT NULL);CREATE TABLE IF NOT EXISTS sub_agent_conversations(id TEXT PRIMARY KEY,body_json TEXT NOT NULL);`;
export const subAgentTerminal = (state: string) =>
  ["completed", "failed", "cancelled", "interrupted"].includes(state);
/** Subtask admission and its new child session share the session transaction. */
export class SubAgentJournal {
  constructor(private ports: GenerationJournalPorts) {}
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
  async conversation(id: string) {
    identity(id);
    await this.ports.ready();
    const row = this.db
      .prepare("SELECT body_json FROM sub_agent_conversations WHERE id=?")
      .get(id);
    return row
      ? (JSON.parse(String(row.body_json)) as SubAgentConversation)
      : undefined;
  }
  accept(
    record: SubAgentExecutionRecord,
    conversation: SubAgentConversation,
    child?: SessionDocument
  ) {
    return this.ports.track(async () => {
      await this.ports.ready();
      return this.ports.atomic(() => {
        const previous = this.db
          .prepare("SELECT body_json FROM sub_agent_tasks WHERE operation_id=?")
          .get(record.operationId);
        if (previous) {
          const saved = JSON.parse(
            String(previous.body_json)
          ) as SubAgentExecutionRecord;
          if (saved.requestHash !== record.requestHash)
            fail("SUB_AGENT_OPERATION_CONFLICT", "同一派发操作已用于其他输入");
          return saved;
        }
        if (child) this.ports.put(normalizeDocument(child), 1);
        else this.ports.latest(conversation.sessionId);
        this.db
          .prepare(
            "INSERT INTO sub_agent_conversations(id,body_json) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET body_json=excluded.body_json"
          )
          .run(conversation.conversationId, JSON.stringify(conversation));
        this.write(record);
        return structuredClone(record);
      });
    });
  }
  patch(id: string, update: (record: SubAgentRecord) => void) {
    return this.ports.track(async () => {
      await this.ports.ready();
      return this.ports.atomic(() => {
        const record = this.stored(id),
          before = JSON.stringify(record);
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
        const generations = this.db
          .prepare("SELECT body_json FROM chat_generations")
          .all()
          .map(
            (row) => JSON.parse(String(row.body_json)) as ChatGenerationSnapshot
          );
        for (const row of this.db
          .prepare("SELECT body_json FROM sub_agent_tasks")
          .all()) {
          const record = JSON.parse(String(row.body_json)) as SubAgentRecord;
          if (
            record.source === "legacy" ||
            subAgentTerminal(record.snapshot.state)
          )
            continue;
          const generation = generations.find(
            (run) => run.operationId === record.generationOperationId
          );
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
