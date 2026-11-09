// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolTaskSnapshot } from "./tools";

export const hasFileRecoveryError = (task: ToolTaskSnapshot) =>
  [
    "FILE_REPLACE_BACKUP_RETAINED",
    "FILE_MOVE_SOURCE_RETAINED",
    "FILE_TRANSFER_RECOVERY_REQUIRED",
  ].includes(task.error?.code ?? "");
export const needsFileRecovery = (task: ToolTaskSnapshot) =>
  hasFileRecoveryError(task) && task.fileRecoveryResolvedAt === undefined;
export const isFileTransferTask = (task: ToolTaskSnapshot) =>
  task.toolId === "aio-file-operator" &&
  ["copy_file", "move_file"].includes(task.method);
