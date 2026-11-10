// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { assetPath, type AssetStore, type CatalogEntry } from "./asset-store";
import { writeAtomic } from "../host/application-files";
import { transcriptionResultPath } from "../host/transcription-result";
import { ToolRuntimeError } from "../../backend/tools/types";
import { stableJson } from "../../shared/runtime/json";
import type { JsonValue } from "../../shared/runtime/tools";
import { createTextDecoder } from "../../utils/encoding-core";
import type {
  TranscriptionResultReceipt,
  TranscriptionResultSnapshot,
  TranscriptionResultSave,
  TranscriptionResultDelete,
  TranscriptionResultDeleteTarget,
} from "../../shared/transcription/results";
interface EditState {
  version: 1;
  generation: string;
  cleanup?: string;
  operations: {
    id: string;
    fingerprint: string;
    receipt: TranscriptionResultReceipt;
  }[];
}
const sha = (value: string | Uint8Array) =>
  createHash("sha256").update(value).digest("hex");
const hash = (value: unknown) =>
  sha(stableJson(JSON.parse(JSON.stringify(value)) as JsonValue));
const invalid = () => {
  throw new ToolRuntimeError(
    "TRANSCRIPTION_RESULT_INVALID",
    "转写结果参数无效，请重新加载后重试"
  );
};
const isId = (value: unknown): value is string =>
  typeof value === "string" && /^[a-zA-Z0-9_-]{1,256}$/.test(value);
export function resultSave(
  value: Record<string, unknown>
): TranscriptionResultSave {
  if (
    Object.keys(value).some(
      (k) => !["operationId", "assetId", "expectedRevision", "text"].includes(k)
    ) ||
    !isId(value.operationId) ||
    !isId(value.assetId) ||
    typeof value.expectedRevision !== "string" ||
    !/^[a-f0-9]{64}$/.test(value.expectedRevision) ||
    typeof value.text !== "string" ||
    Buffer.byteLength(value.text) > 32 * 1024 * 1024
  )
    invalid();
  return value as unknown as TranscriptionResultSave;
}
function state(entry: CatalogEntry): EditState | undefined {
  const value = (entry as CatalogEntry & { _transcriptionEdits?: EditState })
    ._transcriptionEdits;
  if (
    value !== undefined &&
    (!value ||
      value.version !== 1 ||
      !isId(value.generation) ||
      (value.cleanup !== undefined && !isId(value.cleanup)) ||
      !Array.isArray(value.operations) ||
      value.operations.length > 128 ||
      value.operations.some(
        (op) =>
          !op ||
          !isId(op.id) ||
          typeof op.fingerprint !== "string" ||
          !/^[a-f0-9]{64}$/.test(op.fingerprint) ||
          !op.receipt ||
          op.receipt.assetId !== entry.id ||
          typeof op.receipt.revision !== "string" ||
          !/^[a-f0-9]{64}$/.test(op.receipt.revision)
      ))
  )
    throw new ToolRuntimeError(
      "TRANSCRIPTION_RESULT_STORAGE",
      "转写保存记录损坏，原文件已保留，请检查资产目录"
    );
  return value;
}
async function body(store: AssetStore, entry: CatalogEntry) {
  const info = entry.derived?.transcription;
  if (!info?.path) return { info, bytes: null };
  const canonical = transcriptionResultPath(entry),
    parent = path.posix.dirname(canonical);
  if (
    info.path !== canonical &&
    !(
      path.posix.dirname(info.path) === parent &&
      /^transcription-edit-[a-zA-Z0-9_-]{1,256}[.]md$/.test(
        path.posix.basename(info.path)
      )
    )
  )
    throw new ToolRuntimeError(
      "TRANSCRIPTION_RESULT_STORAGE",
      "转写结果路径与当前资产不匹配，请检查原记录"
    );
  const filename = await assetPath(store.root, info.path),
    file = await fs.open(filename, "r");
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 32 * 1024 * 1024)
      throw new ToolRuntimeError(
        "TRANSCRIPTION_RESULT_STORAGE",
        "转写正文需为 32 MiB 内的普通文件"
      );
    const bytes = Buffer.alloc(stat.size + 1);
    let size = 0;
    while (size < bytes.length) {
      const part = await file.read(bytes, size, bytes.length - size, null);
      if (!part.bytesRead) break;
      size += part.bytesRead;
    }
    const after = await file.stat();
    await assetPath(store.root, info.path);
    if (
      size !== stat.size ||
      after.size !== stat.size ||
      after.mtimeMs !== stat.mtimeMs
    )
      throw new ToolRuntimeError(
        "TRANSCRIPTION_RESULT_CONFLICT",
        "转写正文已有外部更新，请重新加载后重试"
      );
    return { info, bytes: bytes.subarray(0, size) };
  } finally {
    await file.close();
  }
}
function resultEntry(store: AssetStore, assetId: string): CatalogEntry {
  const entry = store.entries.get(assetId);
  if (!entry)
    throw new ToolRuntimeError(
      "TRANSCRIPTION_ASSET_MISSING",
      "资产已移除，请重新选择资产"
    );
  return entry;
}
export async function readResult(
  store: AssetStore,
  assetId: string
): Promise<TranscriptionResultSnapshot> {
  const entry = resultEntry(store, assetId),
    { info, bytes } = await body(store, entry);
  return {
    assetId,
    revision: hash([
      store.root,
      entry.path,
      info ?? null,
      bytes === null ? null : sha(bytes),
      state(entry)?.generation ?? null,
    ]),
    text: bytes === null ? null : createTextDecoder(console).smartDecode(bytes),
    ...(info ? { info: structuredClone(info) } : {}),
  };
}
export function replayResult(
  store: AssetStore,
  command: TranscriptionResultSave
): TranscriptionResultSnapshot | undefined {
  const prior = state(resultEntry(store, command.assetId))?.operations.find(
    (op) => op.id === command.operationId
  );
  if (!prior) return;
  if (prior.fingerprint !== hash(command))
    throw new ToolRuntimeError(
      "TRANSCRIPTION_RESULT_OPERATION_CONFLICT",
      "该保存标识已用于其他编辑，请保留当前草稿并重新加载"
    );
  return { ...structuredClone(prior.receipt), text: command.text };
}
/** The immutable body is prepared first. One atomic catalog replacement commits the pointer and receipt. */
export async function saveResult(
  store: AssetStore,
  command: TranscriptionResultSave
): Promise<TranscriptionResultSnapshot> {
  const replay = replayResult(store, command);
  if (replay) return replay;
  const current = await readResult(store, command.assetId);
  if (current.revision !== command.expectedRevision)
    throw new ToolRuntimeError(
      "TRANSCRIPTION_RESULT_CONFLICT",
      "转写内容已在其他窗口更新，请保留当前编辑并重新加载"
    );
  const entry = structuredClone(resultEntry(store, command.assetId)),
    previous = state(entry),
    generation = randomUUID();
  const relative =
    path.posix.dirname(transcriptionResultPath(entry)) +
    "/transcription-edit-" +
    generation +
    ".md";
  await writeAtomic(await assetPath(store.root, relative), command.text, 0o600);
  await assetPath(store.root, relative);
  const info = {
    path: relative,
    updatedAt: new Date().toISOString(),
    provider: entry.derived?.transcription?.provider || "manual",
    ...(command.text.trim() ? {} : { warning: "手动保存的内容为空" }),
  };
  const receipt: TranscriptionResultReceipt = {
    assetId: entry.id,
    revision: hash([
      store.root,
      entry.path,
      info,
      sha(command.text),
      generation,
    ]),
    info,
  };
  entry.derived = { ...entry.derived, transcription: info };
  (
    entry as CatalogEntry & { _transcriptionEdits: EditState }
  )._transcriptionEdits = {
    version: 1,
    generation,
    operations: [
      ...(previous?.operations ?? []),
      { id: command.operationId, fingerprint: hash(command), receipt },
    ].slice(-128),
  };
  // A direct external change must not be overwritten after preparing the new immutable file.
  if ((await readResult(store, entry.id)).revision !== current.revision)
    throw new ToolRuntimeError(
      "TRANSCRIPTION_RESULT_CONFLICT",
      "转写正文已有外部更新，请保留编辑并重新加载"
    );
  await store.save(new Map(store.entries).set(entry.id, entry));
  return { ...receipt, text: command.text };
}

export function resultDelete(
  value: Record<string, unknown>
): TranscriptionResultDelete {
  if (
    Object.keys(value).some(
      (key) => !["operationId", "assetId", "expectedRevision"].includes(key)
    ) ||
    !isId(value.operationId) ||
    !isId(value.assetId) ||
    typeof value.expectedRevision !== "string" ||
    !/^[a-f0-9]{64}$/.test(value.expectedRevision)
  )
    invalid();
  return value as unknown as TranscriptionResultDelete;
}
export async function prepareResultDelete(
  store: AssetStore,
  command: TranscriptionResultDelete
): Promise<TranscriptionResultDeleteTarget> {
  const prior = state(resultEntry(store, command.assetId))?.operations.find(
    (op) => op.id === command.operationId
  );
  if (prior)
    throw new ToolRuntimeError(
      "TRANSCRIPTION_RESULT_OPERATION_CONFLICT",
      "该删除标识已有操作回执，请重新加载后确认删除"
    );
  const snapshot = await readResult(store, command.assetId);
  if (snapshot.revision !== command.expectedRevision)
    throw new ToolRuntimeError(
      "TRANSCRIPTION_RESULT_CONFLICT",
      "转写内容已有更新，请重新加载后确认删除"
    );
  return {
    root: store.root,
    directory: path.posix.dirname(
      transcriptionResultPath(resultEntry(store, command.assetId))
    ),
  };
}
function deleteScope(
  store: AssetStore,
  command: TranscriptionResultDelete,
  target: TranscriptionResultDeleteTarget
) {
  if (
    !target ||
    target.root !== store.root ||
    typeof target.directory !== "string" ||
    !/^derived\/[a-zA-Z0-9_-]+\/[a-zA-Z0-9_-]+\/[a-zA-Z0-9_-]+$/.test(
      target.directory
    ) ||
    path.posix.basename(target.directory) !== command.assetId
  )
    throw new ToolRuntimeError(
      "TRANSCRIPTION_RESULT_DELETE_SCOPE",
      "资产目录已切换，请切回原目录后重试删除"
    );
  const entry = store.entries.get(command.assetId);
  if (
    entry &&
    path.posix.dirname(transcriptionResultPath(entry)) !== target.directory
  )
    throw new ToolRuntimeError(
      "TRANSCRIPTION_RESULT_DELETE_SCOPE",
      "资产路径已更新，请恢复原路径后重试删除"
    );
  return entry;
}
/** Commit the absence and its receipt before touching any previously published body. */
export async function removeResult(
  store: AssetStore,
  command: TranscriptionResultDelete,
  target: TranscriptionResultDeleteTarget
): Promise<TranscriptionResultSnapshot> {
  const found = deleteScope(store, command, target);
  if (!found)
    return {
      assetId: command.assetId,
      revision: hash([target, command.operationId, "missing"]),
      text: null,
    };
  const previous = state(found),
    prior = previous?.operations.find((op) => op.id === command.operationId);
  if (prior) {
    if (prior.fingerprint !== hash(command))
      throw new ToolRuntimeError(
        "TRANSCRIPTION_RESULT_OPERATION_CONFLICT",
        "该删除标识已用于其他操作，请重新加载后确认删除"
      );
    return { ...structuredClone(prior.receipt), text: null };
  }
  const entry = structuredClone(found),
    generation = randomUUID();
  if (entry.derived) {
    delete entry.derived.transcription;
    if (!Object.keys(entry.derived).length) delete entry.derived;
  }
  const receipt = {
    assetId: entry.id,
    revision: hash([store.root, entry.path, null, null, generation]),
  };
  (
    entry as CatalogEntry & { _transcriptionEdits: EditState }
  )._transcriptionEdits = {
    version: 1,
    generation,
    cleanup: command.operationId,
    operations: [
      ...(previous?.operations ?? []),
      { id: command.operationId, fingerprint: hash(command), receipt },
    ].slice(-128),
  };
  await store.save(new Map(store.entries).set(entry.id, entry));
  return { ...receipt, text: null };
}
/** The durable absence remains retryable if a body or final cleanup checkpoint cannot be removed. */
export async function cleanupResultDelete(
  store: AssetStore,
  command: TranscriptionResultDelete,
  target: TranscriptionResultDeleteTarget
) {
  const entry = deleteScope(store, command, target),
    pending = entry && state(entry)?.cleanup;
  if (entry && !pending) return;
  if (pending && pending !== command.operationId)
    throw new ToolRuntimeError(
      "TRANSCRIPTION_RESULT_DELETE_PENDING",
      "请先确认已有的转写删除"
    );
  const directory = await assetPath(store.root, target.directory);
  let files;
  try {
    files = await fs.opendir(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  if (files)
    for await (const file of files) {
      if (
        file.name !== "transcription.md" &&
        !/^transcription-edit-[a-zA-Z0-9_-]{1,256}[.]md$/.test(file.name)
      )
        continue;
      const relative = target.directory + "/" + file.name;
      if (
        [...store.entries.values()].some((asset) =>
          Object.values(asset.derived ?? {}).some(
            (info) => info.path === relative
          )
        )
      )
        continue;
      await fs.rm(await assetPath(store.root, relative), { force: true });
    }
  if (entry) {
    const next = structuredClone(entry);
    delete (next as CatalogEntry & { _transcriptionEdits: EditState })
      ._transcriptionEdits.cleanup;
    await store.save(new Map(store.entries).set(entry.id, next));
  }
}
