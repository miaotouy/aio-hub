// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { assertArguments } from "../../backend/tools/types";
export const RECALL_BACKUP_HOST_METHOD = "recall.backupRun";
const commands = [
  "recall_export_backup",
  "recall_export_backups",
  "recall_import_backup",
  "recall_cancel_backup_operation",
] as const;
export function recallBackupRequest(value: unknown) {
  assertArguments(value);
  if (
    Object.keys(value).some(
      (key) => !["command", "args", "owner"].includes(key)
    ) ||
    typeof value.command !== "string" ||
    !(commands as readonly string[]).includes(value.command) ||
    !Number.isSafeInteger(value.owner) ||
    (value.owner as number) < 0
  )
    throw Error("备份请求无效");
  assertArguments(value.args);
  return {
    command: value.command,
    args: value.args,
    owner: value.owner as number,
  };
}
