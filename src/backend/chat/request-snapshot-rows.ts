// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  snapshotAttemptSummary,
  type SnapshotAttemptSummary,
  type TrajectoryAnchor,
} from "../../shared/chat/contextTrajectory";
import type { SessionDatabase } from "./database";
import type {
  ChatRequestAttemptSnapshot,
  SessionRequestSnapshotFile,
} from "../../shared/chat/types/requestSnapshot";

export const SNAPSHOT_ROWS_SCHEMA = `
CREATE TABLE IF NOT EXISTS request_snapshot_attempts(session_id TEXT NOT NULL,attempt_id TEXT NOT NULL,request_id TEXT NOT NULL,attempt_index INTEGER NOT NULL,started_at REAL NOT NULL,anchor_json TEXT NOT NULL,body_json TEXT NOT NULL,bytes INTEGER NOT NULL,PRIMARY KEY(session_id,attempt_id));
CREATE INDEX IF NOT EXISTS request_snapshot_attempts_request ON request_snapshot_attempts(session_id,request_id,attempt_index);
CREATE TRIGGER IF NOT EXISTS request_snapshot_rows_reset AFTER UPDATE OF body_json ON request_snapshots WHEN NEW.body_json IS NULL BEGIN DELETE FROM request_snapshot_attempts WHERE session_id=NEW.id; END;
CREATE TRIGGER IF NOT EXISTS request_snapshot_rows_delete AFTER DELETE ON request_snapshots BEGIN DELETE FROM request_snapshot_attempts WHERE session_id=OLD.id; END;
`;

export function writeSnapshotAttempt(
  db: SessionDatabase,
  attempt: ChatRequestAttemptSnapshot,
  sessionId = attempt.sessionId
) {
  const { attemptId, requestId, attemptIndex, startedAt } = attempt;
  const body = JSON.stringify(attempt);
  db.prepare(
    "INSERT INTO request_snapshot_attempts(session_id,attempt_id,request_id,attempt_index,started_at,anchor_json,body_json,bytes) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(session_id,attempt_id) DO UPDATE SET request_id=excluded.request_id,attempt_index=excluded.attempt_index,started_at=excluded.started_at,anchor_json=excluded.anchor_json,body_json=excluded.body_json,bytes=excluded.bytes"
  ).run(
    sessionId,
    attemptId,
    requestId,
    attemptIndex,
    startedAt,
    JSON.stringify(snapshotAttemptSummary(attempt)),
    body,
    Buffer.byteLength(body)
  );
}

export function replaceSnapshotRows(
  db: SessionDatabase,
  id: string,
  file: SessionRequestSnapshotFile | null,
  revision: number
) {
  db.prepare("DELETE FROM request_snapshot_attempts WHERE session_id=?").run(
    id
  );
  for (const attempt of file?.attempts ?? [])
    writeSnapshotAttempt(db, attempt, id);
  db.prepare(
    "INSERT INTO request_snapshots(id,revision,body_json) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,body_json=excluded.body_json"
  ).run(
    id,
    revision,
    file
      ? JSON.stringify({ ...file, attempts: [], _persistence: { revision } })
      : null
  );
}

/** Convert one legacy envelope in the caller's transaction without advancing its revision. */
export function migrateSnapshotRows(db: SessionDatabase, id: string) {
  const row = db
    .prepare("SELECT revision,body_json FROM request_snapshots WHERE id=?")
    .get(id);
  if (!row?.body_json) return;
  const file = JSON.parse(String(row.body_json)) as SessionRequestSnapshotFile;
  if (file.attempts.length)
    replaceSnapshotRows(db, id, file, Number(row.revision));
}

// Earlier rows only indexed the identifiers. Project their missing fields inside
// SQLite so even those sessions never send the message bodies with the list.
export function readSnapshotIndex(db: SessionDatabase, id: string) {
  const rows = db
    .prepare(
      `
    SELECT bytes, CASE WHEN json_type(anchor_json, '$.messageCount') IS NULL THEN
      json_patch(anchor_json, json_object(
        'triggerNodeId', json_extract(body_json, '$.triggerNodeId'),
        'status', json_extract(body_json, '$.status'),
        'model', json_extract(body_json, '$.route.actualModelId'),
        'messageCount', json_array_length(body_json, '$.messages'),
        'providerUsage', json_extract(body_json, '$.providerUsage')
      )) ELSE anchor_json END AS summary
    FROM request_snapshot_attempts WHERE session_id=?
  `
    )
    .all(id);
  return {
    attempts: rows
      .map((row) => JSON.parse(String(row.summary)) as SnapshotAttemptSummary)
      .sort(compareAttempts),
    detailBytes: rows.reduce((sum, row) => sum + Number(row.bytes), 0),
  };
}

function compareAttempts(a: TrajectoryAnchor, b: TrajectoryAnchor) {
  return (
    a.startedAt - b.startedAt ||
    a.attemptIndex - b.attemptIndex ||
    a.attemptId.localeCompare(b.attemptId)
  );
}

export function readSnapshotRows(
  db: SessionDatabase,
  id: string,
  schema: "main" | "restored" = "main",
  hasRows = true
): SessionRequestSnapshotFile | null {
  const row = db
    .prepare(
      `SELECT revision,body_json FROM ${schema}.request_snapshots WHERE id=?`
    )
    .get(id);
  if (!row) return null;
  const file: SessionRequestSnapshotFile = row.body_json
    ? JSON.parse(String(row.body_json))
    : {
        schemaVersion: 1,
        sessionId: id,
        updatedAt: 0,
        attempts: [],
        _persistence: { revision: Number(row.revision) },
      };
  if (row.body_json && hasRows && !file.attempts.length)
    file.attempts = db
      .prepare(
        `SELECT body_json FROM ${schema}.request_snapshot_attempts WHERE session_id=?`
      )
      .all(id)
      .map((r) => JSON.parse(String(r.body_json)) as ChatRequestAttemptSnapshot)
      .sort(compareAttempts);
  return file;
}
