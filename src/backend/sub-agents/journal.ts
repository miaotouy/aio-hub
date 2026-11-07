// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { GenerationJournalPorts } from "../chat/generation-journal";
import type { ChatMessageNode } from "../../tools/llm-chat/types/message";
import type { SessionWriteReceipt } from "../../shared/runtime/sessions";
import type { SessionDocument } from "../../shared/runtime/sessions";
import type { ChatGenerationSnapshot } from "../../shared/runtime/chat-generation";
import type { SubAgentTaskSnapshot } from "../../shared/runtime/sub-agents";
import {
  identity,
  fail,
  fingerprint,
  normalizeDocument,
} from "../chat/document";
export interface SubAgentConversation {
  conversationId: string;
  agentId: string;
  sessionId: string;
  createdAt: string;
  lastUsedAt: string;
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
export const SUB_AGENT_SCHEMA = `CREATE TABLE IF NOT EXISTS sub_agent_tasks(id TEXT PRIMARY KEY,operation_id TEXT UNIQUE NOT NULL,body_json TEXT NOT NULL);CREATE TABLE IF NOT EXISTS sub_agent_conversations(id TEXT PRIMARY KEY,body_json TEXT NOT NULL);`;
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
/** Subtask admission and its new child session share the session transaction. */
export class SubAgentJournal {
  constructor(private ports: SubAgentJournalPorts) {}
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
  deliver(id: string, epoch: string | undefined) {
    return this.ports.track(async () => {
      await this.ports.ready();
      return this.ports.atomic(() => {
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
          if (!existing)
            this.ports.appendMessageNow({
              operationId: record.epoch
                ? `sub-delivery-${fingerprint([id, record.epoch])}`
                : `sub-delivery-${id}`,
              sessionId: parentId,
              node: {
                id: nodeId,
                parentId: null,
                childrenIds: [],
                role: "system",
                content: `子任务「${record.snapshot.targetAgent.actorDisplayName || record.snapshot.targetAgent.actorId || "智能体"}」${record.snapshot.state === "completed" ? "已完成" : "已结束"}：\n${record.snapshot.result?.summary || record.snapshot.error?.message || ""}\nconversationId: ${record.snapshot.conversationId}`,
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
          record.delivery = "delivered";
        }
        record.snapshot.seq++;
        record.snapshot.updatedAt = new Date().toISOString();
        this.write(record);
        return record;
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
