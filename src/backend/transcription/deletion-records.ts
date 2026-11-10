// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { stableJson } from "../../shared/runtime/json";
import type { JsonValue } from "../../shared/runtime/tools";
import type {
  TranscriptionResultDelete,
  TranscriptionResultDeletion,
} from "../../shared/transcription/results";
export const deletionFingerprint = (command: TranscriptionResultDelete) =>
  createHash("sha256")
    .update(stableJson(command as unknown as JsonValue))
    .digest("hex");
export function deletionRecord(value: unknown): TranscriptionResultDeletion {
  const record = value as TranscriptionResultDeletion,
    command = record?.command,
    target = record?.target,
    receipt = record?.receipt;
  const id = (v: unknown) =>
    typeof v === "string" && /^[a-zA-Z0-9_-]{1,256}$/.test(v);
  const revision = (v: unknown) =>
    typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
  if (
    !record ||
    typeof record !== "object" ||
    !command ||
    Object.keys(command).some(
      (key) => !["assetId", "operationId", "expectedRevision"].includes(key)
    ) ||
    !id(command.assetId) ||
    !id(command.operationId) ||
    !revision(command.expectedRevision) ||
    record.fingerprint !== deletionFingerprint(command) ||
    !target ||
    typeof target.root !== "string" ||
    !target.root ||
    target.root.length > 4096 ||
    typeof target.directory !== "string" ||
    !/^derived\/[a-zA-Z0-9_-]+\/[a-zA-Z0-9_-]+\/[a-zA-Z0-9_-]+$/.test(
      target.directory
    ) ||
    target.directory.split("/")[3] !== command.assetId ||
    !Number.isSafeInteger(record.createdAt) ||
    record.createdAt < 0 ||
    !["pending", "completed", "interrupted"].includes(record.status) ||
    (record.status === "completed"
      ? !receipt ||
        receipt.assetId !== command.assetId ||
        !revision(receipt.revision) ||
        receipt.text !== null ||
        receipt.info !== undefined
      : receipt !== undefined)
  )
    throw Error("转写删除记录损坏，原记录已保留，请检查数据目录");
  return record;
}
