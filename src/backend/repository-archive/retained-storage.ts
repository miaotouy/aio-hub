// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { applicationPath } from "../../background-runtime/host/application-files";
import type { SessionDatabase } from "../chat/database";
import { FileReplacementJournals } from "../file-operator/transfer-journal";
import { removeOwnedEntries } from "../file-operator/transfer";
import { ToolRuntimeError } from "../tools/types";
import {
  entriesMap,
  finishRetainedRecovery,
  owned,
  remaining,
} from "./retained-cleanup";
import {
  ROOT,
  direct,
  exportRetainedRecovery,
  identity,
  limitsFor,
  packageEntries,
  stat,
  tree,
  verify,
  type Entry,
  type ExportRecord,
  type Site,
} from "./retained-export";

interface Storage {
  phase: "working" | "complete";
  startedAt: number;
  completedAt?: number;
  compactedAt?: number;
  directory: string;
  parentIdentity: string;
  selectedId: string;
  plans: { sourceId: string; archiveId: string }[];
  completedWorkspaces: number;
}
interface Scratch {
  parentIdentity: string;
  entries: Entry[];
}
const UUID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
function fail(message: string): never {
  throw new ToolRuntimeError("REPOSITORY_RECOVERY_STORAGE_REQUIRED", message);
}
function readExport(db: SessionDatabase, id: string): ExportRecord {
  const row = db
    .prepare(
      "SELECT record FROM retained_recovery_exports WHERE operation_id=?"
    )
    .get(id);
  if (!row) fail("历史副本记录已变化，请保留工作目录并检查");
  return JSON.parse(String(row.record));
}
async function idle(root: string, id: string) {
  const journals = new FileReplacementJournals(
    root,
    undefined,
    ROOT + "/" + id + "/transfers"
  );
  try {
    await journals.assertPrivateIdle();
  } catch (error) {
    fail(
      `${error instanceof Error ? error.message : "传输记录尚未收尾"}，请检查 ${path.join(root, ROOT, id, "transfers")}`
    );
  } finally {
    await journals.close();
  }
}
async function verifyOutput(saved: ExportRecord) {
  await direct(saved.directory);
  const parent = await fs.lstat(saved.directory);
  if (!parent.isDirectory() || identity(parent) !== saved.parentIdentity)
    fail("保存目录身份已变化，请保留工作目录并检查");
  await verify(saved.destinationPath, packageEntries(saved), limitsFor(saved));
}
function checkpoint(db: SessionDatabase) {
  const result = db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get();
  if (Number(result?.busy ?? 0))
    fail("恢复记录仍被其他读取占用，请稍后继续整理");
}
/** This scratch journal contains no authority once its transfer owner has drained and the workspace handoff is terminal. */
async function clearScratch(
  root: string,
  db: SessionDatabase,
  archiveId: string,
  guard: () => void
) {
  const row = db
    .prepare(
      "SELECT record FROM retained_recovery_workspace_cleanup WHERE operation_id=?"
    )
    .get(archiveId);
  if (!row) fail("工作目录尚未完成移交，请继续整理");
  const cleanup = JSON.parse(String(row.record));
  if (cleanup.phase !== "complete") fail("工作目录仍在清理，请继续整理");
  if (cleanup.scratchCompletedAt) return;
  const saved = readExport(db, archiveId);
  const filename = await applicationPath(root, ROOT + "/" + archiveId);
  const parent = path.dirname(filename);
  const check = async () => {
    guard();
    await applicationPath(root, ROOT + "/" + archiveId);
    await direct(parent);
    const info = await fs.lstat(parent);
    if (
      !info.isDirectory() ||
      (cleanup.scratch && identity(info) !== cleanup.scratch.parentIdentity)
    )
      fail(`整理工作目录的父路径已变化，请保留剩余文件并检查 ${parent}`);
  };
  await check();
  await verifyOutput(saved);
  const save = () => {
    guard();
    db.prepare(
      "UPDATE retained_recovery_workspace_cleanup SET record=? WHERE operation_id=?"
    ).run(JSON.stringify(cleanup), archiveId);
  };
  if (!cleanup.scratch) {
    if (await stat(filename)) {
      await idle(root, archiveId);
      await check();
    }
    const entries = await tree(filename, limitsFor(saved));
    const allowed = new Set([
      "",
      "transfers",
      "transfers/journal.sqlite",
      "transfers/journal.sqlite-wal",
      "transfers/journal.sqlite-shm",
      "transfers/journal.sqlite-journal",
    ]);
    if (
      entries.some(
        (e) =>
          !allowed.has(e.name) ||
          e.directory !== (e.name === "" || e.name === "transfers")
      )
    )
      fail(`整理暂存中有额外内容，已保留文件，请检查 ${filename}`);
    cleanup.scratch = {
      parentIdentity: identity(await fs.lstat(parent)),
      entries,
    } satisfies Scratch;
    save();
  }
  const pending = await remaining(
    filename,
    cleanup.scratch.entries,
    limitsFor(saved)
  );
  entriesMap(pending);
  const complete = await removeOwnedEntries(owned(filename, pending), check);
  if (!complete || (await stat(filename)))
    fail(`整理暂存有新增或修改内容，已保留剩余文件，请检查 ${filename}`);
  await check();
  await verifyOutput(saved);
  cleanup.scratchCompletedAt = Date.now();
  cleanup.scratch.entries = [];
  cleanup.cache = [];
  save();
}
function compact(
  db: SessionDatabase,
  site: Site,
  storage: Storage,
  guard: () => void
) {
  guard();
  db.exec("BEGIN IMMEDIATE");
  try {
    const exports = db
      .prepare(
        "SELECT operation_id,record FROM retained_recovery_exports WHERE site_id=?"
      )
      .all(site.record.id);
    for (const row of exports) {
      const saved: ExportRecord = JSON.parse(String(row.record));
      saved.archive = packageEntries(saved).map((e) => ({ ...e, version: "" }));
      saved.sources = { backup: [], stage: [] };
      saved.manifest = "";
      db.prepare(
        "UPDATE retained_recovery_exports SET record=? WHERE operation_id=?"
      ).run(JSON.stringify(saved), row.operation_id);
    }
    const main = db
      .prepare("SELECT record FROM retained_recovery_cleanup WHERE site_id=?")
      .get(site.record.id)!;
    const cleanup = JSON.parse(String(main.record));
    cleanup.cache = [];
    db.prepare(
      "UPDATE retained_recovery_cleanup SET record=? WHERE site_id=?"
    ).run(JSON.stringify(cleanup), site.record.id);
    db.prepare(
      "DELETE FROM retained_replacement_entries WHERE operation_id=?"
    ).run(site.record.id);
    const row = db
      .prepare("SELECT review,record FROM retained_replacements WHERE id=?")
      .get(site.record.id)!;
    const record = JSON.parse(String(row.record));
    if (record.report) record.report.details = { archived: true };
    // Keep the task identity and a structurally valid retained record: all late import APIs consult this permanent fence.
    db.prepare("UPDATE retained_replacements SET record=? WHERE id=?").run(
      JSON.stringify(record),
      site.record.id
    );
    storage.compactedAt = Date.now();
    db.prepare(
      "UPDATE retained_recovery_storage SET record=? WHERE site_id=?"
    ).run(JSON.stringify(storage), site.record.id);
    if (
      !db
        .prepare(
          "SELECT r.id FROM retained_replacements r LEFT JOIN retained_recovery_storage s ON s.site_id=r.id WHERE r.review=? AND (s.site_id IS NULL OR json_extract(s.record,'$.compactedAt') IS NULL) LIMIT 1"
        )
        .get(row.review)
    )
      db.prepare(
        "UPDATE retained_recovery_decisions SET inspection=? WHERE review=?"
      ).run(JSON.stringify({ archived: true }), row.review);
    guard();
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
/** Explicitly hand off every registered historical workspace before reclaiming redundant private metadata. */
export async function tidyRetainedRecovery(
  root: string,
  db: SessionDatabase,
  site: Site,
  guard: () => void
) {
  const row = db
    .prepare("SELECT record FROM retained_recovery_storage WHERE site_id=?")
    .get(site.record.id);
  let storage: Storage | undefined = row
    ? JSON.parse(String(row.record))
    : undefined;
  if (storage?.phase === "complete") return;
  const main = db
    .prepare(
      "SELECT operation_id,record FROM retained_recovery_cleanup WHERE site_id=?"
    )
    .get(site.record.id);
  if (!main || JSON.parse(String(main.record)).phase !== "complete")
    fail("请先完成原现场的移交与清理，再整理历史工作目录");
  if (!storage) {
    const selected = readExport(db, String(main.operation_id));
    guard();
    await direct(selected.directory);
    const parent = await fs.lstat(selected.directory);
    if (!parent.isDirectory() || identity(parent) !== selected.parentIdentity)
      fail("保存目录身份已变化，请检查原目的地后继续整理");
    await verify(
      selected.destinationPath,
      packageEntries(selected),
      limitsFor(selected)
    );
    const exports = db
      .prepare(
        "SELECT operation_id FROM retained_recovery_exports WHERE site_id=? AND json_extract(record,'$.workspaceSource') IS NULL ORDER BY rowid"
      )
      .all(site.record.id);
    if (!exports.length || exports.length > 64)
      fail("历史工作目录记录已变化，请保留现场并检查");
    storage = {
      phase: "working",
      startedAt: Date.now(),
      directory: selected.directory,
      parentIdentity: selected.parentIdentity,
      selectedId: selected.operationId,
      plans: exports.map((e) => ({
        sourceId: String(e.operation_id),
        archiveId: randomUUID(),
      })),
      completedWorkspaces: 0,
    };
    guard();
    db.prepare("INSERT INTO retained_recovery_storage VALUES(?,?)").run(
      site.record.id,
      JSON.stringify(storage)
    );
  }
  if (
    storage.phase !== "working" ||
    storage.selectedId !== String(main.operation_id) ||
    typeof storage.directory !== "string" ||
    !path.isAbsolute(storage.directory) ||
    !Array.isArray(storage.plans) ||
    storage.plans.length < 1 ||
    storage.plans.length > 64 ||
    !Number.isInteger(storage.completedWorkspaces) ||
    storage.completedWorkspaces < 0 ||
    storage.completedWorkspaces > storage.plans.length ||
    storage.plans.some(
      (p) => !UUID.test(p.sourceId) || !UUID.test(p.archiveId)
    ) ||
    new Set(storage.plans.flatMap((p) => [p.sourceId, p.archiveId])).size !==
      storage.plans.length * 2
  )
    fail("工作目录整理记录已损坏，请保留记录并检查");
  const registered = db
    .prepare(
      "SELECT operation_id FROM retained_recovery_exports WHERE site_id=? AND json_extract(record,'$.workspaceSource') IS NULL"
    )
    .all(site.record.id);
  if (
    registered.length !== storage.plans.length ||
    registered.some(
      (row) =>
        !storage!.plans.some((plan) => plan.sourceId === row.operation_id)
    )
  )
    fail("历史工作目录清单已变化，请保留记录并检查");
  const save = () => {
    guard();
    db.prepare(
      "UPDATE retained_recovery_storage SET record=? WHERE site_id=?"
    ).run(JSON.stringify(storage), site.record.id);
  };
  if (!storage.compactedAt) {
    await direct(storage.directory);
    if (identity(await fs.lstat(storage.directory)) !== storage.parentIdentity)
      fail("保存目录身份已变化，请保留工作目录并检查");
    const selected = readExport(db, storage.selectedId);
    await verify(
      selected.destinationPath,
      packageEntries(selected),
      limitsFor(selected)
    );
    for (
      let index = storage.completedWorkspaces;
      index < storage.plans.length;
      index++
    ) {
      const { sourceId, archiveId } = storage.plans[index];
      const source = await applicationPath(root, ROOT + "/" + sourceId);
      const stage = await applicationPath(
        root,
        ROOT + "/.workspace-stage-" + archiveId
      );
      const accepted = db
        .prepare(
          "SELECT operation_id FROM retained_recovery_exports WHERE operation_id=?"
        )
        .get(archiveId);
      if (!accepted) {
        if (await stat(stage))
          fail(`整理暂存路径已被占用，请保留该路径并检查 ${stage}`);
        if (await stat(source)) await idle(root, sourceId);
      }
      const original = db
        .prepare(
          "SELECT r.review,r.record,d.retained_at,d.inspection FROM retained_replacements r JOIN retained_recovery_decisions d ON d.review=r.review WHERE r.id=?"
        )
        .get(site.record.id)!;
      const originalExport = db
        .prepare(
          "SELECT site_id,record FROM retained_recovery_exports WHERE operation_id=?"
        )
        .get(sourceId);
      if (!originalExport || originalExport.site_id !== site.record.id)
        fail("历史副本归属已变化，请保留工作目录并检查");
      const synthetic: Site = {
        ...site,
        record: { ...site.record, directory: source, stage },
        entries: [
          {
            bucket: "retained-provenance",
            path: site.record.id,
            info: JSON.stringify({ ...original, entries: site.entries }),
          },
          {
            bucket: "original-export",
            path: sourceId,
            info: String(originalExport.record),
          },
        ],
      };
      await exportRetainedRecovery(
        root,
        db,
        synthetic,
        archiveId,
        storage.directory,
        guard,
        sourceId
      );
      await finishRetainedRecovery(root, db, synthetic, archiveId, guard, true);
      await clearScratch(root, db, archiveId, guard);
      storage.completedWorkspaces = index + 1;
      save();
    }
    // Reverify every handed-off archive before deleting its redundant authoritative metadata.
    for (const { sourceId, archiveId } of storage.plans) {
      const saved = readExport(db, archiveId);
      const receipt = db
        .prepare(
          "SELECT record FROM retained_recovery_workspace_cleanup WHERE operation_id=?"
        )
        .get(archiveId);
      if (
        saved.operationId !== archiveId ||
        saved.workspaceSource !== sourceId ||
        saved.siteId !== site.record.id ||
        !saved.verifiedAt ||
        !receipt ||
        JSON.parse(String(receipt.record)).phase !== "complete" ||
        JSON.parse(String(receipt.record)).operationId !== archiveId ||
        !JSON.parse(String(receipt.record)).scratchCompletedAt
      )
        fail("历史工作目录尚未完整移交，请保留记录并继续整理");
      await verifyOutput(saved);
    }
    compact(db, site, storage, guard);
  }
  guard();
  checkpoint(db);
  db.exec("VACUUM");
  checkpoint(db);
  storage.phase = "complete";
  storage.completedAt = Date.now();
  save();
}
