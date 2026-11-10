// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import path from "node:path";
import { createHash } from "node:crypto";
import { REPOSITORY_INPUT_ROOT } from "../../shared/runtime/repository-archive";
import type { SessionDatabase } from "../chat/database";
import { ToolRuntimeError } from "../tools/types";
import type { OrphanWorkspaceRecord } from "./retained-orphans";

export interface RetainedInputRecord extends Omit<
  OrphanWorkspaceRecord,
  "kind"
> {
  kind: "import-input";
  origin?: "unregistered";
}
const UUID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
function invalid(): never {
  throw new ToolRuntimeError(
    "REPOSITORY_INPUT_RETAINED",
    "导入暂存移交记录已变化，请保留现场并刷新检查"
  );
}
export function parseRetainedInput(
  root: string,
  value: unknown
): RetainedInputRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
  const record = value as RetainedInputRecord;
  const parent = path.join(root, ...REPOSITORY_INPUT_ROOT.split("/"));
  if (
    record.kind !== "import-input" ||
    (record.origin !== undefined && record.origin !== "unregistered") ||
    !UUID.test(record.id) ||
    !UUID.test(record.sourceName) ||
    record.directory !== path.join(parent, record.sourceName) ||
    record.target !== record.directory ||
    record.stage !== path.join(parent, ".input-stage-" + record.id) ||
    typeof record.reviewToken !== "string" ||
    !/^[a-f0-9]{64}$/.test(record.reviewToken) ||
    ![record.sourceIdentity, record.parentIdentity].every(
      (value) => typeof value === "string" && /^\[\d+,\d+\]$/.test(value)
    )
  )
    invalid();
  return record;
}
/** The input ledger relinquishes cleanup first. Registering its immutable receipt is copy-only and replay-safe. */
export function registerRetainedInput(
  root: string,
  db: SessionDatabase,
  value: RetainedInputRecord,
  guard: () => void
) {
  const record = parseRetainedInput(root, value),
    text = JSON.stringify(record);
  const old = db
    .prepare("SELECT record FROM retained_replacements WHERE id=?")
    .get(record.id);
  if (old) {
    if (String(old.record) !== text) invalid();
    return;
  }
  const claimed = db
    .prepare(
      "SELECT id FROM retained_replacements WHERE json_extract(record,'$.kind')='import-input' AND json_extract(record,'$.sourceName')=?"
    )
    .get(record.sourceName);
  if (claimed) invalid();
  const review = createHash("sha256").update(text).digest("hex");
  guard();
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare("INSERT INTO retained_recovery_decisions VALUES(?,?,?)").run(
      review,
      Date.now(),
      JSON.stringify({
        kind: record.kind,
        input: record.sourceName,
        reviewToken: record.reviewToken,
      })
    );
    db.prepare("INSERT INTO retained_replacements VALUES(?,?,?)").run(
      record.id,
      review,
      text
    );
    guard();
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
