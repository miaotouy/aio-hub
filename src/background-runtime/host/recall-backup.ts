// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { assertArguments } from "../../backend/tools/types";
const fields = {
  recall_list_bases: [],
  _recall_backup_prepare_export: ["recallId"],
  _recall_backup_discard_export: ["token"],
  _recall_backup_export: ["token", "targetDirectory", "appVersion", "assets"],
  _recall_backup_finish_batch: [
    "targetDirectory",
    "exportedAt",
    "succeeded",
    "failed",
    "cancelled",
    "appVersion",
  ],
  _recall_backup_prepare_import: ["sourcePath", "sourceEntry", "options"],
  _recall_backup_discard_import: ["token"],
  _recall_backup_commit_import: ["token", "assetMap"],
} as const;
export interface NativeRecallBackupRequest {
  command: keyof typeof fields;
  args: Record<string, unknown>;
}
export function nativeRecallBackupRequest(
  value: unknown
): NativeRecallBackupRequest {
  assertArguments(value);
  if (
    Object.keys(value).some((key) => !["command", "args"].includes(key)) ||
    typeof value.command !== "string" ||
    !Object.prototype.hasOwnProperty.call(fields, value.command)
  )
    throw Error("备份会话请求无效");
  assertArguments(value.args);
  const command = value.command as keyof typeof fields;
  const allowed: readonly string[] = fields[command];
  if (Object.keys(value.args).some((key) => !allowed.includes(key)))
    throw Error("备份会话参数无效");
  return { command, args: value.args };
}
export interface NativeRecallBackupPort {
  run(command: string, args: Record<string, unknown>): Promise<unknown>;
}
