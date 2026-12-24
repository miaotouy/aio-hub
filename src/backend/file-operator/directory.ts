// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { canonicalPath } from "../../background-runtime/host/file-security";
import { isDirectoryCreationMethod } from "../../shared/runtime/file-recovery";
import {
  ToolRecoveryError,
  ToolRuntimeError,
  type ToolCallContext,
} from "../tools/types";
import type {
  FileReplacementJournals,
  ReplacementEntries,
  ReplacementInfo,
  ReplacementOperation,
} from "./transfer-journal";
import {
  planTransferParents,
  createTransferParents,
  inspectTransferParents,
  removeTransferParents,
} from "./transfer-parents";

interface DirectoryAccess {
  guard(paths?: string[]): Promise<void>;
  paths?: ReadonlyMap<string, string>;
}
/** Directory creation owns only its recorded, initially absent path chain. Existing directories keep their contents. */
export async function createDirectory(
  method: string,
  filename: string,
  access: DirectoryAccess,
  context: ToolCallContext,
  journals: FileReplacementJournals,
  requireAbsent = false
) {
  if (!isDirectoryCreationMethod(method))
    throw new ToolRuntimeError("INVALID_ARGUMENTS", "目录创建方法无效");
  context.signal.throwIfAborted();
  await access.guard([filename]);
  const target = access.paths?.get(filename) ?? (await canonicalPath(filename));
  await journals.assertAvailable([target]);
  const plan = await planTransferParents(target, access, true);
  if (!plan) {
    if (requireAbsent)
      throw new ToolRuntimeError(
        "FILE_PATH_CHANGED",
        "目录已在操作期间创建，请检查后重新发起操作"
      );
    await access.guard([target]);
    return target;
  }
  const operation = await journals.begin({
    taskId: context.taskId,
    method,
    source: target,
    target,
    hadTarget: false,
    parent: plan.anchor,
    parentCreation: plan,
  });
  const owned = new Map<string, ReplacementInfo>();
  let committed = false,
    failure: { error: unknown } | undefined;
  try {
    await createTransferParents(plan, owned, operation, access);
    await access.guard([target]);
    if (
      (await inspectTransferParents(plan, owned)).length !== plan.paths.length
    )
      throw new ToolRuntimeError(
        "FILE_PATH_CHANGED",
        "目录创建期间路径已变化，请检查目录后重试"
      );
    operation.phase("committed");
    committed = true;
  } catch (error) {
    failure = { error };
  }
  if (!committed && !(await removeTransferParents(plan, owned))) {
    const retained = new ToolRecoveryError(
      "FILE_TRANSFER_RECOVERY_REQUIRED",
      "目录创建现场已保留，请检查目录与本次创建路径后处理",
      {
        sourcePath: target,
        targetPath: target,
        parentPaths: plan.paths,
        reason:
          failure?.error instanceof Error
            ? failure.error.message
            : String(failure?.error),
      }
    );
    operation.settle(retained);
    throw retained;
  }
  operation.finish();
  if (failure) throw failure.error;
  return target;
}

export async function recoverDirectoryCreation(
  operation: ReplacementOperation,
  entries: ReplacementEntries
): Promise<ToolRecoveryError> {
  const record = operation.record,
    plan = record.parentCreation!;
  const present = await inspectTransferParents(plan, entries.parents);
  const committed = record.phase === "committed";
  if (
    committed
      ? present.length !== plan.paths.length
      : !(await removeTransferParents(plan, entries.parents))
  )
    throw new ToolRuntimeError(
      "FILE_PATH_CHANGED",
      "创建目录有新增、修改或待确认内容，已保留现场"
    );
  return new ToolRecoveryError(
    "FILE_TRANSFER_RECOVERED",
    committed
      ? "目录创建已完成，中断后保留原目录与内容"
      : "目录创建中断，已清理本次创建的空目录",
    {
      sourcePath: record.source,
      targetPath: record.target,
      parentPaths: plan.paths,
      recovery: committed ? "published" : "rolledBack",
    }
  );
}
