// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { applicationPath } from "../../background-runtime/host/application-files";
import {
  LEGACY_TRANSFER_ROOTS,
  type RepositoryLegacyTransfer,
  type RepositoryRestoreCommand,
  type RepositoryFileRestoreCommand,
} from "../../shared/runtime/repository-archive";
import type { SessionDatabase } from "../chat/database";
import { ToolRuntimeError } from "../tools/types";
import type { OrphanWorkspaceRecord } from "./retained-orphans";
import { inspectPrivateWorkspace } from "./retained-orphans";
import { direct, identity, stat } from "./retained-export";
export type LegacyTransferSource = keyof typeof LEGACY_TRANSFER_ROOTS;
export interface LegacyTransferRecord extends Omit<
  OrphanWorkspaceRecord,
  "kind"
> {
  kind: "legacy-transfer";
  sourceName: LegacyTransferSource;
}
function fail(message: string): never {
  throw new ToolRuntimeError("REPOSITORY_LEGACY_TRANSFER_RETAINED", message);
}
export function parseLegacyTransfer(
  root: string,
  value: unknown
): LegacyTransferRecord {
  if (!value || typeof value !== "object" || Array.isArray(value))
    fail("旧暂存来源记录已损坏，请保留现场并检查");
  const record = value as LegacyTransferRecord;
  const relative = Object.prototype.hasOwnProperty.call(
    LEGACY_TRANSFER_ROOTS,
    record.sourceName
  )
    ? LEGACY_TRANSFER_ROOTS[record.sourceName]
    : undefined;
  if (
    !relative ||
    record.kind !== "legacy-transfer" ||
    !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(record.id) ||
    record.directory !== path.join(root, ...relative.split("/")) ||
    record.target !== record.directory ||
    record.stage !==
      path.join(
        root,
        "backend/repository-restores",
        ".legacy-stage-" + record.id
      ) ||
    typeof record.reviewToken !== "string" ||
    !/^[a-f0-9]{64}$/.test(record.reviewToken) ||
    ![record.sourceIdentity, record.parentIdentity].every(
      (value) => typeof value === "string" && /^\[\d+,\d+\]$/.test(value)
    )
  )
    fail("旧暂存来源记录已损坏，请保留现场并检查");
  return record;
}
function records(root: string, db: SessionDatabase) {
  return db
    .prepare(
      "SELECT record FROM retained_replacements WHERE json_extract(record,'$.kind')='legacy-transfer'"
    )
    .all()
    .map((row) => parseLegacyTransfer(root, JSON.parse(String(row.record))));
}
/** Whole old namespaces preserve opaque import bytes and compatibility exports without guessing file-level provenance. */
export async function inspectLegacyTransfers(
  root: string,
  db: SessionDatabase
) {
  const result: {
    legacyTransferCount?: number;
    legacyTransfers?: RepositoryLegacyTransfer[];
    legacyTransferProblem?: string;
  } = {};
  try {
    const known = new Set(records(root, db).map((record) => record.sourceName));
    const pending: RepositoryLegacyTransfer[] = [];
    for (const [name, relative] of Object.entries(LEGACY_TRANSFER_ROOTS)) {
      if (known.has(name as LegacyTransferSource)) continue;
      const filename = path.join(root, ...relative.split("/"));
      try {
        await applicationPath(root, relative);
        if (!(await stat(filename))) continue;
        pending.push({
          ...(await inspectPrivateWorkspace(root, relative)),
          name: name as LegacyTransferSource,
        });
      } catch (error) {
        pending.push({
          name: name as LegacyTransferSource,
          directory: filename,
          fileCount: 0,
          totalBytes: 0,
          problem:
            error instanceof Error
              ? error.message
              : "旧暂存目录无法检查，请保留并人工核对",
        });
      }
    }
    if (pending.length) {
      result.legacyTransferCount = pending.length;
      result.legacyTransfers = pending;
    }
  } catch {
    result.legacyTransferProblem =
      "旧暂存归属暂时无法检查，请保留恢复日志并刷新";
  }
  return result;
}
export async function retainLegacyTransfer(
  root: string,
  db: SessionDatabase,
  name: string,
  token: string,
  guard: () => void
) {
  if (
    !Object.prototype.hasOwnProperty.call(LEGACY_TRANSFER_ROOTS, name) ||
    !/^[a-f0-9]{64}$/.test(token)
  )
    fail("请刷新旧暂存目录后重新确认");
  const old = records(root, db).find((record) => record.sourceName === name);
  if (old) {
    if (old.reviewToken !== token)
      fail("该旧暂存目录已有保留记录，请刷新后继续原记录");
    return;
  }
  const sourceName = name as LegacyTransferSource,
    relative = LEGACY_TRANSFER_ROOTS[sourceName];
  const directory = await applicationPath(root, relative);
  await direct(directory);
  const source = await fs.lstat(directory),
    parent = await fs.lstat(path.dirname(directory));
  const reviewed = await inspectPrivateWorkspace(root, relative);
  if (reviewed.reviewToken !== token)
    fail(reviewed.problem ?? "旧暂存目录已变化，请刷新后重新确认");
  const id = randomUUID(),
    record: LegacyTransferRecord = {
      kind: "legacy-transfer",
      id,
      sourceName,
      directory,
      target: directory,
      stage: path.join(
        root,
        "backend/repository-restores",
        ".legacy-stage-" + id
      ),
      sourceIdentity: identity(source),
      parentIdentity: identity(parent),
      reviewToken: token,
    };
  if (await stat(record.stage)) fail("保留暂存路径已被占用，请保留现场并刷新");
  const confirmed = await inspectPrivateWorkspace(root, relative);
  if (
    confirmed.reviewToken !== token ||
    identity(await fs.lstat(directory)) !== record.sourceIdentity ||
    identity(await fs.lstat(path.dirname(directory))) !== record.parentIdentity
  )
    fail(confirmed.problem ?? "旧暂存路径已变化，请保留现场并刷新");
  const review = createHash("sha256")
    .update(JSON.stringify(record))
    .digest("hex");
  guard();
  db.exec("BEGIN IMMEDIATE");
  try {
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
/** Receipt replay runs before this admission check; new imports cannot consume a namespace already handed to recovery. */
export function assertLegacyTransferOpen(
  root: string,
  db: SessionDatabase,
  command: RepositoryRestoreCommand | RepositoryFileRestoreCommand
) {
  const paths = [
    command.files,
    ...("sessions" in command
      ? [
          command.sessions,
          command.tools,
          ...Object.values(command.domains ?? {}),
        ]
      : []),
  ].filter((value): value is string => typeof value === "string");
  for (const record of records(root, db)) {
    const prefix = LEGACY_TRANSFER_ROOTS[record.sourceName] + "/";
    if (paths.some((value) => value.startsWith(prefix)))
      fail("旧暂存已登记保留，请重新选择配置包发起新的导入");
  }
}
