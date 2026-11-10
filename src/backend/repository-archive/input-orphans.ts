// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { applicationPath } from "../../background-runtime/host/application-files";
import {
  REPOSITORY_INPUT_ROOT,
  type RepositoryOrphanInput,
} from "../../shared/runtime/repository-archive";
import type { SessionDatabase } from "../chat/database";
import { ToolRuntimeError } from "../tools/types";
import { parseRetainedInput, type RetainedInputRecord } from "./input-recovery";
import { inspectPrivateWorkspace } from "./retained-orphans";
import { direct, identity, stat } from "./retained-export";

const UUID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const metadata = new Set([
  "journal.sqlite",
  "journal.sqlite-wal",
  "journal.sqlite-shm",
  "journal.sqlite-journal",
]);
function fail(message: string): never {
  throw new ToolRuntimeError("REPOSITORY_INPUT_RETAINED", message);
}
export function createInputOrphanTable(db: SessionDatabase) {
  db.exec(
    "CREATE TABLE IF NOT EXISTS input_orphan_handoffs(name TEXT PRIMARY KEY,record TEXT NOT NULL,registered INTEGER NOT NULL CHECK(registered IN (0,1)))"
  );
}
function receipt(root: string, row: Record<string, unknown>) {
  const record = parseRetainedInput(root, JSON.parse(String(row.record)));
  if (
    record.sourceName !== row.name ||
    ![0, 1].includes(Number(row.registered))
  )
    fail("遗留输入登记记录已损坏，请保留现场并检查");
  return record;
}
function ownership(
  root: string,
  db: SessionDatabase,
  retained: RetainedInputRecord[]
) {
  const names = new Set<string>();
  const add = (record: RetainedInputRecord) => {
    parseRetainedInput(root, record);
    names.add(record.sourceName.toLowerCase());
    names.add(path.basename(record.stage).toLowerCase());
  };
  // Every original reservation remains a permanent fence, including completed imports and later recreated paths.
  for (const row of db
    .prepare("SELECT operation_id,record FROM inputs")
    .all()) {
    const record = JSON.parse(String(row.record));
    if (
      !UUID.test(String(row.operation_id)) ||
      record.operationId !== row.operation_id
    )
      fail("输入归属记录已损坏，请保留现场并检查");
    names.add(record.operationId.toLowerCase());
    if (record.handoff) add(record.handoff);
  }
  for (const row of db
    .prepare("SELECT name,record,registered FROM input_orphan_handoffs")
    .all())
    add(receipt(root, row));
  for (const record of retained) add(record);
  return names;
}
/** Check opaque bytes through metadata only; discovery never opens a staged SQLite or executes a private journal. */
export async function inspectUnregisteredInputs(
  root: string,
  db: SessionDatabase,
  retained: RetainedInputRecord[]
) {
  const result: {
    inputOrphanCount?: number;
    inputOrphans?: RepositoryOrphanInput[];
    inputOrphanProblem?: string;
  } = {};
  try {
    const directory = await applicationPath(root, REPOSITORY_INPUT_ROOT);
    await direct(directory);
    const known = ownership(root, db, retained);
    const pendingCount = Number(
      db
        .prepare(
          "SELECT COUNT(*) AS n FROM input_orphan_handoffs WHERE registered=0"
        )
        .get()!.n
    );
    const pending: RepositoryOrphanInput[] = db
      .prepare(
        "SELECT name,record,registered FROM input_orphan_handoffs WHERE registered=0 ORDER BY rowid LIMIT 64"
      )
      .all()
      .map((row) => {
        const record = receipt(root, row);
        return {
          name: record.sourceName,
          directory: record.directory,
          fileCount: 0,
          totalBytes: 0,
          reviewToken: record.reviewToken,
          registrationPending: true,
        };
      });
    const names: string[] = [];
    let visited = 0;
    for await (const entry of await fs.opendir(directory)) {
      if (++visited > 4096) {
        result.inputOrphanProblem =
          "导入目录数量超过检查上限，请人工检查应用数据目录";
        break;
      }
      if (
        !metadata.has(entry.name.toLowerCase()) &&
        !known.has(entry.name.toLowerCase())
      )
        names.push(entry.name);
    }
    if (!pendingCount && !names.length) return result;
    result.inputOrphanCount = pendingCount + names.length;
    result.inputOrphans = pending.slice(0, 64);
    for (const name of names.sort().slice(0, 64 - result.inputOrphans.length)) {
      const filename = path.join(directory, name);
      result.inputOrphans.push(
        UUID.test(name)
          ? await inspectPrivateWorkspace(
              root,
              REPOSITORY_INPUT_ROOT + "/" + name
            )
          : {
              name,
              directory: filename,
              fileCount: 0,
              totalBytes: 0,
              problem: "目录名称无法确认归属，请按路径人工保留并检查",
            }
      );
    }
  } catch (error) {
    result.inputOrphanProblem =
      error instanceof ToolRuntimeError
        ? error.message
        : "遗留导入目录暂时无法检查，请保留应用数据后刷新";
  }
  return result;
}
/** This receipt captures provenance, never a guessed host PID or an inferred import result. */
export async function reviewInputDirectory(
  root: string,
  name: string,
  token: string
): Promise<RetainedInputRecord> {
  if (!UUID.test(name) || !/^[a-f0-9]{64}$/.test(token))
    fail("请刷新遗留导入目录后重新确认");
  const relative = REPOSITORY_INPUT_ROOT + "/" + name;
  const directory = await applicationPath(root, relative);
  await direct(directory);
  const before = await stat(directory);
  if (!before?.isDirectory() || before.isSymbolicLink())
    fail("导入路径已变化，请保留现场并刷新");
  const parentIdentity = identity(await fs.lstat(path.dirname(directory)));
  const inspected = await inspectPrivateWorkspace(root, relative);
  if (inspected.reviewToken !== token)
    fail(inspected.problem ?? "导入暂存已变化，请刷新后重新确认");
  const id = randomUUID(),
    record: RetainedInputRecord = {
      kind: "import-input",
      id,
      sourceName: name,
      directory,
      target: directory,
      stage: path.join(path.dirname(directory), ".input-stage-" + id),
      sourceIdentity: identity(before),
      parentIdentity,
      reviewToken: token,
    };
  if (await stat(record.stage)) fail("移交暂存路径已被占用，请保留现场并刷新");
  const confirmed = await inspectPrivateWorkspace(root, relative);
  if (
    confirmed.reviewToken !== token ||
    identity(await fs.lstat(directory)) !== record.sourceIdentity ||
    identity(await fs.lstat(path.dirname(directory))) !== parentIdentity
  )
    fail(confirmed.problem ?? "导入暂存已变化，请刷新后重新确认");
  return record;
}
/** Reserve the name durably before crossing into the recovery ledger; failed registration stays visible and cannot be recycled. */
export async function retainUnregisteredInput(
  root: string,
  db: SessionDatabase,
  name: string,
  token: string,
  retained: RetainedInputRecord[],
  register: (record: RetainedInputRecord) => Promise<void>,
  guard: () => void
) {
  const old = db
    .prepare(
      "SELECT name,record,registered FROM input_orphan_handoffs WHERE name=?"
    )
    .get(name);
  let record = old
    ? receipt(root, old)
    : retained.find((record) => record.sourceName === name);
  if (!record) {
    if (ownership(root, db, retained).has(name.toLowerCase()))
      fail("该输入路径已有归属，请从原现场继续处理");
    record = {
      ...(await reviewInputDirectory(root, name, token)),
      origin: "unregistered",
    };
  }
  if (record.reviewToken !== token)
    fail("该目录已有登记请求，请刷新后继续原记录");
  if (!old) {
    guard();
    db.prepare("INSERT INTO input_orphan_handoffs VALUES(?,?,0)").run(
      name,
      JSON.stringify(record)
    );
  }
  guard();
  await register(record);
  guard();
  db.prepare("UPDATE input_orphan_handoffs SET registered=1 WHERE name=?").run(
    name
  );
}
