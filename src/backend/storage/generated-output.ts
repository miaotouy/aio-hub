// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { Stats } from "node:fs";
import { relativeApplicationPath } from "../../background-runtime/host/application-files";
import { ToolRuntimeError } from "../tools/types";

const queues = new Map<string, Promise<unknown>>();
export const outputVersion = (s: Stats) =>
  JSON.stringify([s.dev, s.ino, s.size, s.mtimeMs, s.ctimeMs]);
type Guard = (paths: string[]) => Promise<void>;
async function stat(filename: string) {
  return fs.lstat(filename).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });
}
function serial<T>(target: string, action: () => Promise<T>): Promise<T> {
  const absolute = path.resolve(target);
  const key = process.platform === "win32" ? absolute.toLowerCase() : absolute;
  const task = (queues.get(key) ?? Promise.resolve())
    .catch(() => {})
    .then(action);
  queues.set(key, task);
  void task
    .finally(() => {
      if (queues.get(key) === task) queues.delete(key);
    })
    .catch(() => {});
  return task;
}
function changed(): never {
  throw new ToolRuntimeError(
    "EXPORT_TARGET_CHANGED",
    "导出目标已有变化，请确认文件后重新导出"
  );
}
/** New generated output takes its directory's default permissions; only the selected target is replaced. */
export function publishGeneratedFile(
  destination: string,
  bytes: Uint8Array | AsyncIterable<Uint8Array>,
  expectedVersion: string | null,
  guard: Guard,
  signal: AbortSignal
): Promise<void> {
  return serial(destination, async () => {
    signal.throwIfAborted();
    await guard([destination]);
    await fs.mkdir(path.dirname(destination), { recursive: true });
    const temp = path.join(
      path.dirname(destination),
      ".aiohub-export-" + randomUUID() + ".tmp"
    );
    let created = false;
    try {
      const file = await fs.open(temp, "wx");
      created = true;
      try {
        if (bytes instanceof Uint8Array) await file.writeFile(bytes);
        else
          for await (const chunk of bytes) {
            signal.throwIfAborted();
            // writeFile completes partial writes before advancing the file position.
            await file.writeFile(chunk);
          }
        await file.sync();
      } finally {
        await file.close();
      }
      signal.throwIfAborted();
      await guard([destination, temp]);
      const current = await stat(destination);
      if ((current ? outputVersion(current) : null) !== expectedVersion)
        changed();
      signal.throwIfAborted();
      await fs.rename(temp, destination);
      created = false;
    } finally {
      if (created) await fs.rm(temp, { force: true });
    }
  });
}
/** A previously absent export folder is fully staged in its parent before publication. */
export function publishGeneratedDirectory(
  destination: string,
  entries: ReadonlyMap<string, Uint8Array>,
  guard: Guard,
  signal: AbortSignal
): Promise<void> {
  return serial(destination, async () => {
    signal.throwIfAborted();
    await guard([destination]);
    if (await stat(destination)) changed();
    const parent = path.dirname(destination);
    const temp = path.join(parent, ".aiohub-export-" + randomUUID() + ".tmp");
    const resolved = path.resolve(temp);
    if (
      path.dirname(resolved) !== path.resolve(parent) ||
      !path.basename(resolved).startsWith(".aiohub-export-")
    )
      throw new Error("导出暂存目录无效，请检查选择目录");
    let created = false;
    try {
      await fs.mkdir(temp);
      created = true;
      for (const [relative, bytes] of entries) {
        signal.throwIfAborted();
        const target = path.join(temp, relativeApplicationPath(relative));
        await fs.mkdir(path.dirname(target), { recursive: true });
        const file = await fs.open(target, "wx");
        try {
          await file.writeFile(bytes);
          await file.sync();
        } finally {
          await file.close();
        }
      }
      await guard([destination, temp]);
      if (await stat(destination)) changed();
      signal.throwIfAborted();
      await fs.rename(temp, destination);
      created = false;
    } finally {
      if (created) {
        await fs.rm(resolved, { recursive: true, force: true });
      }
    }
  });
}
