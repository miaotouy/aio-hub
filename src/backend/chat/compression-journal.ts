// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { isDeepStrictEqual as equal } from "node:util";
import type { GenerationJournalPorts } from "./generation-journal";
import type { SessionDocument } from "../../shared/runtime/sessions";
import type {
  ChatCompressionCommand,
  ChatCompressionSnapshot,
} from "../../shared/runtime/chat-compression";
import { mergeGenerationSession } from "./generation-merge";
import { assertArguments } from "../tools/types";
import { fail, identity, normalizeDocument } from "./document";
import { resetTreeHistory } from "../../shared/chat/history";
export const COMPRESSION_SCHEMA = `
CREATE TABLE IF NOT EXISTS chat_compressions(id TEXT PRIMARY KEY,session_id TEXT NOT NULL,status TEXT NOT NULL,body_json TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS chat_compressions_session ON chat_compressions(session_id);
`;
// Token statistics can be filled while a window reconnects; they do not change summary material.
function compressionSource(node: SessionDocument["nodes"][string]) {
  const metadata = { ...node.metadata };
  delete metadata.contentTokens;
  return { ...node, childrenIds: [], metadata };
}
/** Accepted manual work and its successful tree commit share the session transaction. */
export class ChatCompressionJournal {
  constructor(private ports: GenerationJournalPorts) {}
  private get db() {
    return this.ports.database();
  }
  private write(task: ChatCompressionSnapshot) {
    this.db
      .prepare(
        "INSERT INTO chat_compressions(id,session_id,status,body_json) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status,body_json=excluded.body_json"
      )
      .run(task.id, task.sessionId, task.status, JSON.stringify(task));
    return structuredClone(task);
  }
  private stored(id: string): ChatCompressionSnapshot {
    const row = this.db
      .prepare("SELECT body_json FROM chat_compressions WHERE id=?")
      .get(id);
    if (!row) fail("COMPRESSION_NOT_FOUND", "压缩任务已移除，请重新打开会话");
    return JSON.parse(String(row.body_json));
  }
  interruptSessionNow(sessionId: string, error: string) {
    for (const row of this.db
      .prepare(
        "SELECT body_json FROM chat_compressions WHERE session_id=? AND status='running'"
      )
      .all(sessionId)) {
      const task = JSON.parse(String(row.body_json)) as ChatCompressionSnapshot;
      this.write({
        ...task,
        status: "interrupted",
        error,
        updatedAt: Date.now(),
        result: { success: false, failureReason: "cancelled" },
      });
    }
  }
  importFromArchiveNow(
    imported: Map<string, { sourceRevision: number; revision: number }>,
    replaceAll: boolean
  ) {
    const affected = replaceAll
      ? this.db
          .prepare(
            "SELECT DISTINCT session_id FROM chat_compressions WHERE status='running'"
          )
          .all()
          .map((row) => String(row.session_id))
      : [...imported.keys()];
    for (const id of affected)
      this.interruptSessionNow(id, "会话数据已恢复，请重新发起压缩");
    const skipped = new Set<string>();
    if (
      !this.db
        .prepare(
          "SELECT name FROM restored.sqlite_master WHERE type='table' AND name='chat_compressions'"
        )
        .get()
    )
      return skipped;
    for (const row of this.db
      .prepare(
        "SELECT id,session_id,status,body_json FROM restored.chat_compressions"
      )
      .all()) {
      const record = JSON.parse(
        String(row.body_json)
      ) as ChatCompressionSnapshot;
      assertArguments(record);
      identity(record.id);
      identity(record.sessionId);
      identity(record.operationId);
      const positive = (n: unknown) => Number.isSafeInteger(n) && Number(n) > 0;
      if (
        record.id !== row.id ||
        record.sessionId !== row.session_id ||
        record.status !== row.status ||
        ![
          "running",
          "completed",
          "cancelled",
          "failed",
          "interrupted",
        ].includes(record.status) ||
        !positive(record.acceptedSessionRevision) ||
        !positive(record.acceptedAt) ||
        !positive(record.updatedAt) ||
        !Number.isSafeInteger(record.messageCount) ||
        record.messageCount < 0 ||
        typeof record.visible !== "boolean" ||
        (record.sessionRevision !== undefined &&
          !positive(record.sessionRevision)) ||
        (record.error !== undefined &&
          (typeof record.error !== "string" || record.error.length > 4096)) ||
        (record.result !== undefined &&
          (typeof record.result.success !== "boolean" ||
            (record.result.failureReason !== undefined &&
              !["not-needed", "request-failed", "cancelled"].includes(
                record.result.failureReason
              ))))
      )
        fail("INVALID_SESSION_ARCHIVE", "备份中的压缩记录无效");
      const version = imported.get(record.sessionId);
      if (!version) {
        skipped.add(record.operationId);
        continue;
      }
      const rowLocal = this.db
        .prepare("SELECT body_json FROM chat_compressions WHERE id=?")
        .get(record.id);
      if (rowLocal) {
        const local = JSON.parse(
          String(rowLocal.body_json)
        ) as ChatCompressionSnapshot;
        if (
          local.sessionId !== record.sessionId ||
          local.operationId !== record.operationId ||
          local.acceptedAt !== record.acceptedAt
        )
          fail("INVALID_SESSION_ARCHIVE", "备份中的压缩任务标识冲突");
      }
      if (record.status === "running")
        Object.assign(record, {
          status: "interrupted",
          updatedAt: Date.now(),
          error: "备份中的压缩尚未完成，请重新发起",
          result: { success: false, failureReason: "cancelled" },
        });
      if (record.sessionRevision !== undefined)
        record.sessionRevision =
          record.sessionRevision === version.sourceRevision
            ? version.revision
            : undefined;
      this.write(record);
    }
    return skipped;
  }
  async recover() {
    await this.ports.ready();
    this.ports.atomic(() => {
      for (const row of this.db
        .prepare(
          "SELECT body_json FROM chat_compressions WHERE status='running'"
        )
        .all()) {
        const task = JSON.parse(
          String(row.body_json)
        ) as ChatCompressionSnapshot;
        this.write({
          ...task,
          status: "interrupted",
          updatedAt: Date.now(),
          error: "应用上次退出时压缩尚未完成，请重新发起",
          result: { success: false, failureReason: "cancelled" },
        });
      }
    });
  }
  async accept(command: ChatCompressionCommand) {
    await this.ports.ready();
    const receipt = this.ports.accepted(command, "compression", () => {
      this.ports.expected(command.sessionId, command.expectedSessionRevision);
      if (
        this.db
          .prepare(
            "SELECT 1 FROM chat_compressions WHERE session_id=? AND status='running' LIMIT 1"
          )
          .get(command.sessionId)
      )
        fail("COMPRESSION_BUSY", "此会话正在压缩，请等待完成或取消后重试");
      if (
        this.db
          .prepare(
            "SELECT 1 FROM chat_generations WHERE session_id=? AND status IN ('queued','running','waitingApproval') LIMIT 1"
          )
          .get(command.sessionId)
      )
        fail("SESSION_GENERATING", "会话正在生成，请完成后再压缩上下文");
      const now = Date.now();
      const task: ChatCompressionSnapshot = {
        id: crypto.randomUUID(),
        operationId: command.operationId,
        sessionId: command.sessionId,
        status: "running",
        acceptedSessionRevision: command.expectedSessionRevision,
        acceptedAt: now,
        updatedAt: now,
        messageCount: 0,
        visible: false,
      };
      this.write(task);
      return { id: task.id };
    });
    return this.stored(receipt.id);
  }
  async list(sessionId?: string): Promise<ChatCompressionSnapshot[]> {
    await this.ports.ready();
    return this.db
      .prepare(
        sessionId
          ? "SELECT body_json FROM chat_compressions WHERE session_id=? ORDER BY rowid"
          : "SELECT body_json FROM chat_compressions WHERE rowid IN (SELECT MAX(rowid) FROM chat_compressions GROUP BY session_id) ORDER BY rowid"
      )
      .all(...(sessionId ? [sessionId] : []))
      .map((row) => JSON.parse(String(row.body_json)));
  }
  async get(id: string) {
    await this.ports.ready();
    return this.stored(id);
  }
  async update(
    id: string,
    changes: Partial<
      Pick<
        ChatCompressionSnapshot,
        "status" | "messageCount" | "visible" | "error" | "result"
      >
    >
  ) {
    await this.ports.ready();
    return this.ports.atomic(() => {
      const task = this.stored(id);
      return task.status !== "running"
        ? task
        : this.write({ ...task, ...changes, updatedAt: Date.now() });
    });
  }
  async commit(
    id: string,
    base: SessionDocument,
    draft: SessionDocument,
    result: NonNullable<ChatCompressionSnapshot["result"]>,
    signal: AbortSignal
  ) {
    await this.ports.ready();
    return this.ports.atomic(() => {
      signal.throwIfAborted();
      const task = this.stored(id);
      if (task.status !== "running") return task;
      const latest = this.ports.latest(task.sessionId);
      const summary = Object.values(draft.nodes).find(
        (node) => node.metadata?.isCompressionNode && !base.nodes[node.id]
      );
      if (!summary?.parentId)
        fail("INVALID_COMPRESSION_RESULT", "压缩摘要无效，请重新发起");
      // A summary must describe the source that was actually sent to the model. Appends may commute.
      for (const nodeId of summary.metadata!.compressedNodeIds ?? []) {
        const original = base.nodes[nodeId],
          current = latest.document.nodes[nodeId];
        if (
          !original ||
          !current ||
          !equal(compressionSource(original), compressionSource(current))
        )
          fail(
            "COMPRESSION_EDIT_CONFLICT",
            "压缩范围已有新编辑，请保留当前内容并重新压缩"
          );
      }
      const merged = mergeGenerationSession(base, draft, latest.document, {});
      const parent = merged.nodes[summary.parentId],
        inserted = merged.nodes[summary.id];
      // A question accepted during compression may be a new child of the old boundary.
      for (const childId of parent.childrenIds) {
        if (childId === inserted.id) continue;
        const child = merged.nodes[childId];
        if (child?.parentId !== parent.id)
          fail("INVALID_SESSION_TREE", "会话消息关系已变化，请重新压缩");
        child.parentId = inserted.id;
        if (!inserted.childrenIds.includes(childId))
          inserted.childrenIds.push(childId);
      }
      parent.childrenIds = [inserted.id];
      merged.updatedAt = new Date().toISOString();
      resetTreeHistory(merged);
      const receipt = this.ports.put(
        normalizeDocument(merged),
        latest.revision + 1
      );
      return this.write({
        ...task,
        status: "completed",
        sessionRevision: receipt.revision,
        result,
        updatedAt: Date.now(),
      });
    });
  }
}
