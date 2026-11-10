// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import {
  applicationPath,
  relativeApplicationPath,
} from "../../background-runtime/host/application-files";
import type { SessionDatabase } from "../chat/database";
import { FileReplacementJournals } from "../file-operator/transfer-journal";
import type { RepositoryOrphanWorkspace } from "../../shared/runtime/repository-archive";
import { ToolRuntimeError } from "../tools/types";
import { ROOT, direct, identity, stat, version } from "./retained-export";

const UUID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const NAME =
  /^(?:[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}|\.workspace-stage-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/i;
const MAX_DIRECTORIES = 4096;
export interface OrphanWorkspaceRecord {
  kind: "orphan-workspace";
  id: string;
  target: string;
  directory: string;
  stage: string;
  sourceName: string;
  sourceIdentity: string;
  parentIdentity: string;
  reviewToken: string;
}
function fail(message: string): never {
  throw new ToolRuntimeError("REPOSITORY_ORPHAN_REVIEW_CHANGED", message);
}
export function parseOrphanWorkspace(
  root: string,
  value: unknown
): OrphanWorkspaceRecord {
  if (!value || typeof value !== "object" || Array.isArray(value))
    fail("遗留工作目录记录已损坏，请保留记录并检查");
  const record = value as OrphanWorkspaceRecord;
  if (
    record.kind !== "orphan-workspace" ||
    !UUID.test(record.id) ||
    !NAME.test(record.sourceName) ||
    record.directory !==
      path.join(root, ...ROOT.split("/"), record.sourceName) ||
    record.target !== record.directory ||
    record.stage !==
      path.join(root, ...ROOT.split("/"), ".orphan-stage-" + record.id) ||
    !/^[a-f0-9]{64}$/.test(record.reviewToken) ||
    ![record.sourceIdentity, record.parentIdentity].every(
      (value) => typeof value === "string" && /^\[\d+,\d+\]$/.test(value)
    )
  )
    fail("遗留工作目录记录已损坏，请保留记录并检查");
  return record;
}
/** Reconcile only the private export namespace. Registered operations retain ownership even after completion. */
function claimed(db: SessionDatabase) {
  const names = new Set<string>();
  for (const row of db
    .prepare("SELECT operation_id FROM retained_recovery_exports")
    .all())
    names.add(String(row.operation_id).toLowerCase());
  return names;
}
function ownership(root: string, db: SessionDatabase) {
  const names = claimed(db),
    directory = path.join(root, ...ROOT.split("/"));
  const add = (filename: unknown) => {
    if (typeof filename !== "string")
      fail("工作目录归属记录已损坏，请保留现场并检查");
    const relative = path.relative(directory, filename);
    if (relative && !relative.includes(path.sep) && relative !== "..")
      names.add(relative.toLowerCase());
  };
  for (const row of db
    .prepare(
      "SELECT record FROM retained_replacements UNION ALL SELECT record FROM replacements"
    )
    .all()) {
    const record = JSON.parse(String(row.record));
    add(record.directory);
    add(record.stage);
  }
  for (const row of db
    .prepare("SELECT record FROM retained_recovery_storage")
    .all()) {
    const storage = JSON.parse(String(row.record));
    if (!Array.isArray(storage.plans))
      fail("历史工作目录归属记录已损坏，请保留现场并检查");
    for (const plan of storage.plans) {
      if (!UUID.test(plan.archiveId) || !UUID.test(plan.sourceId))
        fail("历史工作目录归属记录已损坏，请保留现场并检查");
      names.add(String(plan.sourceId).toLowerCase());
      names.add(String(plan.archiveId).toLowerCase());
      names.add((".workspace-stage-" + plan.archiveId).toLowerCase());
    }
  }
  return names;
}
/** Metadata-only review: no journal opens, WAL replay, content parsing or filesystem mutations. */
export async function inspectPrivateWorkspace(
  root: string,
  relativePath: string
): Promise<RepositoryOrphanWorkspace> {
  const filename = path.join(root, ...relativePath.split("/"));
  const name = path.basename(filename);
  const result: RepositoryOrphanWorkspace = {
    name,
    directory: filename,
    fileCount: 0,
    totalBytes: 0,
  };
  try {
    await applicationPath(root, relativePath);
    await direct(filename);
    const parent = await fs.lstat(path.dirname(filename)),
      source = await fs.lstat(filename);
    if (!source.isDirectory() || source.isSymbolicLink())
      fail("该路径包含链接或特殊文件，请保留并人工检查");
    const hash = createHash("sha256").update(
      JSON.stringify([relativePath, identity(parent), identity(source)])
    );
    let entries = 0;
    const visit = async (current: string, relative: string): Promise<void> => {
      if (++entries > 40000) fail("目录条目超过检查上限，请人工另存并检查");
      await applicationPath(
        root,
        relativePath + (relative ? "/" + relative : "")
      );
      const before = await fs.lstat(current);
      if (
        before.isSymbolicLink() ||
        (!before.isDirectory() && !before.isFile())
      )
        fail("目录内含链接或特殊文件，请保留并人工检查");
      hash.update(
        JSON.stringify([relative, before.isDirectory(), version(before)])
      );
      if (before.isDirectory()) {
        const children = await fs.opendir(current);
        const names: string[] = [];
        for await (const child of children) {
          if (names.length >= 40000 - entries)
            fail("目录条目超过检查上限，请人工另存并检查");
          relativeApplicationPath(child.name);
          names.push(child.name);
        }
        for (const child of names.sort())
          await visit(
            path.join(current, child),
            relative ? relative + "/" + child : child
          );
      } else {
        result.fileCount++;
        result.totalBytes += before.size;
        if (before.size > 2 * 1024 ** 3 || result.totalBytes > 4 * 1024 ** 3)
          fail("目录超过另存容量限制，请人工另存并检查");
      }
      if (version(before) !== version(await fs.lstat(current)))
        fail("检查期间目录内容已变化，请刷新后重试");
    };
    await visit(filename, "");
    if (identity(parent) !== identity(await fs.lstat(path.dirname(filename))))
      fail("工作目录的父路径已变化，请保留现场并检查");
    result.reviewToken = hash.digest("hex");
  } catch (error) {
    result.problem =
      error instanceof ToolRuntimeError
        ? error.message
        : "工作目录暂时无法检查，请关闭文件占用并刷新";
  }
  return result;
}
async function inspect(
  root: string,
  name: string
): Promise<RepositoryOrphanWorkspace> {
  if (!NAME.test(name))
    return {
      name,
      directory: path.join(root, ...ROOT.split("/"), name),
      fileCount: 0,
      totalBytes: 0,
      problem: "目录名称无法确认归属，请人工保留并检查",
    };
  return inspectPrivateWorkspace(root, ROOT + "/" + name);
}
export async function inspectOrphanWorkspaces(
  root: string,
  db: SessionDatabase
) {
  const result: {
    orphanCount?: number;
    orphans?: RepositoryOrphanWorkspace[];
    orphanProblem?: string;
  } = {};
  try {
    const directory = await applicationPath(root, ROOT);
    if (!(await stat(directory))) return result;
    await direct(directory);
    const known = ownership(root, db),
      names: string[] = [];
    let visited = 0;
    for await (const entry of await fs.opendir(directory)) {
      if (++visited > MAX_DIRECTORIES) {
        result.orphanProblem =
          "工作目录数量超过检查上限，请人工检查应用数据目录";
        break;
      }
      if (!known.has(entry.name.toLowerCase())) names.push(entry.name);
    }
    if (names.length) {
      result.orphanCount = names.length;
      result.orphans = [];
      for (const name of names.sort().slice(0, 64))
        result.orphans.push(await inspect(root, name));
    }
  } catch (error) {
    result.orphanProblem =
      error instanceof ToolRuntimeError
        ? error.message
        : "遗留工作目录暂时无法检查，请检查应用数据目录后刷新";
  }
  return result;
}
/** Explicitly register an unclaimed workspace as retained provenance. The normal export/verify/finish lifecycle owns all later deletion. */
export async function retainOrphanWorkspace(
  root: string,
  db: SessionDatabase,
  name: string,
  token: string,
  guard: () => void
) {
  if (
    typeof name !== "string" ||
    !NAME.test(name) ||
    typeof token !== "string" ||
    !/^[a-f0-9]{64}$/.test(token)
  )
    fail("请刷新遗留工作目录后重新确认");
  // Idempotent acknowledgement is never authority to touch a later recreated directory.
  const old = db
    .prepare(
      "SELECT record FROM retained_replacements WHERE json_extract(record,'$.kind')='orphan-workspace' AND json_extract(record,'$.sourceName')=?"
    )
    .get(name);
  if (old) {
    const record = parseOrphanWorkspace(root, JSON.parse(String(old.record)));
    if (record.reviewToken !== token)
      fail("该目录已有保留记录，请刷新后继续原记录");
    return;
  }
  if (ownership(root, db).has(name.toLowerCase()))
    fail("该工作目录仍属于已登记操作，请从原现场继续处理");
  const reviewed = await inspect(root, name);
  if (!reviewed.reviewToken || reviewed.reviewToken !== token)
    fail(reviewed.problem ?? "工作目录已变化，请刷新后重新确认");
  const source = reviewed.directory,
    parent = path.dirname(source);
  const sourceIdentity = identity(await fs.lstat(source)),
    parentIdentity = identity(await fs.lstat(parent));
  const stable = await inspect(root, name);
  if (stable.reviewToken !== token)
    fail(stable.problem ?? "工作目录已变化，请刷新后重新确认");
  // A private owner can outlive the missing outer registration. Read the owner receipt without replaying external side effects.
  await idleOrphanWorkspace(root, name);
  const confirmed = await inspect(root, name);
  if (confirmed.reviewToken !== token)
    fail(confirmed.problem ?? "工作目录已变化，请刷新后重新确认");
  await applicationPath(root, ROOT + "/" + name);
  await direct(source);
  if (
    identity(await fs.lstat(source)) !== sourceIdentity ||
    identity(await fs.lstat(parent)) !== parentIdentity
  )
    fail("工作目录路径已变化，请保留现场并刷新");
  const id = randomUUID(),
    record: OrphanWorkspaceRecord = {
      kind: "orphan-workspace",
      id,
      sourceName: name,
      directory: source,
      target: source,
      stage: path.join(parent, ".orphan-stage-" + id),
      sourceIdentity,
      parentIdentity,
      reviewToken: token,
    };
  if (await stat(record.stage)) fail("保留暂存路径已被占用，请保留现场并刷新");
  const review = createHash("sha256")
    .update(JSON.stringify(record))
    .digest("hex");
  guard();
  db.exec("BEGIN IMMEDIATE");
  try {
    if (ownership(root, db).has(name.toLowerCase()))
      fail("工作目录归属已变化，请刷新检查");
    db.prepare("INSERT INTO retained_recovery_decisions VALUES(?,?,?)").run(
      review,
      Date.now(),
      JSON.stringify({ kind: record.kind, reviewed })
    );
    db.prepare("INSERT INTO retained_replacements VALUES(?,?,?)").run(
      id,
      review,
      JSON.stringify(record)
    );
    guard();
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

/** Inspect private ownership before accepting a byte snapshot; accepted snapshots are never reopened. */
export async function idleOrphanWorkspace(root: string, name: string) {
  if (
    await stat(
      path.join(root, ...ROOT.split("/"), name, "transfers", "journal.sqlite")
    )
  ) {
    const journals = new FileReplacementJournals(
      root,
      undefined,
      ROOT + "/" + name + "/transfers"
    );
    try {
      await journals.assertPrivateQuiescent();
    } finally {
      await journals.close();
    }
  }
}
