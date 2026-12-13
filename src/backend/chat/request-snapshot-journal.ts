// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  makeTrajectoryEntry,
  trajectoryBaseline,
  type TrajectoryAnchor,
} from "../../shared/chat/contextTrajectory";
import {
  migrateSnapshotRows,
  replaceSnapshotRows,
  writeSnapshotAttempt,
} from "./request-snapshot-rows";
import type { SessionDocument } from "../../shared/runtime/sessions";
import type { SessionDatabase } from "./database";
import type {
  SnapshotEpoch,
  SnapshotMessageItem,
  ChatRequestAttemptSnapshot,
  SessionRequestSnapshotFile,
} from "../../shared/chat/types/requestSnapshot";
import {
  boundAttempt,
  SNAPSHOT_LIMITS,
  snapshotBytes,
} from "./execution/request-snapshot-repository";
import { assertArguments, assertJson } from "../tools/types";
import { fail, identity, fingerprint } from "./document";

export interface RequestSnapshotJournalPorts {
  ready(): Promise<void>;
  database(): SessionDatabase;
  atomic<T>(action: () => T): T;
  track<T>(action: () => Promise<T>): Promise<T>;
  accepted<T>(
    command: { id: string; operationId: string },
    kind: string,
    action: () => T
  ): T;
  exists(id: string): boolean;
  read(
    id: string,
    headerOnly?: boolean
  ): Promise<SessionRequestSnapshotFile | null>;
}
const stringList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");
function validMessage(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const message = value as SnapshotMessageItem;
  return (
    stringList(message.sourceKeys) &&
    Array.isArray(message.parts) &&
    message.parts.every(
      (part) =>
        part &&
        typeof part === "object" &&
        typeof part.kind === "string" &&
        typeof part.contentHash === "string" &&
        stringList(part.sourceKeys) &&
        (part.textPreview === undefined || typeof part.textPreview === "string")
    )
  );
}
const PREFIX = "requestSnapshotEpoch:";
/** The persisted epoch belongs to the backend, shared by every capture and renderer. */
export class RequestSnapshotJournal {
  private readonly queues = new Map<string, Promise<unknown>>();
  private readonly ownerId = crypto.randomUUID();
  private readonly indices = new Map<
    string,
    { epoch: string; requests: Map<string, number> }
  >();
  constructor(private readonly ports: RequestSnapshotJournalPorts) {}
  private serial<T>(id: string, action: () => Promise<T>): Promise<T> {
    return this.ports.track(() => {
      const next = (this.queues.get(id) ?? Promise.resolve())
        .catch(() => {})
        .then(action);
      this.queues.set(id, next);
      void next
        .finally(() => {
          if (this.queues.get(id) === next) this.queues.delete(id);
        })
        .catch(() => {});
      return next;
    });
  }
  private get db() {
    return this.ports.database();
  }
  private exists(id: string) {
    if (!this.ports.exists(id))
      fail("SESSION_NOT_FOUND", "会话已删除或尚未保存");
  }
  private state(id: string): string {
    const row = this.db
      .prepare("SELECT value_json FROM metadata WHERE id=?")
      .get(PREFIX + id);
    const stored = row ? JSON.parse(String(row.value_json)) : undefined;
    if (stored?.ownerId === this.ownerId && typeof stored.epoch === "string")
      return stored.epoch;
    return this.invalidateNow(id);
  }
  /** Used inside the session delete/restore transaction, also covering old recorders. */
  invalidateNow(id: string): string {
    const epoch = crypto.randomUUID();
    this.db
      .prepare(
        "INSERT INTO metadata(id,value_json) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET value_json=excluded.value_json"
      )
      .run(PREFIX + id, JSON.stringify({ ownerId: this.ownerId, epoch }));
    this.indices.delete(id);
    return epoch;
  }
  invalidateAllNow() {
    for (const row of this.db.prepare("SELECT id FROM sessions").all())
      this.invalidateNow(String(row.id));
  }
  prepare(id: string): Promise<string> {
    identity(id);
    return this.serial(id, async () => {
      await this.ports.ready();
      await this.ports.read(id, true); // Import an existing legacy file before the first capture.
      return this.ports.atomic(() => {
        this.exists(id);
        return this.state(id);
      });
    });
  }
  private epoch(value: unknown): asserts value is string {
    if (typeof value !== "string" || !/^[a-f0-9-]{36}$/.test(value))
      fail("INVALID_REQUEST_SNAPSHOTS", "请求记录代次无效，请重新发起请求");
  }
  private requestId(value: unknown): asserts value is string {
    if (typeof value !== "string" || !value || value.length > 256)
      fail("INVALID_REQUEST_SNAPSHOTS", "请求记录标识无效");
  }
  readAttempt(
    id: string,
    attemptId: string
  ): Promise<ChatRequestAttemptSnapshot | null> {
    identity(id);
    this.requestId(attemptId);
    return this.ports.track(async () => {
      await this.ports.ready();
      if (!this.ports.exists(id)) return null;
      return this.readAttemptNow(id, attemptId);
    });
  }
  private readAttemptNow(
    id: string,
    attemptId: string
  ): ChatRequestAttemptSnapshot | null {
    const row = this.db
      .prepare(
        "SELECT body_json FROM request_snapshot_attempts WHERE session_id=? AND attempt_id=?"
      )
      .get(id, attemptId);
    return row ? JSON.parse(String(row.body_json)) : null;
  }
  reserve(
    id: string,
    requestId: string,
    epoch: SnapshotEpoch
  ): Promise<number> {
    identity(id);
    this.requestId(requestId);
    this.epoch(epoch);
    return this.serial(id, async () => {
      await this.ports.ready();
      return this.ports.atomic(() => {
        this.exists(id);
        if (this.state(id) !== epoch) return 1;
        let state = this.indices.get(id);
        if (state?.epoch !== epoch) {
          state = { epoch, requests: new Map() };
          // A restored process can resume a request whose heavy snapshots have been evicted.
          for (const row of this.db
            .prepare(
              "SELECT json_extract(value, '$.requestId') AS request, max(json_extract(value, '$.attemptIndex')) AS idx FROM sessions, json_each(document_json, '$.contextTrajectory') WHERE sessions.id=? GROUP BY request"
            )
            .all(id))
            state.requests.set(String(row.request), Number(row.idx));
          this.indices.set(id, state);
        }
        migrateSnapshotRows(this.db, id);
        const persisted = Number(
          this.db
            .prepare(
              "SELECT COALESCE(MAX(attempt_index),0) AS idx FROM request_snapshot_attempts WHERE session_id=? AND request_id=?"
            )
            .get(id, requestId)!.idx
        );
        const next =
          Math.max(persisted, state.requests.get(requestId) ?? 0) + 1;
        state.requests.set(requestId, next);
        return next;
      });
    });
  }
  save(
    attempt: ChatRequestAttemptSnapshot,
    epoch: SnapshotEpoch
  ): Promise<void> {
    assertArguments(JSON.parse(JSON.stringify(attempt)));
    this.epoch(epoch);
    identity(attempt.sessionId);
    this.requestId(attempt.requestId);
    this.requestId(attempt.attemptId);
    if (
      !Number.isSafeInteger(attempt.attemptIndex) ||
      attempt.attemptIndex < 1 ||
      !Number.isFinite(attempt.startedAt) ||
      !["completed", "error", "aborted"].includes(attempt.status) ||
      !Array.isArray(attempt.messages) ||
      !Array.isArray(attempt.sources) ||
      !stringList(attempt.assistantNodeIds) ||
      !attempt.messages.every(
        (message) => typeof message?.role === "string" && validMessage(message)
      ) ||
      (attempt.topLevelSystem !== undefined &&
        !validMessage(attempt.topLevelSystem)) ||
      !attempt.sources.every(
        (source) =>
          source &&
          typeof source.sourceKey === "string" &&
          typeof source.contentHash === "string" &&
          (source.executedMacros === undefined ||
            Array.isArray(source.executedMacros))
      ) ||
      !["complete", "partial", "summaryOnly"].includes(
        attempt.captureQuality
      ) ||
      !["missing", "partial", "reported"].includes(
        attempt.providerUsageStatus
      ) ||
      !attempt.route ||
      typeof attempt.route !== "object" ||
      ![
        "logicalProfileId",
        "logicalModelId",
        "actualProfileId",
        "actualModelId",
        "providerType",
      ].every(
        (key) =>
          typeof attempt.route[key as keyof typeof attempt.route] === "string"
      )
    )
      fail("INVALID_REQUEST_SNAPSHOTS", "请求记录格式无效");
    const frozen = boundAttempt(attempt);
    assertJson(frozen);
    if (snapshotBytes(frozen) > SNAPSHOT_LIMITS.attemptBytes)
      fail("INVALID_REQUEST_SNAPSHOTS", "单次请求记录过大");
    return this.serial(frozen.sessionId, async () => {
      await this.ports.ready();
      return this.ports.atomic(() => {
        this.exists(frozen.sessionId);
        if (this.state(frozen.sessionId) !== epoch) return;
        migrateSnapshotRows(this.db, frozen.sessionId);
        const existing = this.readAttemptNow(
          frozen.sessionId,
          frozen.attemptId
        );
        if (existing) {
          if (
            existing.requestId !== frozen.requestId ||
            existing.attemptIndex !== frozen.attemptIndex
          )
            fail(
              "REQUEST_SNAPSHOT_ATTEMPT_CONFLICT",
              "请求记录标识已用于其他请求"
            );
          if (fingerprint(existing) === fingerprint(frozen)) return;
        }
        const row = this.db
          .prepare("SELECT document_json FROM sessions WHERE id=?")
          .get(frozen.sessionId)!;
        const document = JSON.parse(
          String(row.document_json)
        ) as SessionDocument;
        const entries = document.contextTrajectory ?? [];
        const anchors = this.db
          .prepare(
            "SELECT anchor_json FROM request_snapshot_attempts WHERE session_id=?"
          )
          .all(frozen.sessionId)
          .map((r) => JSON.parse(String(r.anchor_json)) as TrajectoryAnchor);
        const known = new Map(anchors.map((r) => [r.attemptId, r]));
        for (const entry of entries) known.set(entry.attemptId, entry);
        const prior = entries.find((r) => r.attemptId === frozen.attemptId);
        const baselineId = prior
          ? prior.baselineId
          : trajectoryBaseline([...known.values()], attempt, document.nodes)
              ?.attemptId;
        const baseline =
          !prior && baselineId
            ? this.readAttemptNow(frozen.sessionId, baselineId)
            : null;
        const entry = makeTrajectoryEntry(
          attempt,
          entries,
          baseline ? [baseline] : [],
          document.nodes,
          anchors
        );
        const position = entries.findIndex(
          (r) => r.attemptId === entry.attemptId
        );
        if (position < 0) entries.push(entry);
        else entries[position] = entry;
        this.db
          .prepare(
            "UPDATE sessions SET document_json=json_set(document_json, '$.contextTrajectory', json(?)) WHERE id=?"
          )
          .run(JSON.stringify(entries), frozen.sessionId);
        this.writeAttemptNow(frozen);
      });
    });
  }
  private writeAttemptNow(attempt: ChatRequestAttemptSnapshot) {
    const id = attempt.sessionId;
    const row = this.db
      .prepare("SELECT revision FROM request_snapshots WHERE id=?")
      .get(id);
    const revision = Number(row?.revision ?? 0) + 1;
    writeSnapshotAttempt(this.db, attempt);
    const file: SessionRequestSnapshotFile = {
      schemaVersion: 1,
      sessionId: id,
      updatedAt: Date.now(),
      attempts: [],
      _persistence: { revision },
    };
    const header = JSON.stringify(file);
    const rows = this.db
      .prepare(
        "SELECT attempt_id,started_at,attempt_index,bytes FROM request_snapshot_attempts WHERE session_id=?"
      )
      .all(id)
      .sort(
        (a, b) =>
          Number(a.started_at) - Number(b.started_at) ||
          Number(a.attempt_index) - Number(b.attempt_index) ||
          String(a.attempt_id).localeCompare(String(b.attempt_id))
      );
    let bytes =
      Buffer.byteLength(header) +
      rows.reduce((sum, r) => sum + Number(r.bytes), 0) +
      Math.max(0, rows.length - 1);
    while (
      rows.length &&
      (rows.length > SNAPSHOT_LIMITS.attempts ||
        bytes > SNAPSHOT_LIMITS.sessionBytes)
    ) {
      const oldest = rows.shift()!;
      this.db
        .prepare(
          "DELETE FROM request_snapshot_attempts WHERE session_id=? AND attempt_id=?"
        )
        .run(id, oldest.attempt_id);
      bytes -= Number(oldest.bytes) + (rows.length ? 1 : 0);
    }
    this.db
      .prepare(
        "INSERT INTO request_snapshots(id,revision,body_json) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,body_json=excluded.body_json"
      )
      .run(id, revision, header);
  }
  clear(id: string, operationId: string = crypto.randomUUID()): Promise<void> {
    identity(id);
    return this.serial(id, async () => {
      await this.ports.ready();
      this.ports.accepted({ id, operationId }, "clearRequestSnapshots", () => {
        this.exists(id);
        const epoch = this.invalidateNow(id);
        this.db
          .prepare(
            "UPDATE sessions SET document_json=json_remove(document_json, '$.contextTrajectory') WHERE id=?"
          )
          .run(id);
        const row = this.db
          .prepare("SELECT revision FROM request_snapshots WHERE id=?")
          .get(id);
        const revision = Number(row?.revision ?? 0) + 1;
        replaceSnapshotRows(
          this.db,
          id,
          {
            schemaVersion: 1,
            sessionId: id,
            updatedAt: Date.now(),
            attempts: [],
            _persistence: { revision },
          },
          revision
        );
        return { id, epoch };
      });
    });
  }
}
