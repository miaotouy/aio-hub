// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { bunSnippetMethod } from "./process-settings";
import type { ToolTaskSnapshot } from "./tools";

export const hasFileRecoveryError = (task: ToolTaskSnapshot) =>
  [
    "FILE_REPLACE_BACKUP_RETAINED",
    "FILE_MOVE_SOURCE_RETAINED",
    "FILE_TRANSFER_RECOVERY_REQUIRED",
  ].includes(task.error?.code ?? "");
export const needsFileRecovery = (task: ToolTaskSnapshot) =>
  hasFileRecoveryError(task) && task.fileRecoveryResolvedAt === undefined;
export const DIRECTORY_CREATION_METHODS = [
  "create_directory",
  "get_working_directory",
] as const;
export const isDirectoryCreationMethod = (method: string) =>
  (DIRECTORY_CREATION_METHODS as readonly string[]).includes(method);
export const FILE_RECOVERY_METHODS = [
  ...DIRECTORY_CREATION_METHODS,
  "copy_file",
  "move_file",
  "write_file",
  "append_file",
  "apply_diff",
] as const;
export const isRecoverableFileTask = (task: ToolTaskSnapshot) =>
  (task.toolId === "aio-file-operator" &&
    (task.method === "transfer" ||
      task.method === "write" ||
      (FILE_RECOVERY_METHODS as readonly string[]).includes(task.method))) ||
  (task.toolId === "process" &&
    ["run", "shell", bunSnippetMethod].includes(task.method)) ||
  (task.toolId === "agent-imports" && task.method === "import") ||
  (task.toolId === "agent-copies" && task.method === "copy") ||
  (task.toolId === "agent-preset-assets" && task.method === "import") ||
  (task.toolId === "agent-assets" &&
    ["import", "restore"].includes(task.method));
