// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { SessionDatabase } from "../chat/database";
import type { StoredToolTask, ToolRuntimeState } from "./storage";
import { ToolRuntimeError } from "./types";

/** Validates every imported record before the enclosing session transaction can mutate either store. */
export function prepareToolRestore(
  db: SessionDatabase,
  merge: boolean,
  validate: (value: ToolRuntimeState) => void
): () => number {
  const invalid = () =>
    new ToolRuntimeError(
      "INVALID_TOOL_ARCHIVE",
      "工具任务备份格式无效或版本过新"
    );
  const state = db
    .prepare(
      "SELECT version,settings_json FROM restored_tools.tool_runtime_state WHERE id=1"
    )
    .get();
  if (state && state.version !== 1) throw invalid();
  const rows = db
    .prepare(
      "SELECT t.*,r.result_json FROM restored_tools.tool_tasks t LEFT JOIN restored_tools.tool_results r ON r.task_id=t.id ORDER BY t.ordinal,t.id"
    )
    .all();
  if (!state && rows.length) throw invalid();
  if (
    db
      .prepare(
        "SELECT 1 FROM restored_tools.tool_results r LEFT JOIN restored_tools.tool_tasks t ON t.id=r.task_id WHERE t.id IS NULL LIMIT 1"
      )
      .get()
  )
    throw invalid();
  const value: ToolRuntimeState = {
    version: 1,
    settings: state
      ? JSON.parse(String(state.settings_json))
      : { revision: 0, tools: {} },
    tasks: rows.map((row) => {
      const snapshot = JSON.parse(String(row.snapshot_json));
      if (
        snapshot.id !== row.id ||
        snapshot.operationId !== row.operation_id ||
        !Number.isSafeInteger(row.ordinal) ||
        Number(row.ordinal) < 0
      )
        throw invalid();
      if (row.result_json !== null)
        snapshot.result = JSON.parse(String(row.result_json));
      return {
        fingerprint: String(row.fingerprint),
        snapshot,
        ...(row.admission_json === null
          ? {}
          : { admission: JSON.parse(String(row.admission_json)) }),
      };
    }),
  };
  validate(value);
  const local = db
    .prepare(
      "SELECT settings_json FROM tool_repository.tool_runtime_state WHERE id=1"
    )
    .get();
  const settings = local
    ? JSON.parse(String(local.settings_json))
    : { revision: 0, tools: {} };
  value.settings = {
    // Restore configuration and receipts without granting another device's command permissions.
    ...(settings.processPermissions
      ? { processPermissions: settings.processPermissions }
      : {}),
    revision: Math.max(settings.revision, value.settings.revision) + 1,
    tools: merge
      ? { ...value.settings.tools, ...settings.tools }
      : value.settings.tools,
  };
  validate({ ...value, tasks: [] });
  const archives = new Set<string>();
  if (
    db
      .prepare(
        "SELECT name FROM restored_tools.sqlite_master WHERE type='table' AND name='tool_archives'"
      )
      .get()
  ) {
    for (const row of db
      .prepare(
        "SELECT a.task_id,t.snapshot_json FROM restored_tools.tool_archives a LEFT JOIN restored_tools.tool_tasks t ON t.id=a.task_id"
      )
      .all()) {
      if (
        !row.snapshot_json ||
        !["completed", "failed", "cancelled", "interrupted"].includes(
          JSON.parse(String(row.snapshot_json)).status
        )
      )
        throw invalid();
      archives.add(String(row.task_id));
    }
  }
  const missing: StoredToolTask[] = [];
  const existingId = db.prepare(
    "SELECT id,operation_id,fingerprint FROM tool_repository.tool_tasks WHERE id=? OR operation_id=?"
  );
  for (const record of value.tasks) {
    const current = existingId.all(
      record.snapshot.id,
      record.snapshot.operationId
    );
    if (
      current.some(
        (row) =>
          row.id !== record.snapshot.id ||
          row.operation_id !== record.snapshot.operationId ||
          row.fingerprint !== record.fingerprint
      )
    )
      throw new ToolRuntimeError(
        "TOOL_OPERATION_CONFLICT",
        "备份中的工具调用标识与当前记录冲突，请选择其他备份"
      );
    // Local receipts and outcomes always survive, including overwrite imports, to prevent replaying effects.
    if (current.length) continue;
    const task = record.snapshot;
    if (
      !["completed", "failed", "cancelled", "interrupted"].includes(task.status)
    ) {
      if (task.approval?.status === "pending") {
        task.approval.status = "expired";
        task.approval.resolvedAt = Date.now();
        task.approval.audit = { ...task.approval.audit, origin: "cancelled" };
        task.approvalOrigin = "cancelled";
      }
      task.status = "interrupted";
      task.updatedAt = Date.now();
      task.error = {
        code: "ARCHIVE_RESTORED",
        message: "任务来自配置备份，执行已中断，请确认结果后重新发起",
      };
    }
    missing.push(record);
  }
  return () => {
    db.prepare(
      "INSERT INTO tool_repository.tool_runtime_state(id,version,settings_json) VALUES(1,1,?) ON CONFLICT(id) DO UPDATE SET version=excluded.version,settings_json=excluded.settings_json"
    ).run(JSON.stringify(value.settings));
    let ordinal = Number(
      db
        .prepare(
          "SELECT COALESCE(MAX(ordinal),-1)+1 AS next FROM tool_repository.tool_tasks"
        )
        .get()!.next
    );
    const put = db.prepare(
      "INSERT INTO tool_repository.tool_tasks(id,operation_id,ordinal,fingerprint,snapshot_json,admission_json) VALUES(?,?,?,?,?,?)"
    );
    const result = db.prepare(
      "INSERT INTO tool_repository.tool_results(task_id,result_json) VALUES(?,?)"
    );
    const archive = db.prepare(
      "INSERT INTO tool_repository.tool_archives(task_id,archived_at) VALUES(?,?)"
    );
    for (const record of missing) {
      const { result: body, ...snapshot } = record.snapshot;
      put.run(
        snapshot.id,
        snapshot.operationId,
        ordinal++,
        record.fingerprint,
        JSON.stringify(snapshot),
        record.admission ? JSON.stringify(record.admission) : null
      );
      if (body !== undefined) result.run(snapshot.id, JSON.stringify(body));
      if (archives.has(snapshot.id)) archive.run(snapshot.id, Date.now());
    }
    return missing.length;
  };
}
