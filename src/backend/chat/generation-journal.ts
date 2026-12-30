// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { loadAssetLibraries } from "../../shared/agents/asset-refs";
import type { MessageOrigin } from "../../services/background-tasks/types";
import type { MessagePart } from "@aiohub/llm-core";
import type { ChatMessageNode } from "../../shared/chat/types/message";
import {
  getMessageText,
  getMessageReasoning,
  normalizeMessageParts,
} from "../../shared/chat/content";
import { isDeepStrictEqual as equal } from "node:util";
import { generationCommand } from "./generation-command";
import { executionNodes } from "./execution-nodes";
import { generationCheckpointSession } from "./generation-preparation";
import { resolveToolReplySource } from "../../shared/chat/tool-reply-recovery";
import {
  findCombinedGeneration,
  followGenerationQueue,
} from "./generation-queue";
import { settleGenerationToolCalls } from "./generation-tool-status";
import {
  deleteTreeNode,
  reparentTreeNode,
} from "../../shared/chat/treeMutations";
import {
  mergeGenerationSession,
  replayState,
  type GenerationOwnedOutput,
} from "./generation-merge";
import type { SessionDatabase } from "./database";
import type {
  SessionDocument,
  SessionWriteReceipt,
} from "../../shared/runtime/sessions";
import type {
  ChatGenerationCommand,
  ChatGenerationSnapshot,
  ChatGenerationReceipt,
  ChatGenerationBinding,
  ChatGenerationStatus,
  ChatGenerationEvent,
  ChatGenerationPartUpdate,
  ChatGenerationCursor,
  ChatGenerationRead,
} from "../../shared/runtime/chat-generation";
import { assertArguments, assertJson } from "../tools/types";
import { fail, identity, normalizeDocument, fingerprint } from "./document";
import { resetTreeHistory } from "../../shared/chat/history";
import {
  bindMessageAssets,
  messageAssetPattern,
} from "../../shared/agents/asset-bindings";
import type { ChatAgent } from "../../shared/agents/types";
export interface GenerationJournalPorts {
  getAgent?(id: string): Promise<ChatAgent | null>;
  ready(): Promise<void>;
  database(): SessionDatabase;
  atomic<T>(action: () => T): T;
  accepted<T>(
    command: { operationId: string },
    kind: string,
    action: () => T
  ): T;
  track<T>(action: () => Promise<T>): Promise<T>;
  expected(
    id: string,
    revision: number
  ): { document: SessionDocument; revision: number };
  latest(id: string): { document: SessionDocument; revision: number };
  put(document: SessionDocument, revision: number): SessionWriteReceipt;
}
export interface ChatGenerationCheckpoint {
  id: string;
  expectedRevision: number;
  expectedSessionRevision: number;
  ownerId: string;
  session?: SessionDocument;
  nodeIds?: string[];
  status?: ChatGenerationStatus;
  error?: string;
  /** Final response transforms (e.g. imported asset links) may replace streamed text explicitly. */
  replaceOutput?: boolean;
  /** Actor-authorized response finalization between tool iterations. */
  replaceOutputNodes?: string[];

  /** Internal session actor baseline; strict callers keep the existing session CAS. */
  rebaseFrom?: SessionDocument;
  expectedOutput?: Record<string, GenerationOwnedOutput>;
}
export interface ChatGenerationSeed {
  /** Resolved by the session owner before preparing a delayed composer send. */
  composerPosition?: Pick<
    ChatGenerationCommand,
    "targetNodeId" | "expectedSessionRevision"
  >;
  subAgentOwner?: {
    taskId: string;
    epoch: string | undefined;
    inputOrigin?: MessageOrigin;
  };
  session: SessionDocument;
  assistantNodeId: string;
  deferredAssistant?: boolean;
  userNodeId?: string;
  submittedInput?: ChatGenerationCommand["input"];
  preparationNodeIds?: string[];
  queueMode?: "combined" | "chained";
  queueKey?: string;
  autoStartQueued?: boolean;
  localToolLoop?: boolean;
  binding: ChatGenerationBinding;
}
export const GENERATION_SCHEMA = `
CREATE TABLE IF NOT EXISTS chat_generations(id TEXT PRIMARY KEY,session_id TEXT NOT NULL,status TEXT NOT NULL,body_json TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS chat_generations_session ON chat_generations(session_id);
CREATE TABLE IF NOT EXISTS chat_generation_streams(run_id TEXT NOT NULL,node_id TEXT NOT NULL,parts_json TEXT NOT NULL,active_json TEXT NOT NULL DEFAULT '[]',bytes INTEGER NOT NULL,PRIMARY KEY(run_id,node_id));
CREATE TABLE IF NOT EXISTS chat_generation_events(run_id TEXT NOT NULL,sequence INTEGER NOT NULL,body_json TEXT NOT NULL,PRIMARY KEY(run_id,sequence));
CREATE TABLE IF NOT EXISTS chat_generation_stream_chunks(run_id TEXT NOT NULL,node_id TEXT NOT NULL,part_id TEXT NOT NULL,end_offset INTEGER NOT NULL,delta_json TEXT NOT NULL,PRIMARY KEY(run_id,node_id,part_id,end_offset)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS chat_generation_stream_offsets(run_id TEXT NOT NULL,node_id TEXT NOT NULL,part_id TEXT NOT NULL,text_length INTEGER NOT NULL,tail_code INTEGER,PRIMARY KEY(run_id,node_id,part_id));
`;
const terminal = (status: ChatGenerationStatus) =>
  ["completed", "cancelled", "error", "interrupted"].includes(status);
const integer = (value: unknown, min = 1): value is number =>
  Number.isSafeInteger(value) && Number(value) >= min;
const clone = <T>(value: T): T => structuredClone(value);
function validPart(part: MessagePart): boolean {
  try {
    normalizeMessageParts([part]);
    return Buffer.byteLength(part.text) <= 32768;
  } catch {
    return false;
  }
}

function matchesOutputHash(
  node: ChatMessageNode,
  expected: NonNullable<
    ChatGenerationSnapshot["checkpointOutputHashes"]
  >[string]
) {
  if (expected.replayHash !== undefined) {
    return (
      expected.contentHash === fingerprint(node.content) &&
      expected.replayHash === fingerprint(replayState(node))
    );
  }
  return (
    expected.contentHash === fingerprint(getMessageText(node)) &&
    expected.reasoningHash === fingerprint(getMessageReasoning(node))
  );
}

function mergeStreamParts(
  draft: MessagePart[],
  streamed: MessagePart[]
): MessagePart[] {
  const conflict = () =>
    fail(
      "CHAT_GENERATION_OUTPUT_CONFLICT",
      "生成内容与已接受增量冲突，请重新读取结果"
    );
  function includesInOrder(outer: MessagePart[], inner: MessagePart[]) {
    let next = 0;
    for (const part of outer) if (inner[next]?.id === part.id) next++;
    return next === inner.length;
  }
  const draftContains = includesInOrder(draft, streamed);
  if (!draftContains && !includesInOrder(streamed, draft)) return conflict();
  const outer = draftContains ? draft : streamed;
  const inner = new Map(
    (draftContains ? streamed : draft).map((part) => [part.id, part])
  );
  return outer.map((part) => {
    const known = inner.get(part.id);
    if (!known) return part;
    if (known.type !== part.type) return conflict();
    if (part.text.startsWith(known.text)) return part;
    if (known.text.startsWith(part.text)) return known;
    return conflict();
  });
}

/** The session transaction also accepts the run, receipts, checkpoints and ordered event journal. */
export class ChatGenerationJournal {
  readonly ownerId = crypto.randomUUID();
  constructor(private ports: GenerationJournalPorts) {}
  private putSession(document: SessionDocument, revision: number) {
    document.updatedAt = new Date().toISOString();
    return this.ports.put(document, revision);
  }
  private readonly listeners = new Set<(id: string) => void>();
  onChanged(listener: (id: string) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  notifyChanged(id: string) {
    for (const listener of this.listeners) listener(id);
  }
  private projection(id: string) {
    return this.db
      .prepare(
        "SELECT node_id,parts_json,active_json FROM chat_generation_streams WHERE run_id=? ORDER BY rowid"
      )
      .all(id)
      .map((row) => ({
        nodeId: String(row.node_id),
        parts: this.materializeParts(
          id,
          String(row.node_id),
          String(row.parts_json)
        ),
        activePartIds: JSON.parse(String(row.active_json)) as string[],
      }));
  }
  private materializeParts(
    runId: string,
    nodeId: string,
    json: string,
    schema: "main" | "restored" = "main"
  ): MessagePart[] {
    const parts = normalizeMessageParts(JSON.parse(json));
    const texts = new Map(parts.map((part) => [part.id, [part.text]]));
    const lengths = new Map(parts.map((part) => [part.id, part.text.length]));
    for (const row of this.db
      .prepare(
        `SELECT part_id,end_offset,delta_json FROM ${schema}.chat_generation_stream_chunks WHERE run_id=? AND node_id=? ORDER BY part_id,end_offset`
      )
      .all(runId, nodeId)) {
      const chunks = texts.get(String(row.part_id));
      if (!chunks) fail("INVALID_SESSION_ARCHIVE", "生成输出块缺失");
      const delta: unknown = JSON.parse(String(row.delta_json));
      const length = lengths.get(String(row.part_id))!;
      if (
        typeof delta !== "string" ||
        length + delta.length !== Number(row.end_offset)
      )
        fail("INVALID_SESSION_ARCHIVE", "生成输出块位置无效");
      chunks.push(delta);
      lengths.set(String(row.part_id), length + delta.length);
    }
    for (const part of parts) part.text = texts.get(part.id)!.join("");
    return parts;
  }
  private resetOffsets(runId: string, nodeId: string, parts: MessagePart[]) {
    this.db
      .prepare(
        "DELETE FROM chat_generation_stream_offsets WHERE run_id=? AND node_id=?"
      )
      .run(runId, nodeId);
    const insert = this.db.prepare(
      "INSERT INTO chat_generation_stream_offsets(run_id,node_id,part_id,text_length,tail_code) VALUES(?,?,?,?,?)"
    );
    for (const part of parts)
      insert.run(
        runId,
        nodeId,
        part.id,
        part.text.length,
        part.text.length ? part.text.charCodeAt(part.text.length - 1) : null
      );
  }
  private checkpointHashes(
    record: ChatGenerationSnapshot,
    session: SessionDocument
  ) {
    record.checkpointOutputHashes = Object.fromEntries(
      record.nodeIds.map((id) => [
        id,
        {
          contentHash: fingerprint(session.nodes[id].content),
          replayHash: fingerprint(replayState(session.nodes[id])),
        },
      ])
    );
  }
  private setStream(
    record: ChatGenerationSnapshot,
    nodeId: string,
    parts: MessagePart[]
  ) {
    const bytes = parts.reduce(
      (total, part) => total + Buffer.byteLength(part.text, "utf8"),
      0
    );
    const previous = this.db
      .prepare(
        "SELECT bytes FROM chat_generation_streams WHERE run_id=? AND node_id=?"
      )
      .get(record.id, nodeId);
    record.streamBytes += bytes - Number(previous?.bytes ?? 0);
    if (record.streamBytes > 64 * 1024 * 1024)
      fail(
        "CHAT_GENERATION_OUTPUT_LIMIT",
        "本次生成内容过大，请减少输出长度后重试"
      );
    this.db
      .prepare(
        "INSERT INTO chat_generation_streams(run_id,node_id,parts_json,bytes) VALUES(?,?,?,?) ON CONFLICT(run_id,node_id) DO UPDATE SET parts_json=excluded.parts_json,bytes=excluded.bytes"
      )
      .run(record.id, nodeId, JSON.stringify(parts), bytes);
    this.db
      .prepare(
        "DELETE FROM chat_generation_stream_chunks WHERE run_id=? AND node_id=?"
      )
      .run(record.id, nodeId);
    this.resetOffsets(record.id, nodeId, parts);
  }

  /** Run inside the repository's version-3 transaction after sessions are normalized. */
  migrateOrderedStreamsNow() {
    const db = this.db;
    const columns = db
      .prepare("PRAGMA table_info(chat_generation_streams)")
      .all();
    if (columns.some((row) => row.name === "reasoning")) {
      db.exec(
        "ALTER TABLE chat_generation_streams RENAME TO chat_generation_streams_v2;"
      );
      db.exec(GENERATION_SCHEMA);
      const insert = db.prepare(
        "INSERT INTO chat_generation_streams(run_id,node_id,parts_json,bytes) VALUES(?,?,?,?)"
      );
      for (const row of db
        .prepare(
          "SELECT run_id,node_id,content,reasoning,bytes FROM chat_generation_streams_v2 ORDER BY rowid"
        )
        .all()) {
        insert.run(
          row.run_id,
          row.node_id,
          JSON.stringify(normalizeMessageParts(row.content, row.reasoning)),
          row.bytes
        );
      }
      db.exec("DROP TABLE chat_generation_streams_v2;");
    }
    db.exec("DELETE FROM chat_generation_events;");
    const update = db.prepare(
      "UPDATE chat_generations SET body_json=? WHERE id=?"
    );
    for (const row of db
      .prepare(
        "SELECT g.body_json,s.document_json FROM chat_generations g LEFT JOIN sessions s ON s.id=g.session_id"
      )
      .all()) {
      const record = JSON.parse(
        String(row.body_json)
      ) as ChatGenerationSnapshot;
      record.ownerId = crypto.randomUUID();
      if (row.document_json && record.checkpointOutputHashes) {
        const document = JSON.parse(
          String(row.document_json)
        ) as SessionDocument;
        if (
          record.nodeIds.every(
            (id) =>
              document.nodes[id] &&
              record.checkpointOutputHashes![id] &&
              matchesOutputHash(
                document.nodes[id],
                record.checkpointOutputHashes![id]
              )
          )
        ) {
          this.checkpointHashes(record, document);
        }
      }
      update.run(JSON.stringify(record), record.id);
    }
  }
  private get db() {
    return this.ports.database();
  }
  private stored(id: string): ChatGenerationSnapshot {
    identity(id);
    const row = this.db
      .prepare("SELECT body_json FROM chat_generations WHERE id=?")
      .get(id);
    if (!row)
      fail("CHAT_GENERATION_NOT_FOUND", "生成任务已失效，请重新打开会话");
    return JSON.parse(String(row.body_json));
  }
  private write(
    record: ChatGenerationSnapshot,
    event: Omit<ChatGenerationEvent, "sequence" | "at">
  ) {
    record.sequence++;
    record.updatedAt = Date.now();
    const entry: ChatGenerationEvent = {
      ...event,
      sequence: record.sequence,
      at: record.updatedAt,
    };
    this.db
      .prepare(
        "INSERT INTO chat_generations(id,session_id,status,body_json) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status,body_json=excluded.body_json"
      )
      .run(record.id, record.sessionId, record.status, JSON.stringify(record));
    this.db
      .prepare(
        "INSERT INTO chat_generation_events(run_id,sequence,body_json) VALUES(?,?,?)"
      )
      .run(record.id, entry.sequence, JSON.stringify(entry));
    // Terminal readers reconcile from the durable projection, including final transforms.
    // Only active runs need a rolling delta window.
    this.db
      .prepare(
        "DELETE FROM chat_generation_events WHERE run_id=? AND sequence<=?"
      )
      .run(
        record.id,
        terminal(record.status) ? record.sequence : record.sequence - 256
      );
    // Wakeups are hints; a reader always reconciles against its committed cursor.
    this.notifyChanged(record.id);
  }
  /** One-time repository migration; snapshots, streams and replay receipts stay intact. */
  retireTerminalEventsNow() {
    this.db.exec(
      "DELETE FROM chat_generation_events WHERE run_id IN (SELECT id FROM chat_generations WHERE status IN ('completed','cancelled','error','interrupted'))"
    );
  }
  /** Replayed acceptance is resolved before the mutable session, Agent or seed is inspected. */
  accept(
    value: ChatGenerationCommand,
    seed: ChatGenerationSeed | undefined,
    ownerId: string
  ): Promise<ChatGenerationReceipt> {
    const original = generationCommand(value);
    identity(ownerId);
    const frozen = seed ? clone(seed) : undefined;
    return this.ports.track(async () => {
      await this.ports.ready();
      // Receipt replay always compares the exact command persisted by the window.
      return this.ports.accepted(original, "chatGeneration", () => {
        if (!frozen)
          fail(
            "CHAT_GENERATION_NOT_PREPARED",
            "生成配置尚未准备完成，请重新发送"
          );
        const command = frozen.composerPosition
          ? { ...original, ...frozen.composerPosition }
          : original;
        if (frozen.subAgentOwner) {
          const row = this.db
            .prepare("SELECT body_json FROM sub_agent_tasks WHERE id=?")
            .get(frozen.subAgentOwner.taskId);
          const task = row
            ? (JSON.parse(String(row.body_json)) as {
                epoch?: string;
                snapshot: { childSessionId: string; state: string };
              })
            : undefined;
          if (
            !task ||
            task.epoch !== frozen.subAgentOwner.epoch ||
            task.snapshot.childSessionId !== command.sessionId ||
            ["completed", "failed", "cancelled", "interrupted"].includes(
              task.snapshot.state
            )
          )
            fail("SUB_AGENT_RECORD_CHANGED", "子任务已恢复或结束，请重新派发");
        }
        assertArguments(frozen.binding);
        const binding = frozen.binding;
        if (
          binding.agentId !== command.agent.id ||
          !integer(binding.agentRevision) ||
          (command.agent.expectedRevision !== undefined &&
            command.agent.expectedRevision !== binding.agentRevision)
        )
          fail(
            "CHAT_GENERATION_AGENT_CONFLICT",
            "智能体已更新，请重新发起生成"
          );
        identity(binding.agentId);
        if (
          typeof binding.profileId !== "string" ||
          !binding.profileId ||
          binding.profileId.length > 256 ||
          typeof binding.modelId !== "string" ||
          !binding.modelId ||
          binding.modelId.length > 512
        )
          fail("INVALID_CHAT_GENERATION", "生成模型绑定无效");
        identity(frozen.assistantNodeId);
        const current = this.ports.expected(
          command.sessionId,
          command.expectedSessionRevision
        );
        if (!current.document.nodes[command.targetNodeId])
          fail("SESSION_NODE_NOT_FOUND", "生成目标已删除，请重新选择消息");
        const document = normalizeDocument(frozen.session);
        const assistant = document.nodes[frozen.assistantNodeId];
        const user = frozen.userNodeId
          ? document.nodes[frozen.userNodeId]
          : undefined;
        const preparation = frozen.preparationNodeIds ?? [];
        const replySource = command.retryToolReply
          ? resolveToolReplySource(current.document.nodes, command.targetNodeId)
          : undefined;
        if (command.retryToolReply && !replySource)
          fail(
            "INVALID_CHAT_GENERATION_TARGET",
            "工具结果已变化，请重新选择回复位置"
          );
        let expectedParent =
          replySource?.nodeId ?? user?.id ?? command.targetNodeId;
        if (
          !Array.isArray(preparation) ||
          new Set(preparation).size !== preparation.length ||
          preparation.length > 256 ||
          (preparation.length && !["send", "reply"].includes(command.mode))
        )
          fail("INVALID_CHAT_GENERATION", "消息准备节点无效");
        for (const id of preparation) {
          const node = document.nodes[id];
          if (
            !node ||
            node.role !== "tool" ||
            node.parentId !== expectedParent ||
            !!current.document.nodes[id] ||
            node.metadata?.knowledgeReferenceUserMessageId !==
              (user?.id ?? command.targetNodeId)
          )
            fail("INVALID_CHAT_GENERATION", "消息准备节点与用户消息不一致");
          expectedParent = id;
        }
        if (
          command.mode === "send" &&
          (!user ||
            user.role !== "user" ||
            user.parentId !== command.targetNodeId ||
            !!current.document.nodes[user.id] ||
            assistant?.parentId !== expectedParent)
        )
          fail(
            "INVALID_CHAT_GENERATION",
            "发送消息与当前会话不一致，请重新发送"
          );
        if (
          document.id !== command.sessionId ||
          !assistant ||
          assistant.role !== "assistant" ||
          (command.mode === "send"
            ? !!current.document.nodes[assistant.id]
            : command.mode === "reply"
              ? assistant.parentId !== expectedParent ||
                !!current.document.nodes[assistant.id]
              : (command.mode === "continue" &&
                    assistant.id !== command.targetNodeId) ||
                  (command.mode === "reparse" &&
                    command.nativeReparseRequestIds?.length)
                ? !!current.document.nodes[assistant.id] ||
                  assistant.parentId !==
                    current.document.nodes[command.targetNodeId].parentId ||
                  current.document.nodes[command.targetNodeId].role !==
                    "assistant" ||
                  !equal(
                    assistant.content,
                    current.document.nodes[command.targetNodeId].content
                  )
                : assistant.id !== command.targetNodeId)
        )
          fail(
            "INVALID_CHAT_GENERATION",
            "生成消息与当前会话不一致，请重新发送"
          );
        const active = this.db
          .prepare(
            "SELECT body_json FROM chat_generations WHERE session_id=? AND status IN ('queued','running','waitingApproval') ORDER BY rowid"
          )
          .all(command.sessionId);
        const grouped =
          command.mode === "send" && frozen.queueMode === "combined"
            ? findCombinedGeneration(
                command.targetNodeId,
                frozen.queueKey,
                active.map(
                  (row) =>
                    JSON.parse(String(row.body_json)) as ChatGenerationSnapshot
                ),
                document
              )
            : undefined;
        if (grouped) {
          (user!.metadata ??= {}).inputNodeIds = [...grouped.inputNodeIds!, user!.id];
          const previousTail =
            document.nodes[grouped.assistantNodeId].parentId!;
          deleteTreeNode(document, assistant.id);
          reparentTreeNode(document, user!.id, previousTail, true);
          reparentTreeNode(
            document,
            grouped.assistantNodeId,
            expectedParent,
            true
          );
          document.history = current.document.history;
          document.historyIndex = current.document.historyIndex;
          const saved = this.putSession(
            normalizeDocument(
              grouped.deferredAssistant
                ? generationCheckpointSession(
                    document,
                    Object.keys(document.nodes).filter(
                      (id) => id !== grouped.assistantNodeId
                    )
                  )
                : document
            ),
            current.revision + 1
          );
          grouped.inputNodeIds!.push(user!.id);
          if (preparation.length) {
            grouped.preparationNodeIds = [
              ...(grouped.preparationNodeIds ?? []),
              ...preparation,
            ];
            grouped.nodeIds = [
              ...grouped.nodeIds.filter((id) => id !== grouped.assistantNodeId),
              ...preparation,
              ...(grouped.deferredAssistant ? [] : [grouped.assistantNodeId]),
            ];
            for (const id of preparation)
              this.setStream(grouped, id, document.nodes[id].content);
          }
          grouped.sessionRevision = saved.revision;
          grouped.revision++;
          this.checkpointHashes(grouped, document);
          this.write(grouped, { type: "checkpoint" });
          return {
            id: grouped.id,
            operationId: command.operationId,
            sessionId: command.sessionId,
            assistantNodeId: grouped.assistantNodeId,
            userNodeId: user!.id,
            acceptedSessionRevision: saved.revision,
            acceptedAt: Date.now(),
          };
        }
        const ancestors = new Set<string>();
        for (let node = document.nodes[assistant.id]; node?.parentId;) {
          if (ancestors.has(node.parentId))
            fail("INVALID_SESSION_TREE", "会话消息关系异常");
          ancestors.add(node.parentId);
          node = document.nodes[node.parentId];
        }
        const blockedBy: string[] = [];
        for (const row of active) {
          const run = JSON.parse(
            String(row.body_json)
          ) as ChatGenerationSnapshot;
          if (
            [
              ...run.nodeIds,
              ...(run.deferredAssistant
                ? (run.inputNodeIds ??
                  (command.mode === "send"
                    ? [run.preparationSourceId ?? run.branchAnchorId!]
                    : []))
                : []),
            ].some((id) => ancestors.has(id))
          )
            blockedBy.push(run.id);
          if (run.nodeIds.includes(assistant.id))
            fail(
              "CHAT_GENERATION_BUSY",
              "当前消息仍在生成，请等待完成或停止后重试"
            );
        }
        document.history = current.document.history;
        document.historyIndex = current.document.historyIndex;
        // A busy composer branch owns pending input, not conversation nodes. Keep
        // acceptance and the original operation receipt in the same DB transaction.
        const runs = active.map(
          (row) => JSON.parse(String(row.body_json)) as ChatGenerationSnapshot
        );
        const owner = runs.find(
          (run) =>
            run.nodeIds.includes(command.targetNodeId) ||
            (run.deferredAssistant &&
              (
                run.inputNodeIds ?? [
                  run.preparationSourceId ?? run.branchAnchorId!,
                ]
              ).includes(command.targetNodeId))
        );
        const branchAnchorId =
          owner?.branchAnchorId ??
          owner?.assistantNodeId ??
          command.targetNodeId;
        const queued =
          command.branchQueue && user
            ? runs.filter(
                (run) =>
                  run.pendingBranch &&
                  (run.branchAnchorId === branchAnchorId ||
                    this.pendingOwnsTarget(run, command.targetNodeId))
              )
            : [];
        const previous = queued[queued.length - 1];
        const stage =
          !!command.branchQueue && !!user && (!!blockedBy.length || !!previous);
        const submitted = frozen.submittedInput ?? command.input;
        const entry = user && {
          preview: submitted!.text.slice(0, 512),
          input: structuredClone(submitted!),
          user,
          tools: preparation.map((id) => document.nodes[id]),
        };
        if (
          stage &&
          previous &&
          !previous.pendingBranch!.claimed &&
          frozen.queueMode === "combined" &&
          previous.queueKey === frozen.queueKey &&
          previous.pendingBranch!.entries.length < 256
        ) {
          previous.pendingBranch!.entries.push(entry!);
          previous.inputNodeIds!.push(user!.id);
          previous.revision++;
          this.write(previous, { type: "checkpoint" });
          return {
            id: previous.id,
            operationId: command.operationId,
            sessionId: command.sessionId,
            assistantNodeId: previous.assistantNodeId,
            userNodeId: user!.id,
            acceptedSessionRevision: current.revision,
            acceptedAt: Date.now(),
          };
        }
        if (previous) {
          for (const id of [...(previous.blockedBy ?? []), previous.id])
            if (!blockedBy.includes(id)) blockedBy.push(id);
        }
        const receipt = stage
          ? { revision: current.revision }
          : this.putSession(
              frozen.deferredAssistant
                ? generationCheckpointSession(document, [
                    ...Object.keys(current.document.nodes),
                    ...preparation,
                  ])
                : document,
              current.revision + 1
            );
        const now = Date.now();
        const accepted: ChatGenerationReceipt = {
          id: crypto.randomUUID(),
          operationId: command.operationId,
          sessionId: command.sessionId,
          assistantNodeId: assistant.id,
          ...(user ? { userNodeId: user.id } : {}),
          acceptedSessionRevision: receipt.revision,
          acceptedAt: now,
        };
        const record: ChatGenerationSnapshot = {
          ...accepted,
          revision: 1,
          status: "queued",
          binding,
          sessionRevision: receipt.revision,
          ownerId,
          sequence: 0,
          updatedAt: now,
          ...(frozen.localToolLoop ? { localToolLoop: true } : {}),
          ...(frozen.deferredAssistant
            ? {
                deferredAssistant: true,
                branchAnchorId: user?.id ?? assistant.id,
                ...(user ? {} : { preparationSourceId: command.targetNodeId }),
              }
            : {}),
          ...(stage
            ? {
                branchAnchorId: previous?.branchAnchorId ?? branchAnchorId,
                pendingBranch: {
                  targetId: command.targetNodeId,
                  localHandoff:
                    owner?.localToolLoop === true ||
                    (!owner && previous?.localToolLoop === true),
                  entries: [entry!],
                  assistant,
                },
              }
            : {}),
          nodeIds: stage
            ? []
            : [
                ...preparation,
                ...(frozen.deferredAssistant ? [] : [assistant.id]),
              ],
          ...(preparation.length ? { preparationNodeIds: preparation } : {}),
          streamBytes: 0,
          ...(blockedBy.length ? { blockedBy } : {}),
          ...(blockedBy.length && frozen.autoStartQueued === false
            ? { awaitingStart: true }
            : {}),
          ...(command.delegationDepth === undefined
            ? {}
            : { delegationDepth: command.delegationDepth }),
          ...(user
            ? {
                inputNodeIds: [user.id],
                queueMode: frozen.queueMode ?? "chained",
                ...(frozen.queueKey ? { queueKey: frozen.queueKey } : {}),
              }
            : {}),
        };
        for (const id of record.nodeIds)
          this.setStream(record, id, document.nodes[id].content);
        this.checkpointHashes(record, document);
        this.write(record, { type: "status" });
        return accepted;
      });
    });
  }
  get(id: string): Promise<ChatGenerationSnapshot> {
    return this.ports.track(async () => {
      await this.ports.ready();
      return this.stored(id);
    });
  }
  /** Dependencies are recorded in acceptance order; removed runs no longer block the queue. */
  dependencies(ids: readonly string[]): Promise<ChatGenerationSnapshot[]> {
    if (!ids.length) return Promise.resolve([]);
    return this.ports.track(async () => {
      await this.ports.ready();
      const query = this.db.prepare(
        "SELECT body_json FROM chat_generations WHERE id=?"
      );
      return ids.flatMap((id) => {
        const row = query.get(id);
        return row
          ? [JSON.parse(String(row.body_json)) as ChatGenerationSnapshot]
          : [];
      });
    });
  }
  list(
    sessionId?: string,
    activeOnly = false
  ): Promise<ChatGenerationSnapshot[]> {
    if (sessionId !== undefined) identity(sessionId);
    return this.ports.track(async () => {
      await this.ports.ready();
      const live = activeOnly
        ? " WHERE status IN ('queued','running','waitingApproval')"
        : "";
      const rows = sessionId
        ? this.db
            .prepare(
              `SELECT body_json FROM chat_generations WHERE session_id=?${activeOnly ? " AND status IN ('queued','running','waitingApproval')" : ""} ORDER BY rowid`
            )
            .all(sessionId)
        : this.db
            .prepare(
              `SELECT body_json FROM chat_generations${live} ORDER BY rowid`
            )
            .all();
      return rows.map((row) => JSON.parse(String(row.body_json)));
    });
  }
  setSilent(id: string, isSilent: boolean) {
    return this.ports.track(async () => {
      await this.ports.ready();
      return this.ports.atomic(() => {
        const run = this.stored(id);
        if (terminal(run.status))
          fail("CHAT_GENERATION_FINISHED", "本次生成已结束，请查看工具结果");
        if (run.isSilent !== isSilent) {
          run.isSilent = isSilent;
          run.revision++;
          this.write(run, { type: "status" });
        }
        return run;
      });
    });
  }
  private pendingOwnsTarget(run: ChatGenerationSnapshot, target: string) {
    return (
      run.pendingBranch?.targetId === target ||
      run.blockedBy?.some((id) => {
        const dep = this.stored(id);
        return (
          (dep.assistantNodeId === run.branchAnchorId ||
            dep.branchAnchorId === run.branchAnchorId) &&
          dep.nodeIds.includes(target)
        );
      })
    );
  }
  async editPending(
    id: string,
    update: (run: ChatGenerationSnapshot) => void,
    dismissTerminal = false,
    releaseClaim = false
  ) {
    return this.ports.track(async () => {
      await this.ports.ready();
      return this.ports.atomic(() => {
        const run = this.stored(id);
        if (
          !run.pendingBranch ||
          !(
            (run.status === "queued" &&
              (!run.pendingBranch.claimed || releaseClaim)) ||
            (dismissTerminal && ["error", "interrupted"].includes(run.status))
          )
        )
          fail("CHAT_QUEUE_MOVED", "这条消息已开始处理");
        update(run);
        run.revision++;
        this.write(run, { type: "status" });
        return run;
      });
    });
  }
  /** Publish accepted inputs after dependencies settle; a reserved reply stays private during preparation. */
  async admitPending(id: string, acceptedBase: SessionDocument) {
    return this.ports.track(async () => {
      await this.ports.ready();
      return this.ports.atomic(() => {
        const run = this.stored(id),
          pending = run.pendingBranch;
        if (!pending || run.status !== "queued" || run.awaitingStart)
          fail("CHAT_QUEUE_MOVED", "待发送消息已变化");
        const { document, revision } = this.ports.latest(run.sessionId);
        let parent = pending.targetId;
        if (
          !document.nodes[parent] ||
          document.nodes[parent].isEnabled === false
        )
          fail("SESSION_NODE_NOT_FOUND", "原发送位置已删除或停用");
        for (const depId of run.blockedBy ?? []) {
          const dep = this.stored(depId);
          if (!terminal(dep.status))
            fail("CHAT_GENERATION_BUSY", "前序回复仍在生成");
          const tail = dep.nodeIds[dep.nodeIds.length - 1];
          if (
            tail &&
            document.nodes[tail] &&
            (dep.nodeIds.includes(parent) ||
              dep.branchAnchorId === run.branchAnchorId) &&
            executionNodes
              .getNodePath(document, tail)
              .some((n) => n.id === parent)
          )
            parent = tail;
        }
        const originalParent = parent;
        const insert = (node: ChatMessageNode) => {
          node.parentId = parent;
          node.childrenIds = [];
          delete node.lastSelectedChildId;
          executionNodes.addNodeToSession(document, node);
          parent = node.id;
        };
        const batch: string[] = [];
        for (const entry of pending.entries) {
          batch.push(entry.user.id);
          if (batch.length > 1) (entry.user.metadata ??= {}).inputNodeIds = [...batch];
          insert(entry.user);
          for (const tool of entry.tools) insert(tool);
        }
        insert(pending.assistant);
        followGenerationQueue(
          document,
          acceptedBase,
          run.assistantNodeId,
          (run.blockedBy ?? []).map((depId) => this.stored(depId))
        );
        if (
          document.activeLeafId === originalParent ||
          document.activeLeafId === pending.targetId
        )
          executionNodes.updateActiveLeaf(document, parent);
        pending.assistant.status = "waiting";
        if (pending.assistant.metadata)
          delete pending.assistant.metadata.isQueued;
        run.preparationNodeIds = pending.entries.flatMap((e) =>
          e.tools.map((t) => t.id)
        );
        run.nodeIds = [
          ...run.preparationNodeIds,
          ...(run.deferredAssistant ? [] : [run.assistantNodeId]),
        ];
        delete run.pendingBranch;
        for (const nodeId of run.nodeIds)
          this.setStream(run, nodeId, document.nodes[nodeId].content);
        this.checkpointHashes(run, document);
        run.sessionRevision = this.putSession(
          normalizeDocument(
            run.deferredAssistant
              ? generationCheckpointSession(
                  document,
                  Object.keys(document.nodes).filter(
                    (nodeId) => nodeId !== run.assistantNodeId
                  )
                )
              : document
          ),
          revision + 1
        ).revision;
        run.status = "running";
        run.revision++;
        this.write(run, { type: "status" });
        return { run, document };
      });
    });
  }
  private expected(id: string, revision: number, ownerId: string) {
    const record = this.stored(id);
    if (terminal(record.status))
      fail("CHAT_GENERATION_TERMINAL", "生成任务已结束，请读取最新结果");
    if (
      !integer(revision) ||
      record.revision !== revision ||
      record.ownerId !== ownerId
    )
      fail("CHAT_GENERATION_CONFLICT", "生成任务已更新，请重新读取状态");
    return record;
  }
  checkpoint(input: ChatGenerationCheckpoint): Promise<ChatGenerationSnapshot> {
    return this.commitCheckpoint(input).then((result) => result.snapshot);
  }
  /** The actor also needs the exact accepted document, before any later editor can advance it. */
  checkpointSession(input: ChatGenerationCheckpoint) {
    return this.commitCheckpoint(input);
  }
  private commitCheckpoint(
    input: ChatGenerationCheckpoint
  ): Promise<{ snapshot: ChatGenerationSnapshot; session?: SessionDocument }> {
    assertArguments(input);
    const command = clone(input);
    if (
      command.status !== undefined &&
      ![
        "running",
        "waitingApproval",
        "completed",
        "cancelled",
        "error",
        "interrupted",
      ].includes(command.status)
    )
      fail("INVALID_CHAT_GENERATION", "生成状态无效");
    if (
      command.replaceOutput !== undefined &&
      (typeof command.replaceOutput !== "boolean" ||
        !command.session ||
        !command.status ||
        !terminal(command.status))
    )
      fail("INVALID_CHAT_GENERATION", "输出替换需要最终会话检查点");
    if (
      !!command.rebaseFrom !== !!command.expectedOutput ||
      (command.rebaseFrom && !command.session)
    )
      fail("INVALID_CHAT_GENERATION", "生成协调需要完整的会话与输出基线");
    if (
      command.replaceOutputNodes &&
      (!command.session ||
        !Array.isArray(command.replaceOutputNodes) ||
        !command.replaceOutputNodes.length ||
        new Set(command.replaceOutputNodes).size !==
          command.replaceOutputNodes.length)
    )
      fail("INVALID_CHAT_GENERATION", "正文变换需要明确的生成节点");
    if (command.nodeIds && !command.session)
      fail("INVALID_CHAT_GENERATION", "新增生成节点需要会话检查点");
    if (
      command.error !== undefined &&
      (typeof command.error !== "string" || command.error.length > 4096)
    )
      fail("INVALID_CHAT_GENERATION", "生成错误摘要过长");
    return this.ports.track(async () => {
      await this.ports.ready();
      // Stream appends advance the run revision. Recheck it after reading the library,
      // so the final checkpoint can reuse the same projection without holding SQLite open.
      const final = command.status && terminal(command.status);
      const projection =
        final && command.session && this.ports.getAgent
          ? this.projection(command.id)
          : undefined;
      let author: ChatAgent | null = null;
      let libraries: ChatAgent[] = [];
      if (projection && this.ports.getAgent && command.session) {
        const run = this.expected(
          command.id,
          command.expectedRevision,
          command.ownerId
        );
        const draft = command.session;
        const refs = [
          ...projection.map(({ parts }) => getMessageText({ content: parts })),
          ...(command.nodeIds ?? run.nodeIds).map((id) =>
            draft.nodes[id] ? getMessageText(draft.nodes[id]) : ""
          ),
        ].flatMap((text) => text.match(messageAssetPattern) ?? []);
        if (refs.length)
          author = await this.ports.getAgent(run.binding.agentId);
        if (author?.assetLibraries?.length)
          libraries = await loadAssetLibraries(
            author,
            (id) => this.ports.getAgent!(id),
            refs
          );
      }
      return this.ports.atomic(() => {
        const record = this.expected(
          command.id,
          command.expectedRevision,
          command.ownerId
        );
        if (command.expectedSessionRevision !== record.sessionRevision)
          fail(
            "SESSION_REVISION_CONFLICT",
            "会话版本已变化，请先协调生成与编辑结果"
          );
        const current = command.rebaseFrom
          ? this.ports.latest(record.sessionId)
          : this.ports.expected(
              record.sessionId,
              command.expectedSessionRevision
            );
        let acceptedSession: SessionDocument | undefined;
        if (command.status && terminal(command.status) && !command.session)
          fail("INVALID_CHAT_GENERATION", "结束生成需要保存最终会话检查点");
        if (command.status === "completed" && record.status === "queued")
          fail("INVALID_CHAT_GENERATION", "请先启动生成任务");
        if (command.session) {
          if (
            command.expectedOutput &&
            (Object.keys(command.expectedOutput).length !==
              record.nodeIds.length ||
              record.nodeIds.some((id) => !command.expectedOutput![id]))
          )
            fail("INVALID_CHAT_GENERATION", "生成输出协调基线不完整");
          let document = command.rebaseFrom
            ? mergeGenerationSession(
                command.rebaseFrom,
                command.session,
                current.document,
                command.expectedOutput!
              )
            : normalizeDocument(command.session);
          if (document.id !== record.sessionId)
            fail("INVALID_CHAT_GENERATION", "生成检查点所属会话无效");
          const ids = command.nodeIds ?? record.nodeIds;
          if (
            !Array.isArray(ids) ||
            (!ids.length && !record.deferredAssistant) ||
            ids.length > 4096 ||
            record.nodeIds.some((id) => !ids.includes(id)) ||
            (!ids.includes(record.assistantNodeId) &&
              !record.deferredAssistant) ||
            new Set(ids).size !== ids.length ||
            ids.some(
              (id) =>
                !document.nodes[id] ||
                !["assistant", "tool"].includes(document.nodes[id].role)
            )
          )
            fail("INVALID_CHAT_GENERATION", "生成节点检查点不完整");
          if (command.replaceOutputNodes?.some((id) => !ids.includes(id)))
            fail("INVALID_CHAT_GENERATION", "正文变换超出本次生成节点");
          const streams = new Map(
            (projection ?? this.projection(record.id)).map((entry) => [
              entry.nodeId,
              entry,
            ])
          );
          for (const id of ids) {
            const node = document.nodes[id];
            const stream = streams.get(id);
            if (
              stream &&
              !command.replaceOutput &&
              !command.replaceOutputNodes?.includes(id)
            ) {
              node.content = mergeStreamParts(node.content, stream.parts);
            }
            if (final && (author || node.metadata?.assetBindings))
              bindMessageAssets(node, author, undefined, libraries);
            this.setStream(record, id, node.content);
          }
          record.nodeIds = [...ids];
          if (ids.includes(record.assistantNodeId)) {
            delete record.deferredAssistant;
            delete record.preparationSourceId;
          }
          document.history = current.document.history;
          document.historyIndex = current.document.historyIndex;
          if (command.status && terminal(command.status))
            resetTreeHistory(document);
          document = normalizeDocument(document);
          record.sessionRevision = this.putSession(
            document,
            current.revision + 1
          ).revision;
          this.checkpointHashes(record, document);
          acceptedSession = document;
        } else record.sessionRevision = current.revision;
        if (command.status) {
          record.status = command.status;
          if (terminal(command.status)) delete record.awaitingStart;
        }
        if (command.error !== undefined) record.error = command.error;
        record.revision++;
        this.write(record, {
          type: command.session ? "checkpoint" : "status",
          ...(command.replaceOutput || command.replaceOutputNodes?.length
            ? { refreshOutput: true }
            : {}),
        });
        return {
          snapshot: clone(record),
          ...(acceptedSession ? { session: clone(acceptedSession) } : {}),
        };
      });
    });
  }
  /** Fold durable deltas without publishing a new session or invalidating readers' cursors. */
  compactStreams(id: string, revision: number, ownerId: string): Promise<void> {
    return this.ports.track(async () => {
      await this.ports.ready();
      this.ports.atomic(() => {
        const record = this.expected(id, revision, ownerId);
        const streams = this.db
          .prepare(
            `SELECT node_id,parts_json FROM chat_generation_streams s
             WHERE run_id=? AND EXISTS (
               SELECT 1 FROM chat_generation_stream_chunks c
               WHERE c.run_id=s.run_id AND c.node_id=s.node_id
             )`
          )
          .all(id);
        for (const row of streams) {
          const nodeId = String(row.node_id);
          this.setStream(
            record,
            nodeId,
            this.materializeParts(id, nodeId, String(row.parts_json))
          );
        }
      });
    });
  }
  append(input: {
    id: string;
    expectedRevision: number;
    ownerId: string;
    nodeId: string;
    update: ChatGenerationPartUpdate;
  }): Promise<ChatGenerationSnapshot> {
    assertArguments(input);
    const { update, ...command } = clone(input);
    if (
      !update ||
      !(
        update.type === "part-start" ||
        update.type === "part-end" ||
        update.type === "part-delta"
      ) ||
      (update.type === "part-start"
        ? !integer(update.index, 0) || !validPart(update.part)
        : typeof update.partId !== "string" ||
          !update.partId ||
          (update.type === "part-delta" &&
            (!integer(update.offset, 0) ||
              typeof update.delta !== "string" ||
              !update.delta ||
              Buffer.byteLength(update.delta) > 32768)))
    )
      fail("INVALID_CHAT_GENERATION", "生成增量无效或过大");
    return this.ports.track(async () => {
      await this.ports.ready();
      return this.ports.atomic(() => {
        const record = this.expected(
          command.id,
          command.expectedRevision,
          command.ownerId
        );
        if (!record.nodeIds.includes(command.nodeId))
          fail("INVALID_CHAT_GENERATION", "生成节点尚未接受，请先保存检查点");
        if (record.status !== "running")
          fail("INVALID_CHAT_GENERATION", "当前生成状态无法接收流式输出");
        if (update.type === "part-delta") {
          let position = this.db
            .prepare(
              "SELECT text_length,tail_code FROM chat_generation_stream_offsets WHERE run_id=? AND node_id=? AND part_id=?"
            )
            .get(record.id, command.nodeId, update.partId);
          if (!position) {
            // Existing databases acquire the small offset rows lazily on their first append.
            const base = this.db
              .prepare(
                "SELECT parts_json FROM chat_generation_streams WHERE run_id=? AND node_id=?"
              )
              .get(record.id, command.nodeId);
            if (base)
              this.resetOffsets(
                record.id,
                command.nodeId,
                this.materializeParts(
                  record.id,
                  command.nodeId,
                  String(base.parts_json)
                )
              );
            position = this.db
              .prepare(
                "SELECT text_length,tail_code FROM chat_generation_stream_offsets WHERE run_id=? AND node_id=? AND part_id=?"
              )
              .get(record.id, command.nodeId, update.partId);
          }
          if (!position || Number(position.text_length) !== update.offset)
            fail(
              "CHAT_GENERATION_OFFSET_CONFLICT",
              "生成增量位置已变化，请重新读取结果"
            );
          const tail = Number(position.tail_code),
            first = update.delta.charCodeAt(0);
          const joinedSurrogate =
            tail >= 0xd800 &&
            tail <= 0xdbff &&
            first >= 0xdc00 &&
            first <= 0xdfff;
          const bytes =
            Buffer.byteLength(update.delta) - (joinedSurrogate ? 2 : 0);
          record.streamBytes += bytes;
          if (record.streamBytes > 64 * 1024 * 1024)
            fail(
              "CHAT_GENERATION_OUTPUT_LIMIT",
              "本次生成内容过大，请减少输出长度后重试"
            );
          this.db
            .prepare(
              "INSERT INTO chat_generation_stream_chunks(run_id,node_id,part_id,end_offset,delta_json) VALUES(?,?,?,?,?)"
            )
            .run(
              record.id,
              command.nodeId,
              update.partId,
              update.offset + update.delta.length,
              JSON.stringify(update.delta)
            );
          this.db
            .prepare(
              "UPDATE chat_generation_stream_offsets SET text_length=?,tail_code=? WHERE run_id=? AND node_id=? AND part_id=?"
            )
            .run(
              update.offset + update.delta.length,
              update.delta.charCodeAt(update.delta.length - 1),
              record.id,
              command.nodeId,
              update.partId
            );
          this.db
            .prepare(
              "UPDATE chat_generation_streams SET bytes=bytes+? WHERE run_id=? AND node_id=?"
            )
            .run(bytes, record.id, command.nodeId);
          record.revision++;
          this.write(record, { ...update, nodeId: command.nodeId });
          return clone(record);
        }
        const stream = this.db
          .prepare(
            "SELECT parts_json,active_json FROM chat_generation_streams WHERE run_id=? AND node_id=?"
          )
          .get(record.id, command.nodeId);
        if (!stream)
          fail(
            "CHAT_GENERATION_OFFSET_CONFLICT",
            "生成增量位置已变化，请重新读取结果"
          );
        const parts = this.materializeParts(
          record.id,
          command.nodeId,
          String(stream.parts_json)
        );
        const active = new Set<string>(JSON.parse(String(stream.active_json)));
        if (update.type === "part-start") {
          if (
            update.index > parts.length ||
            parts.some((part) => part.id === update.part.id)
          )
            fail(
              "CHAT_GENERATION_OFFSET_CONFLICT",
              "生成内容块位置已变化，请重新读取结果"
            );
          parts.splice(update.index, 0, update.part);
          active.add(update.part.id);
        } else {
          const part = parts.find((item) => item.id === update.partId);
          if (!part)
            fail(
              "CHAT_GENERATION_OFFSET_CONFLICT",
              "生成增量位置已变化，请重新读取结果"
            );
          active.delete(update.partId);
        }
        if (update.type !== "part-end")
          this.setStream(record, command.nodeId, parts);
        this.db
          .prepare(
            "UPDATE chat_generation_streams SET active_json=? WHERE run_id=? AND node_id=?"
          )
          .run(JSON.stringify([...active]), record.id, command.nodeId);
        record.revision++;
        this.write(record, { ...update, nodeId: command.nodeId });
        return clone(record);
      });
    });
  }
  read(id: string, cursor?: ChatGenerationCursor): Promise<ChatGenerationRead> {
    if (cursor) {
      assertArguments(cursor);
      if (!integer(cursor.sequence, 0) || typeof cursor.ownerId !== "string")
        fail("INVALID_CHAT_GENERATION", "生成观察位置无效");
    }
    return this.ports.track(async () => {
      await this.ports.ready();
      return this.ports.atomic(() => {
        const snapshot = this.stored(id);
        const first = Number(
          this.db
            .prepare(
              "SELECT min(sequence) AS first FROM chat_generation_events WHERE run_id=?"
            )
            .get(id)?.first ?? snapshot.sequence + 1
        );
        let reconcile =
          !cursor ||
          cursor.ownerId !== snapshot.ownerId ||
          cursor.sequence < first - 1 ||
          cursor.sequence > snapshot.sequence;
        const rows = reconcile
          ? []
          : this.db
              .prepare(
                "SELECT body_json FROM chat_generation_events WHERE run_id=? AND sequence>? ORDER BY sequence LIMIT 128"
              )
              .all(id, cursor!.sequence);
        let events = rows.map(
          (row) => JSON.parse(String(row.body_json)) as ChatGenerationEvent
        );
        if (events.some((event) => event.refreshOutput)) {
          reconcile = true;
          events = [];
        }
        const sequence = reconcile
          ? snapshot.sequence
          : (events[events.length - 1]?.sequence ?? cursor!.sequence);
        return {
          snapshot,
          events,
          cursor: { ownerId: snapshot.ownerId, sequence },
          reconcile,
          hasMore: sequence < snapshot.sequence,
          ...(reconcile ? { projection: this.projection(id) } : {}),
        };
      });
    });
  }
  private settle(
    record: ChatGenerationSnapshot,
    status: "cancelled" | "interrupted" | "error",
    reason: string,
    materialize: boolean
  ) {
    // A terminal run retains one compact projection instead of token-sized rows.
    const streams = this.projection(record.id);
    for (const stream of streams)
      this.setStream(record, stream.nodeId, stream.parts);
    if (materialize && !record.pendingBranch) {
      try {
        const current = record.checkpointOutputHashes
          ? this.ports.latest(record.sessionId)
          : this.ports.expected(record.sessionId, record.sessionRevision);
        if (
          record.checkpointOutputHashes &&
          record.nodeIds.some((id) => {
            const node = current.document.nodes[id],
              expected = record.checkpointOutputHashes![id];
            return !node || !expected || !matchesOutputHash(node, expected);
          })
        )
          fail(
            "SESSION_REVISION_CONFLICT",
            "生成消息已被编辑，保留已接受的会话内容"
          );
        for (const stream of streams) {
          const node = current.document.nodes[stream.nodeId];
          if (!node) continue;
          node.content = stream.parts;
          node.metadata ??= {};
          settleGenerationToolCalls(
            node,
            status,
            reason,
            node.parentId ? current.document.nodes[node.parentId] : undefined
          );
          if (
            node.status === "waiting" ||
            node.status === "generating" ||
            node.status === "queued"
          ) {
            node.status = "error";
            delete node.metadata.isQueued;
            node.metadata.error = reason;
          }
        }
        resetTreeHistory(current.document);
        this.checkpointHashes(record, current.document);
        record.sessionRevision = this.putSession(
          normalizeDocument(current.document),
          current.revision + 1
        ).revision;
      } catch (error) {
        if (
          !(error instanceof Error) ||
          !("code" in error) ||
          !["SESSION_NOT_FOUND", "SESSION_REVISION_CONFLICT"].includes(
            String(error.code)
          )
        )
          throw error;
        // Later accepted user edits stay authoritative. The run projection retains its output.
      }
    }
    record.status = status;
    if (status === "cancelled") delete record.pendingBranch;
    delete record.awaitingStart;
    record.error = reason;
    record.revision++;
    this.write(record, { type: "status" });
  }
  /** Preserve the run projection when a lane cannot safely merge into an edited/deleted tree. */
  seal(
    id: string,
    ownerId: string,
    status: "error" | "cancelled" | "interrupted",
    reason: string
  ): Promise<ChatGenerationSnapshot> {
    identity(id);
    identity(ownerId);
    if (
      !["error", "cancelled", "interrupted"].includes(status) ||
      typeof reason !== "string" ||
      reason.length > 4096
    )
      fail("INVALID_CHAT_GENERATION", "生成结束状态无效");
    return this.ports.track(async () => {
      await this.ports.ready();
      return this.ports.atomic(() => {
        const record = this.stored(id);
        if (!terminal(record.status)) {
          if (record.ownerId !== ownerId)
            fail("CHAT_GENERATION_CONFLICT", "生成任务所属后台已变化");
          this.settle(record, status, reason, false);
        }
        return clone(record);
      });
    });
  }
  start(id: string): Promise<ChatGenerationSnapshot> {
    return this.ports.track(async () => {
      await this.ports.ready();
      return this.ports.atomic(() => {
        const record = this.stored(id);
        if (record.status === "queued" && record.awaitingStart) {
          delete record.awaitingStart;
          if (record.pendingBranch) delete record.pendingBranch.stopUnconfirmed;
          record.revision++;
          this.write(record, { type: "status" });
        }
        return clone(record);
      });
    });
  }
  cancel(id: string): Promise<ChatGenerationSnapshot> {
    return this.ports.track(async () => {
      await this.ports.ready();
      return this.ports.atomic(() => {
        const record = this.stored(id);
        if (!terminal(record.status))
          this.settle(record, "cancelled", "已取消", true);
        return clone(record);
      });
    });
  }
  /** Called inside the session delete/restore transaction; existing receipts stay usable. */
  interruptSessionNow(sessionId: string, reason: string, ownerId?: string) {
    const rows = this.db
      .prepare(
        "SELECT body_json FROM chat_generations WHERE session_id=? AND status IN ('queued','running','waitingApproval')"
      )
      .all(sessionId);
    for (const row of rows) {
      const record = JSON.parse(
        String(row.body_json)
      ) as ChatGenerationSnapshot;
      if (ownerId) record.ownerId = ownerId;
      this.settle(record, "interrupted", reason, !!ownerId);
    }
  }
  recover(ownerId = this.ownerId): Promise<number> {
    identity(ownerId);
    return this.ports.track(async () => {
      await this.ports.ready();
      return this.ports.atomic(() => {
        const rows = this.db
          .prepare(
            "SELECT DISTINCT session_id FROM chat_generations WHERE status IN ('queued','running','waitingApproval')"
          )
          .all();
        let count = 0;
        for (const row of rows) {
          const active = this.db
            .prepare(
              "SELECT count(*) AS count FROM chat_generations WHERE session_id=? AND status IN ('queued','running','waitingApproval')"
            )
            .get(row.session_id)!;
          count += Number(active.count);
          this.interruptSessionNow(
            String(row.session_id),
            "后台已重启，本次生成已中断",
            ownerId
          );
        }
        return count;
      });
    });
  }
  /** Restore advances epochs and versions; only imported session content can receive archived runs. */
  importFromArchiveNow(
    imported: Map<string, { sourceRevision: number; revision: number }>,
    replaceAll = false
  ) {
    const affected = replaceAll
      ? this.db
          .prepare(
            "SELECT DISTINCT session_id FROM chat_generations WHERE status IN ('queued','running','waitingApproval')"
          )
          .all()
          .map((row) => String(row.session_id))
      : [...imported.keys()];
    for (const id of affected)
      this.interruptSessionNow(id, "会话数据已恢复，本次生成已中断");
    const exists = this.db
      .prepare(
        "SELECT name FROM restored.sqlite_master WHERE type='table' AND name='chat_generations'"
      )
      .get();
    const skippedOperations = new Set<string>();
    if (!exists) return skippedOperations;
    const hasStreams = this.db
      .prepare(
        "SELECT name FROM restored.sqlite_master WHERE type='table' AND name='chat_generation_streams'"
      )
      .get();
    const orderedStreams =
      hasStreams &&
      this.db
        .prepare("PRAGMA restored.table_info(chat_generation_streams)")
        .all()
        .some((column) => column.name === "parts_json");
    const hasChunks = !!this.db
      .prepare(
        "SELECT name FROM restored.sqlite_master WHERE type='table' AND name='chat_generation_stream_chunks'"
      )
      .get();
    for (const row of this.db
      .prepare(
        "SELECT id,session_id,status,body_json FROM restored.chat_generations"
      )
      .all()) {
      const record = JSON.parse(
        String(row.body_json)
      ) as ChatGenerationSnapshot;
      this.validateArchiveRecord(record, row);
      const version = imported.get(record.sessionId);
      if (!version) {
        skippedOperations.add(record.operationId);
        continue;
      }
      const local = this.db
        .prepare("SELECT body_json FROM chat_generations WHERE id=?")
        .get(record.id);
      const previous = local
        ? (JSON.parse(String(local.body_json)) as ChatGenerationSnapshot)
        : undefined;
      if (
        previous &&
        (previous.sessionId !== record.sessionId ||
          previous.operationId !== record.operationId ||
          previous.assistantNodeId !== record.assistantNodeId ||
          previous.acceptedSessionRevision !== record.acceptedSessionRevision ||
          previous.acceptedAt !== record.acceptedAt)
      )
        fail("INVALID_SESSION_ARCHIVE", "生成记录标识冲突");
      record.revision = Math.max(record.revision, previous?.revision ?? 0);
      record.sequence = Math.max(record.sequence, previous?.sequence ?? 0);
      // Restored historical records get their own epoch, including same-process restores.
      record.ownerId = crypto.randomUUID();
      const expectedBytes = record.streamBytes;
      record.streamBytes = 0;
      this.db
        .prepare("DELETE FROM chat_generation_stream_chunks WHERE run_id=?")
        .run(record.id);
      this.db
        .prepare("DELETE FROM chat_generation_stream_offsets WHERE run_id=?")
        .run(record.id);
      this.db
        .prepare("DELETE FROM chat_generation_streams WHERE run_id=?")
        .run(record.id);
      this.db
        .prepare("DELETE FROM chat_generation_events WHERE run_id=?")
        .run(record.id);
      if (!hasStreams) fail("INVALID_SESSION_ARCHIVE", "生成输出备份缺失");
      const streams = this.db
        .prepare(
          orderedStreams
            ? "SELECT node_id,parts_json FROM restored.chat_generation_streams WHERE run_id=?"
            : "SELECT node_id,content,reasoning FROM restored.chat_generation_streams WHERE run_id=?"
        )
        .all(record.id);
      if (
        streams.length !== record.nodeIds.length ||
        new Set(streams.map((s) => s.node_id)).size !== streams.length
      )
        fail("INVALID_SESSION_ARCHIVE", "生成输出备份不完整");
      for (const stream of streams) {
        identity(stream.node_id);
        if (!record.nodeIds.includes(String(stream.node_id)))
          fail("INVALID_SESSION_ARCHIVE", "生成输出备份无效");
        let parts: MessagePart[];
        try {
          parts = orderedStreams
            ? hasChunks
              ? this.materializeParts(
                  record.id,
                  String(stream.node_id),
                  String(stream.parts_json),
                  "restored"
                )
              : normalizeMessageParts(JSON.parse(String(stream.parts_json)))
            : normalizeMessageParts(stream.content, stream.reasoning);
        } catch {
          fail("INVALID_SESSION_ARCHIVE", "生成输出备份无效");
        }
        this.setStream(record, String(stream.node_id), parts);
      }
      if (record.streamBytes !== expectedBytes)
        fail("INVALID_SESSION_ARCHIVE", "生成输出备份大小不一致");
      if (!terminal(record.status)) {
        // Materialize only if the archive's session was still at this run's baseline.
        if (
          record.sessionRevision === version.sourceRevision ||
          record.checkpointOutputHashes
        ) {
          record.sessionRevision = version.revision;
          this.settle(
            record,
            "interrupted",
            "会话数据已恢复，本次生成已中断",
            true
          );
          // Multiple historical runs can share a session; carry the new version forward.
          version.revision = record.sessionRevision;
          version.sourceRevision = -1;
          continue;
        }
        record.status = "interrupted";
        record.error = "会话数据已恢复，本次生成已中断";
      }
      record.sessionRevision = version.revision;
      record.revision++;
      this.write(record, { type: "status" });
    }
    return skippedOperations;
  }
  private validateArchiveRecord(
    record: ChatGenerationSnapshot,
    row: Record<string, unknown>
  ) {
    assertArguments(record);
    assertJson(record);
    identity(record.id);
    identity(record.sessionId);
    identity(record.assistantNodeId);
    identity(record.ownerId);
    assertArguments(record.binding);
    identity(record.binding.agentId);
    if (
      record.id !== row.id ||
      record.sessionId !== row.session_id ||
      record.status !== row.status ||
      typeof record.operationId !== "string" ||
      !record.operationId ||
      record.operationId.length > 128 ||
      !integer(record.revision) ||
      !integer(record.sequence) ||
      !integer(record.streamBytes, 0) ||
      record.streamBytes > 64 * 1024 * 1024 ||
      !integer(record.sessionRevision) ||
      !integer(record.acceptedSessionRevision) ||
      !integer(record.acceptedAt, 0) ||
      !integer(record.updatedAt, 0) ||
      !integer(record.binding.agentRevision) ||
      typeof record.binding.profileId !== "string" ||
      !record.binding.profileId ||
      record.binding.profileId.length > 256 ||
      typeof record.binding.modelId !== "string" ||
      !record.binding.modelId ||
      record.binding.modelId.length > 512 ||
      !Array.isArray(record.nodeIds) ||
      (record.deferredAssistant !== undefined &&
        typeof record.deferredAssistant !== "boolean") ||
      (!record.nodeIds.length && !record.branchAnchorId) ||
      record.nodeIds.length > 4096 ||
      new Set(record.nodeIds).size !== record.nodeIds.length ||
      (record.nodeIds.length > 0 &&
        !record.nodeIds.includes(record.assistantNodeId) &&
        !record.deferredAssistant) ||
      ![
        "queued",
        "running",
        "waitingApproval",
        "completed",
        "cancelled",
        "error",
        "interrupted",
      ].includes(record.status) ||
      (record.error !== undefined &&
        (typeof record.error !== "string" || record.error.length > 4096))
    )
      fail("INVALID_SESSION_ARCHIVE", "生成记录备份无效");
    if (record.branchAnchorId !== undefined) identity(record.branchAnchorId);
    if (record.preparationSourceId !== undefined)
      identity(record.preparationSourceId);
    const pending = record.pendingBranch;
    if (pending) {
      if (
        !record.branchAnchorId ||
        record.nodeIds.length ||
        !["queued", "interrupted", "error"].includes(record.status) ||
        !Array.isArray(pending.entries) ||
        !pending.entries.length ||
        pending.entries.length > 256 ||
        pending.assistant?.id !== record.assistantNodeId ||
        pending.assistant.role !== "assistant" ||
        typeof pending.localHandoff !== "boolean"
      )
        fail("INVALID_SESSION_ARCHIVE", "待发送记录无效");
      identity(pending.targetId);
      for (const entry of pending.entries) {
        if (
          entry?.user?.role !== "user" ||
          typeof entry.preview !== "string" ||
          !Array.isArray(entry.tools) ||
          !Array.isArray(entry.user.content) ||
          !entry.tools.every((node) => node?.role === "tool")
        )
          fail("INVALID_SESSION_ARCHIVE", "待发送内容无效");
        identity(entry.user.id);
      }
    }
    record.nodeIds.forEach(identity);
    if (record.checkpointOutputHashes !== undefined) {
      assertArguments(record.checkpointOutputHashes);
      if (
        Object.keys(record.checkpointOutputHashes).length !==
          record.nodeIds.length ||
        record.nodeIds.some((id) => {
          const output = record.checkpointOutputHashes![id];
          return (
            !Object.prototype.hasOwnProperty.call(
              record.checkpointOutputHashes!,
              id
            ) ||
            !output ||
            !/^[a-f0-9]{64}$/.test(output.contentHash) ||
            !/^[a-f0-9]{64}$/.test(
              output.replayHash ?? output.reasoningHash ?? ""
            )
          );
        })
      )
        fail("INVALID_SESSION_ARCHIVE", "生成节点恢复指纹无效");
    }
  }
}
