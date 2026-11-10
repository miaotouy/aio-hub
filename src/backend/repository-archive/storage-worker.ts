// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { Worker } from "node:worker_threads";
import { ToolRuntimeError } from "../tools/types";
// Inline JavaScript keeps the same worker runnable from bundled Bun and the Node test host.
const source = `
const {parentPort, workerData} = require("node:worker_threads");
const {lstatSync} = require("node:fs");
(async () => {
  let db;
  try {
    const sameFile = () => {
      const info = lstatSync(workerData.filename);
      if (!info.isFile() || info.isSymbolicLink() || String(info.dev) !== workerData.dev || String(info.ino) !== workerData.ino)
        throw Error("Database identity changed");
    };
    sameFile();
    db = globalThis.Bun
      ? new (await import("bun:sqlite")).Database(workerData.filename)
      : new (await import("node:sqlite")).DatabaseSync(workerData.filename);
    sameFile();
    db.exec("PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON");
    const checkpoint = () => {
      const statement = db.prepare("PRAGMA wal_checkpoint(TRUNCATE)");
      try {
        const result = statement.get();
        if (!result || Number(result.busy) !== 0) throw Object.assign(Error("Database busy"), {maintenanceBusy: true});
      } finally { statement.finalize?.(); }
    };
    checkpoint();
    if (workerData.vacuum) db.exec("VACUUM main");
    checkpoint();
    db.close(true); db = undefined;
    parentPort.postMessage({ok: true});
  } catch (error) {
    parentPort.postMessage({ok: false, busy: !!error.maintenanceBusy || /busy|locked/i.test(String(error.code) + " " + error.message)});
  } finally {
    try { db?.close(true); } finally { parentPort.close(); }
  }
})();
`;
/** Resolve only after thread exit: repository owners keep their admission barriers until SQLite releases its handles. */
export function compactOnWorker(
  filename: string,
  identity: { dev: number; ino: number },
  vacuum: boolean
): Promise<void> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(source, {
      eval: true,
      workerData: {
        filename,
        dev: String(identity.dev),
        ino: String(identity.ino),
        vacuum,
      },
    });
    let outcome: { ok: boolean; busy?: boolean } | undefined;
    let failure: unknown;
    worker.once("message", (message) => {
      outcome = message;
    });
    worker.once("error", (error) => {
      failure = error;
    });
    worker.once("exit", (code) => {
      if (code === 0 && outcome?.ok && !failure) {
        resolve();
        return;
      }
      reject(
        Object.assign(
          new ToolRuntimeError(
            outcome?.busy
              ? "REPOSITORY_STORAGE_BUSY"
              : "REPOSITORY_STORAGE_FAILED",
            outcome?.busy
              ? "数据库仍被其他连接使用，请关闭占用后重试"
              : "数据库整理未完成，请检查磁盘空间、文件权限和占用后重试"
          ),
          { cause: failure }
        )
      );
    });
  });
}
