// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { lock } from "proper-lockfile";
import {
  applicationPath,
  writeAtomic,
} from "../../background-runtime/host/application-files";
import { ToolRuntimeError } from "../tools/types";
export const dataObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
export const documentHash = (v: unknown) =>
  createHash("sha256").update(JSON.stringify(v)).digest("hex");
export const dataRevision = (v: unknown): v is string =>
  typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
export class JsonDocumentError extends ToolRuntimeError {}
const queues = new Map<string, Promise<unknown>>();
/** Shared domain document IO. Transactions preserve exact legacy bytes before their first write. */
export class JsonDocumentFile {
  private closing = false;
  private pending = new Set<Promise<unknown>>();
  constructor(
    private root: string,
    private file: string,
    private meta: string,
    private code: string,
    private label: string,
    private limit = 4 * 1024 ** 2
  ) {}
  fail(suffix: string, message: string): never {
    throw new JsonDocumentError(this.code + "_" + suffix, message);
  }
  private async document(): Promise<{
    raw: string | null;
    value: Record<string, unknown>;
  }> {
    let handle;
    try {
      handle = await fs.open(await applicationPath(this.root, this.file), "r");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT")
        return { raw: null, value: {} };
      throw e;
    }
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > this.limit)
        this.fail("INVALID", this.label + "文件过大，请检查原文件");
      const bytes = Buffer.alloc(this.limit + 1);
      let size = 0;
      while (size < bytes.length) {
        const n = await handle.read(bytes, size, bytes.length - size, null);
        if (!n.bytesRead) break;
        size += n.bytesRead;
      }
      if (size > this.limit)
        this.fail("INVALID", this.label + "文件过大，请检查原文件");
      let raw: string, value: unknown;
      try {
        raw = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
          bytes.subarray(0, size)
        );
        value = JSON.parse(raw.replace(/^\uFEFF/, ""));
      } catch {
        return this.fail(
          "INVALID",
          this.label + "文件损坏，原文件已保留，请修复后重新加载"
        );
      }
      if (!dataObject(value))
        this.fail("INVALID", this.label + "需要 JSON 对象，请检查原文件");
      await applicationPath(this.root, this.file);
      return { raw, value };
    } finally {
      await handle.close();
    }
  }
  read() {
    return this.serial(() => this.document());
  }
  transact<T>(
    action: (
      value: Record<string, unknown>
    ) =>
      | Promise<{ result: T; next?: Record<string, unknown> }>
      | { result: T; next?: Record<string, unknown> },
    committed?: () => void
  ): Promise<T> {
    return this.serial(async (check) => {
      const before = await this.document();
      const { result, next } = await action(before.value);
      if (next === undefined) return result;
      const content = JSON.stringify(next, null, 2);
      if (Buffer.byteLength(content) > this.limit)
        this.fail("INVALID", this.label + "过大，请精简后重试");
      if ((await this.document()).raw !== before.raw)
        this.fail(
          "CONFLICT",
          this.label + "已有外部更新，请保留草稿并重新加载"
        );
      if (before.raw !== null && before.value[this.meta] === undefined) {
        const hash = createHash("sha256").update(before.raw).digest("hex");
        const name = path.posix.basename(this.file, ".json");
        await writeAtomic(
          await applicationPath(
            this.root,
            path.posix.dirname(this.file) +
              "/backups/" +
              name +
              "-" +
              hash +
              ".json"
          ),
          before.raw,
          0o600
        );
      }
      await check();
      await writeAtomic(
        await applicationPath(this.root, this.file),
        content,
        0o600
      );
      try {
        committed?.();
      } catch {
        /* Publishing never revokes an accepted write. */
      }
      return result;
    });
  }
  /** The caller holds this file queue; validation must stay read-only and unqueued. */
  async validateArchive(
    paths: readonly string[] | undefined,
    validate: (value: Record<string, unknown>) => unknown
  ) {
    if (paths && !paths.some((p) => p.toLowerCase() === this.file)) return;
    validate((await this.document()).value);
  }
  archiveScope<T>(action: () => Promise<T>, changed?: () => void) {
    return this.serial(async () => {
      try {
        return await action();
      } finally {
        try {
          changed?.();
        } catch {
          /* Preserve the physical outcome. */
        }
      }
    });
  }
  private serial<T>(
    action: (check: () => Promise<void>) => Promise<T>
  ): Promise<T> {
    if (this.closing)
      return Promise.reject(
        new JsonDocumentError(
          this.code + "_STOPPED",
          this.label + "服务正在退出"
        )
      );
    const target = path.resolve(this.root, this.file);
    const key = process.platform === "win32" ? target.toLowerCase() : target;
    const task = (queues.get(key) ?? Promise.resolve())
      .catch(() => {})
      .then(async () => {
        await fs.mkdir(
          await applicationPath(this.root, path.posix.dirname(this.file)),
          {
            recursive: true,
          }
        );
        const lockName = this.file + ".lock";
        const lockPath = await applicationPath(this.root, lockName);
        let compromised: Error | undefined;
        const release = await lock(lockPath, {
          realpath: false,
          lockfilePath: lockPath,
          stale: 30000,
          update: 5000,
          retries: { retries: 100, factor: 1, minTimeout: 25, maxTimeout: 25 },
          onCompromised: (e) => {
            compromised = e;
          },
        });
        const check = async () => {
          if (compromised)
            this.fail("LOCK_LOST", this.label + "保存锁失效，请重新加载后重试");
          await applicationPath(this.root, lockName);
          await applicationPath(this.root, this.file);
        };
        try {
          await check();
          return await action(check);
        } finally {
          await release().catch((e) => {
            if (!compromised) throw e;
          });
        }
      });
    queues.set(key, task);
    this.pending.add(task);
    void task
      .finally(() => {
        this.pending.delete(task);
        if (queues.get(key) === task) queues.delete(key);
      })
      .catch(() => {});
    return task;
  }
  async shutdown() {
    this.closing = true;
    await Promise.allSettled(this.pending);
  }
}
