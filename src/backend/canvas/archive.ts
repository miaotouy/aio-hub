// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { SessionDatabase } from "../chat/database";
import {
  assertCanvasId,
  normalizeCanvasRelativePath,
} from "../../shared/canvas/paths";
import {
  archiveJson,
  insertRows,
  invalidDomainArchive,
  receiptRows,
} from "../repository-archive/records";
import { ToolRuntimeError } from "../tools/types";
function prepareDraftRestore(
  db: SessionDatabase,
  source: string,
  target: string
) {
  // Backups created before batch review contain only single-file candidates.
  if (
    !db
      .prepare(
        `SELECT 1 FROM ${source}.sqlite_master WHERE type='table' AND name='canvas_drafts'`
      )
      .get()
  )
    return;
  const drafts = db.prepare(`SELECT * FROM ${source}.canvas_drafts`).all();
  const changes = db
    .prepare(`SELECT * FROM ${source}.canvas_draft_changes`)
    .all();
  const missing = new Map<string, string>();
  const revision = (value: unknown) =>
    typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
  for (const draft of drafts) {
    assertCanvasId(draft.canvas_id);
    if (
      typeof draft.id !== "string" ||
      !draft.id ||
      typeof draft.owner !== "string" ||
      !draft.owner.trim() ||
      typeof draft.run_id !== "string" ||
      !draft.run_id.trim() ||
      !revision(draft.base_revision) ||
      !revision(draft.revision) ||
      !["editing", "ready"].includes(String(draft.status))
    )
      throw invalidDomainArchive();
    const prior = db
      .prepare(
        `SELECT * FROM ${target}.canvas_drafts WHERE canvas_id=? OR id=?`
      )
      .get(draft.canvas_id, draft.id);
    if (!prior) missing.set(draft.id, draft.canvas_id);
    else if (
      prior.id !== draft.id ||
      prior.canvas_id !== draft.canvas_id ||
      prior.owner !== draft.owner ||
      prior.revision !== draft.revision
    )
      throw new ToolRuntimeError(
        "REPOSITORY_OPERATION_CONFLICT",
        "备份与当前画布的工作稿不同，请先处理当前工作稿"
      );
  }
  const pending = new Set(missing.keys());
  const additions = changes.filter((row) => {
    const id = String(row.draft_id);
    if (!missing.has(id)) return false;
    const before = archiveJson(row.before_json);
    if (
      normalizeCanvasRelativePath(row.path) !== row.path ||
      before.canvasId !== missing.get(id) ||
      before.path !== row.path ||
      !revision(before.revision) ||
      !(before.content === null || typeof before.content === "string") ||
      typeof row.after_text !== "string" ||
      Buffer.byteLength(row.after_text) > 16 * 1024 * 1024
    )
      throw invalidDomainArchive();
    pending.delete(id);
    return true;
  });
  if (pending.size) throw invalidDomainArchive();
  return () => {
    insertRows(
      db,
      target,
      "canvas_drafts",
      [
        "canvas_id",
        "id",
        "owner",
        "run_id",
        "base_revision",
        "revision",
        "status",
      ],
      drafts.filter((row) => missing.has(String(row.id)))
    );
    insertRows(
      db,
      target,
      "canvas_draft_changes",
      ["draft_id", "path", "before_json", "after_text"],
      additions
    );
  };
}
export function prepareCanvasFileRestore(
  db: SessionDatabase,
  source: string,
  target: string
) {
  const columns = [
    "id",
    "task_id",
    "canvas_id",
    "path",
    "fingerprint",
    "status",
    "before_json",
    "after_text",
    "created_at",
    "error",
    "restored_from",
  ];
  const rows = receiptRows(db, source, target, "canvas_candidates", columns);
  for (const row of rows) {
    assertCanvasId(row.canvas_id);
    normalizeCanvasRelativePath(String(row.path));
    const before = archiveJson(row.before_json);
    if (
      typeof row.task_id !== "string" ||
      row.task_id !== row.id ||
      before.canvasId !== row.canvas_id ||
      before.path !== row.path ||
      typeof before.revision !== "string" ||
      !(before.content === null || typeof before.content === "string") ||
      typeof row.after_text !== "string" ||
      !Number.isSafeInteger(row.created_at) ||
      ![
        "pending",
        "applied",
        "restored",
        "denied",
        "cancelled",
        "conflict",
        "interrupted",
      ].includes(String(row.status))
    )
      throw invalidDomainArchive();
    if (row.status === "pending") {
      row.status = "interrupted";
      row.error = "候选来自配置备份，请核对当前文件后重新确认";
    }
  }
  const operations = receiptRows(db, source, target, "canvas_file_operations", [
    "id",
    "fingerprint",
    "status",
    "receipt_json",
  ]);
  const ids = new Set(
    [
      ...db.prepare(`SELECT id FROM ${target}.canvas_candidates`).all(),
      ...rows,
    ].map((row) => row.id)
  );
  for (const row of operations) {
    if (
      !ids.has(row.id) ||
      !["prepared", "applied", "interrupted"].includes(String(row.status))
    )
      throw invalidDomainArchive();
    if (row.status === "prepared") row.status = "interrupted";
  }
  const restoreDrafts = prepareDraftRestore(db, source, target);
  return () => {
    restoreDrafts?.();
    insertRows(db, target, "canvas_candidates", columns, rows);
    insertRows(
      db,
      target,
      "canvas_file_operations",
      ["id", "fingerprint", "status", "receipt_json"],
      operations
    );
  };
}
export function prepareCanvasProjectRestore(
  db: SessionDatabase,
  source: string,
  target: string
) {
  const columns = [
    "id",
    "fingerprint",
    "status",
    "canvas_id",
    "name",
    "plan_json",
    "receipt_json",
    "error",
  ];
  const rows = receiptRows(
    db,
    source,
    target,
    "canvas_project_operations",
    columns
  );
  for (const row of rows) {
    if (row.canvas_id !== "") assertCanvasId(row.canvas_id);
    if (
      typeof row.name !== "string" ||
      ![
        "building",
        "prepared",
        "applied",
        "deleted",
        "purged",
        "checkpoint",
        "restored",
        "interrupted",
        "conflict",
      ].includes(String(row.status))
    )
      throw invalidDomainArchive();
    if (row.plan_json !== null)
      validateProjectPlan(archiveJson(row.plan_json), String(row.canvas_id));
    if (["building", "prepared"].includes(String(row.status))) {
      row.status = "interrupted";
      row.error = "项目操作来自配置备份，请核对当前文件后重新确认";
    }
  }
  return () => {
    insertRows(db, target, "canvas_project_operations", columns, rows);
  };
}
function validateProjectPlan(plan: Record<string, unknown>, canvasId: string) {
  const object = (value: unknown): value is Record<string, unknown> =>
    !!value && typeof value === "object" && !Array.isArray(value);
  if (
    plan.canvasId !== canvasId ||
    typeof plan.name !== "string" ||
    ![
      "create",
      "delete",
      "remove_index",
      "reindex",
      "restore_metadata",
      "commit",
      "draft",
      "discard",
      "restore",
      "rebuild",
    ].includes(String(plan.kind)) ||
    typeof plan.indexBefore !== "string" ||
    typeof plan.indexAfter !== "string" ||
    !object(plan.receipt) ||
    plan.receipt.canvasId !== canvasId ||
    typeof plan.receipt.deleted !== "boolean"
  )
    throw invalidDomainArchive();
  if (
    plan.kind === "draft" &&
    (!object(plan.swap) ||
      !object(plan.draft) ||
      plan.draft.canvasId !== canvasId ||
      typeof plan.draft.draftId !== "string" ||
      typeof plan.draft.expectedRevision !== "string")
  )
    throw invalidDomainArchive();
  if (plan.indexAfter && !Array.isArray(archiveJson(plan.indexAfter).projects))
    throw invalidDomainArchive();
  const project = `canvases/projects/${canvasId}`;
  const safeDirectory = (value: unknown) =>
    typeof value === "string" &&
    (value === project ||
      /^canvases\/staging\/[a-f0-9]{64}$/.test(value) ||
      new RegExp(`^canvases/recycle/[a-f0-9]{64}/${canvasId}$`).test(value));
  if (
    plan.move !== undefined &&
    (!object(plan.move) ||
      !safeDirectory(plan.move.from) ||
      !safeDirectory(plan.move.to) ||
      typeof plan.move.revision !== "string")
  )
    throw invalidDomainArchive();
  if (
    plan.swap !== undefined &&
    (!object(plan.swap) ||
      plan.swap.project !== project ||
      !safeDirectory(plan.swap.stage) ||
      !safeDirectory(plan.swap.backup) ||
      typeof plan.swap.before !== "string" ||
      typeof plan.swap.after !== "string")
  )
    throw invalidDomainArchive();
  if (
    plan.metadata !== undefined &&
    (!object(plan.metadata) ||
      plan.metadata.path !== project + "/.canvas.json" ||
      typeof plan.metadata.before !== "string" ||
      typeof plan.metadata.after !== "string")
  )
    throw invalidDomainArchive();
  if (
    plan.restoreEntry !== undefined &&
    (!object(plan.restoreEntry) ||
      plan.restoreEntry.id !== canvasId ||
      (plan.restoreEntry.relPath !== undefined &&
        plan.restoreEntry.relPath !== `projects/${canvasId}`))
  )
    throw invalidDomainArchive();
}
export function prepareCanvasRuntimeRestore(
  db: SessionDatabase,
  source: string,
  target: string
) {
  const sessions = db
    .prepare(`SELECT * FROM ${source}.canvas_preview_sessions`)
    .all();
  const errors = db
    .prepare(`SELECT * FROM ${source}.canvas_runtime_errors`)
    .all();
  const events = db
    .prepare(`SELECT * FROM ${source}.canvas_runtime_events`)
    .all();
  const ids = new Set<string>();
  const missing = sessions.filter((row) => {
    assertCanvasId(row.canvas_id);
    if (
      typeof row.id !== "string" ||
      !row.id ||
      ids.has(row.id) ||
      typeof row.owner !== "string" ||
      !row.owner ||
      typeof row.revision !== "string" ||
      !Number.isSafeInteger(row.generation) ||
      Number(row.generation) < 1 ||
      !Number.isSafeInteger(row.created_at) ||
      ![0, 1].includes(Number(row.active))
    )
      throw invalidDomainArchive();
    ids.add(row.id);
    const prior = db
      .prepare(`SELECT * FROM ${target}.canvas_preview_sessions WHERE id=?`)
      .get(row.id);
    if (
      prior &&
      ["owner", "generation", "canvas_id", "revision"].some(
        (key) => prior[key] !== row[key]
      )
    )
      throw new ToolRuntimeError(
        "REPOSITORY_OPERATION_CONFLICT",
        "备份中的画布预览标识与当前记录冲突，请选择其他备份"
      );
    row.active = 0;
    return !prior;
  });
  const filter = (rows: typeof errors, table: string, payload: boolean) => {
    const seen = new Set<string>();
    return rows.filter((row) => {
      if (
        typeof row.id !== "string" ||
        !row.id ||
        seen.has(row.id) ||
        !ids.has(String(row.session_id)) ||
        typeof row.fingerprint !== "string" ||
        !/^[a-f0-9]{64}$/.test(row.fingerprint)
      )
        throw invalidDomainArchive();
      seen.add(row.id);
      if (payload) {
        const value = archiveJson(row.payload);
        if (
          !["error", "warn", "info"].includes(String(value.level)) ||
          typeof value.message !== "string" ||
          !Number.isSafeInteger(row.created_at) ||
          ![0, 1].includes(Number(row.cleared))
        )
          throw invalidDomainArchive();
      }
      const prior = db
        .prepare(`SELECT fingerprint FROM ${target}.${table} WHERE id=?`)
        .get(row.id);
      if (prior && prior.fingerprint !== row.fingerprint)
        throw new ToolRuntimeError(
          "REPOSITORY_OPERATION_CONFLICT",
          "备份中的画布错误标识与当前记录冲突，请选择其他备份"
        );
      return !prior;
    });
  };
  const newErrors = filter(errors, "canvas_runtime_errors", true),
    newEvents = filter(events, "canvas_runtime_events", false);
  return () => {
    db.exec(`UPDATE ${target}.canvas_preview_sessions SET active=0`);
    insertRows(
      db,
      target,
      "canvas_preview_sessions",
      [
        "id",
        "owner",
        "generation",
        "canvas_id",
        "revision",
        "active",
        "created_at",
      ],
      missing
    );
    insertRows(
      db,
      target,
      "canvas_runtime_errors",
      ["id", "session_id", "fingerprint", "payload", "created_at", "cleared"],
      newErrors
    );
    insertRows(
      db,
      target,
      "canvas_runtime_events",
      ["id", "session_id", "fingerprint"],
      newEvents
    );
  };
}
