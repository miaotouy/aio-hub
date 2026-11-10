// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import { createHash } from "node:crypto";
import {
  applicationPath,
  writeAtomic,
} from "../../background-runtime/host/application-files";
import type { SessionDatabase } from "../chat/database";
import { createDefaultTranscriptionConfig } from "../../shared/transcription/settings";
import type { TranscriptionJob } from "../chat/transcription-journal";
const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
/** Import legacy display records once. Accepted work now resumes only through the shared owner. */
export async function migrateLegacyTranscriptionTasks(
  root: string,
  db: SessionDatabase
) {
  db.exec(
    "CREATE TABLE IF NOT EXISTS transcription_metadata(key TEXT PRIMARY KEY,value TEXT NOT NULL)"
  );
  if (
    db
      .prepare(
        "SELECT value FROM transcription_metadata WHERE key='legacy-tasks-v1'"
      )
      .get()
  )
    return;
  let bytes: Buffer;
  const filename = await applicationPath(root, "transcription/tasks.json");
  let handle;
  try {
    handle = await fs.open(filename, "r");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > 32 * 1024 * 1024)
      throw Error("旧转写任务文件过大，原文件已保留，请检查后重试");
    const buffer = Buffer.alloc(stat.size + 1);
    let size = 0;
    while (size < buffer.length) {
      const part = await handle.read(buffer, size, buffer.length - size, null);
      if (!part.bytesRead) break;
      size += part.bytesRead;
    }
    const after = await handle.stat();
    if (
      size !== stat.size ||
      after.size !== stat.size ||
      after.mtimeMs !== stat.mtimeMs
    )
      throw Error("旧转写任务在读取期间变化，请重新启动后重试");
    bytes = buffer.subarray(0, size);
    await applicationPath(root, "transcription/tasks.json");
  } finally {
    await handle.close();
  }
  let value: unknown;
  try {
    value = JSON.parse(
      new TextDecoder("utf-8", { fatal: true })
        .decode(bytes)
        .replace(/^\uFEFF/, "")
    );
  } catch {
    throw Error("旧转写任务文件损坏，原文件已保留，请修复后重试");
  }
  if (!object(value) || !Array.isArray(value.list) || value.list.length > 2000)
    throw Error("旧转写任务列表无效，原文件已保留，请检查后重试");
  const config = createDefaultTranscriptionConfig();
  const ids = new Set<string>();
  const jobs = value.list.map((row): TranscriptionJob => {
    if (
      !object(row) ||
      typeof row.id !== "string" ||
      !row.id ||
      typeof row.assetId !== "string" ||
      !/^[a-zA-Z0-9_-]{1,256}$/.test(row.assetId) ||
      typeof row.path !== "string" ||
      !["image", "audio", "video", "document"].includes(
        String(row.assetType)
      ) ||
      !["pending", "processing", "completed", "error", "cancelled"].includes(
        String(row.status)
      ) ||
      !Number.isSafeInteger(row.createdAt) ||
      Number(row.createdAt) < 0 ||
      ids.has(row.id) ||
      (row.resultText !== undefined && typeof row.resultText !== "string") ||
      (row.resultPath !== undefined && typeof row.resultPath !== "string")
    )
      throw Error("旧转写任务记录无效，原文件已保留，请检查后重试");
    ids.add(row.id);
    const id = "legacy_" + hash(row.id),
      interrupted = row.status === "pending" || row.status === "processing";
    return {
      id,
      operationId: id,
      assetId: row.assetId,
      fingerprint: hash(JSON.stringify(row)),
      revision: 1,
      status: interrupted
        ? "interrupted"
        : (row.status as TranscriptionJob["status"]),
      createdAt: Number(row.createdAt),
      ...(Number.isSafeInteger(row.startedAt)
        ? { startedAt: Number(row.startedAt) }
        : {}),
      ...(interrupted
        ? {
            completedAt: Date.now(),
            error: "旧窗口转写已中断，请确认结果后重新发起",
          }
        : {
            ...(Number.isSafeInteger(row.completedAt)
              ? { completedAt: Number(row.completedAt) }
              : {}),
            ...(typeof row.error === "string"
              ? { error: row.error.slice(0, 1500) }
              : {}),
          }),
      attempts:
        Number.isSafeInteger(row.retryCount) && Number(row.retryCount) >= 0
          ? Number(row.retryCount) + 1
          : 0,
      asset: {
        assetType: row.assetType as "image" | "audio" | "video" | "document",
        path: row.path,
        filename:
          typeof row.filename === "string"
            ? row.filename
            : row.path.split(/[\\/]/).pop() || "未知资产",
        ...(typeof row.mimeType === "string" ? { mimeType: row.mimeType } : {}),
      },
      config,
      ...(object(row.overrideConfig)
        ? { overrideConfig: row.overrideConfig }
        : {}),
      ...(typeof row.resultPath === "string"
        ? { resultPath: row.resultPath }
        : {}),
      ...(typeof row.resultText === "string"
        ? { legacyResultText: row.resultText }
        : {}),
      ...(typeof row.warning === "string"
        ? { warning: row.warning.slice(0, 1500) }
        : {}),
    };
  });
  await writeAtomic(
    await applicationPath(
      root,
      "transcription/backups/tasks-" + hash(bytes.toString("base64")) + ".json"
    ),
    bytes,
    0o600
  );
  db.exec("BEGIN IMMEDIATE");
  try {
    if (
      !db
        .prepare(
          "SELECT value FROM transcription_metadata WHERE key='legacy-tasks-v1'"
        )
        .get()
    ) {
      for (const job of jobs) {
        const prior = db
          .prepare(
            "SELECT body_json FROM transcription_tasks WHERE id=? OR operation_id=?"
          )
          .get(job.id, job.operationId);
        if (prior) {
          if (
            JSON.parse(String(prior.body_json)).fingerprint !== job.fingerprint
          )
            throw Error("旧转写任务与已保存记录冲突，请保留原文件后检查");
          continue;
        }
        db.prepare(
          "INSERT INTO transcription_tasks(id,operation_id,asset_id,status,body_json) VALUES(?,?,?,?,?)"
        ).run(
          job.id,
          job.operationId,
          job.assetId,
          job.status,
          JSON.stringify(job)
        );
      }
      db.prepare(
        "INSERT INTO transcription_metadata(key,value) VALUES('legacy-tasks-v1',?)"
      ).run(hash(bytes.toString("base64")));
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
