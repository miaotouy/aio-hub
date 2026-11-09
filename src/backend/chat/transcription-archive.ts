// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { SessionDatabase } from "./database";
import {
  archiveJson,
  invalidDomainArchive,
} from "../repository-archive/records";
import { ToolRuntimeError } from "../tools/types";
export function prepareTranscriptionRestore(
  db: SessionDatabase,
  source: string,
  target: string
) {
  const rows = db
    .prepare(`SELECT * FROM ${source}.transcription_tasks ORDER BY rowid`)
    .all();
  const ids = new Set<string>(),
    operations = new Set<string>();
  const missing: Record<string, unknown>[] = [];
  const find = db.prepare(
    `SELECT id,operation_id,body_json FROM ${target}.transcription_tasks WHERE id=? OR operation_id=?`
  );
  for (const row of rows) {
    const job = archiveJson(row.body_json);
    if (
      typeof row.id !== "string" ||
      typeof row.operation_id !== "string" ||
      !/^[a-zA-Z0-9_-]{1,256}$/.test(row.id) ||
      !/^[a-zA-Z0-9_-]{1,256}$/.test(row.operation_id) ||
      ids.has(row.id) ||
      operations.has(row.operation_id) ||
      job.id !== row.id ||
      job.operationId !== row.operation_id ||
      job.assetId !== row.asset_id ||
      job.status !== row.status ||
      typeof job.assetId !== "string" ||
      !/^[a-zA-Z0-9_-]{1,256}$/.test(job.assetId) ||
      typeof job.fingerprint !== "string" ||
      !/^[a-f0-9]{64}$/.test(job.fingerprint) ||
      !Number.isSafeInteger(job.revision) ||
      Number(job.revision) < 0 ||
      !Number.isSafeInteger(job.createdAt) ||
      !Number.isSafeInteger(job.attempts) ||
      !job.config ||
      ![
        "queued",
        "processing",
        "retrying",
        "publishingFailure",
        "publishingSuccess",
        "completed",
        "error",
        "cancelled",
        "interrupted",
      ].includes(String(job.status))
    )
      throw invalidDomainArchive();
    ids.add(row.id);
    operations.add(row.operation_id);
    const current = find.all(row.id, row.operation_id);
    if (
      current.some(
        (value) =>
          value.id !== row.id ||
          value.operation_id !== row.operation_id ||
          archiveJson(value.body_json).fingerprint !== job.fingerprint
      )
    )
      throw new ToolRuntimeError(
        "REPOSITORY_OPERATION_CONFLICT",
        "备份中的转写操作标识与当前记录冲突，请选择其他备份"
      );
    if (current.length) continue;
    if (
      !["completed", "error", "cancelled", "interrupted"].includes(
        String(job.status)
      )
    ) {
      job.status = "interrupted";
      job.completedAt = Date.now();
      job.revision = Number(job.revision) + 1;
      job.error = "任务来自配置备份，请确认结果后重新发起转写";
      delete job.retryAt;
      delete job.publicationError;
      delete job.resultReference;
    }
    missing.push(job);
  }
  return () => {
    const put = db.prepare(
      `INSERT INTO ${target}.transcription_tasks(id,operation_id,asset_id,status,body_json) VALUES(?,?,?,?,?)`
    );
    for (const job of missing)
      put.run(
        String(job.id),
        String(job.operationId),
        String(job.assetId),
        String(job.status),
        JSON.stringify(job)
      );
  };
}
