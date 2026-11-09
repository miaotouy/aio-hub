// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { lock } from "proper-lockfile";
import {
  applicationPath,
  writeAtomic,
} from "../../background-runtime/host/application-files";
import { isEntityId } from "../../shared/runtime/entity-id";
import { isToolId } from "../../shared/runtime/tool-id";
import type {
  StartupTaskState,
  StartupExecution,
} from "../../shared/runtime/startup";
import { assertArguments, ToolRuntimeError } from "../tools/types";
const FILE = "backend/startup/tasks.json",
  LIMIT = 2 * 1024 * 1024;
export const fingerprint = (v: string | Uint8Array) =>
  createHash("sha256").update(v).digest("hex");
export function startupError(code: string, message: string): never {
  throw new ToolRuntimeError(code, message);
}
export interface StartupRecord extends StartupTaskState {
  revision: string;
  execution?: StartupExecution;
}
export interface StartupDocument {
  version: 1;
  tasks: Record<string, StartupRecord>;
  operations: Array<{ id: string; fingerprint: string }>;
  [key: string]: unknown;
}
/** Exclusive backend owner; the old settings file is only a one-time migration source. */
export class StartupRepository {
  private initialized?: Promise<void>;
  private queue: Promise<unknown> = Promise.resolve();
  private release?: () => Promise<void>;
  private compromised = false;
  private closing = false;
  private reloadExecution = false;
  constructor(
    private root: string,
    private defaults: Array<{ id: string; defaultEnabled?: boolean }>,
    private changed?: () => void,
    private ownerLost?: () => void
  ) {}
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const task = this.queue.catch(() => {}).then(fn);
    this.queue = task;
    return task;
  }
  private async bytes(relative: string): Promise<Buffer | undefined> {
    let file;
    try {
      file = await fs.open(await applicationPath(this.root, relative), "r");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
      throw e;
    }
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > LIMIT)
        startupError(
          "STARTUP_SETTINGS_INVALID",
          "启动项文件过大或格式无效，原文件已保留"
        );
      const bytes = Buffer.alloc(Math.min(stat.size + 1, LIMIT + 1));
      let size = 0;
      while (size < bytes.length) {
        const n = await file.read(bytes, size, bytes.length - size, null);
        if (!n.bytesRead) break;
        size += n.bytesRead;
      }
      if (size > LIMIT)
        startupError(
          "STARTUP_SETTINGS_INVALID",
          "启动项文件过大，原文件已保留"
        );
      return bytes.subarray(0, size);
    } finally {
      await file.close();
    }
  }
  private json(bytes: Buffer): Record<string, unknown> {
    try {
      const v: unknown = JSON.parse(
        new TextDecoder("utf-8", { fatal: true })
          .decode(bytes)
          .replace(/^\uFEFF/, "")
      );
      assertArguments(v);
      return v;
    } catch {
      startupError(
        "STARTUP_SETTINGS_INVALID",
        "启动项文件损坏，原文件已保留，请修复后重新加载"
      );
    }
  }
  private validateState(value: unknown, legacy = false): StartupRecord {
    assertArguments(value);
    const failures = value.consecutiveFailures ?? (legacy ? 0 : undefined);
    if (
      typeof value.enabled !== "boolean" ||
      !Number.isSafeInteger(failures) ||
      (failures as number) < 0 ||
      (value.autoDisabled !== undefined &&
        typeof value.autoDisabled !== "boolean") ||
      (value.lastError !== undefined &&
        (typeof value.lastError !== "string" ||
          value.lastError.length > 4096)) ||
      (!legacy &&
        (!isEntityId(value.revision) ||
          (value.autoDisabled === true && value.enabled !== false)))
    )
      startupError(
        "STARTUP_SETTINGS_INVALID",
        "启动项状态无效，原文件已保留，请修复后重新加载"
      );
    if (!legacy && value.execution !== undefined) {
      assertArguments(value.execution);
      const e = value.execution;
      if (
        !isEntityId(e.id) ||
        ![
          "running",
          "completed",
          "failed",
          "cancelled",
          "interrupted",
        ].includes(e.status as string) ||
        typeof e.startedAt !== "number" ||
        !Number.isFinite(e.startedAt) ||
        typeof e.duration !== "number" ||
        !Number.isFinite(e.duration) ||
        e.duration < 0 ||
        (e.error !== undefined &&
          (typeof e.error !== "string" || e.error.length > 4096))
      )
        startupError(
          "STARTUP_SETTINGS_INVALID",
          "启动项执行记录无效，原文件已保留"
        );
    }
    return {
      ...value,
      enabled: value.autoDisabled === true ? false : value.enabled,
      consecutiveFailures: failures,
      revision: legacy ? randomUUID() : value.revision,
    } as unknown as StartupRecord;
  }
  private parse(bytes: Buffer): StartupDocument {
    const value = this.json(bytes);
    assertArguments(value.tasks);
    if (
      value.version !== 1 ||
      Object.keys(value.tasks).length > 512 ||
      !Array.isArray(value.operations) ||
      value.operations.length > 128
    )
      startupError(
        "STARTUP_SETTINGS_INVALID",
        "启动项保存记录无效，原文件已保留"
      );
    for (const [id, state] of Object.entries(value.tasks)) {
      if (!isToolId(id))
        startupError("STARTUP_SETTINGS_INVALID", "启动项标识无效");
      this.validateState(state);
    }
    for (const op of value.operations) {
      assertArguments(op);
      if (
        !isEntityId(op.id) ||
        typeof op.fingerprint !== "string" ||
        !/^[a-f0-9]{64}$/.test(op.fingerprint)
      )
        startupError("STARTUP_SETTINGS_INVALID", "启动项保存回执无效");
    }
    return value as unknown as StartupDocument;
  }
  private recoverExecutions(doc: StartupDocument) {
    for (const state of Object.values(doc.tasks))
      if (state.execution?.status === "running") {
        state.execution.status = "interrupted";
        state.execution.error = "上次启动执行中断，请检查模块状态";
        state.execution.duration = Math.max(
          0,
          Date.now() - state.execution.startedAt
        );
        state.consecutiveFailures++;
        state.lastError = state.execution.error;
        if (state.consecutiveFailures >= 3) {
          state.autoDisabled = true;
          state.enabled = false;
        }
        state.revision = randomUUID();
      }
  }
  private async load(recover = true) {
    const raw = await this.bytes(FILE);
    if (!raw)
      startupError(
        "STARTUP_SETTINGS_MISSING",
        "启动项保存文件已移走，请恢复文件或重启后台"
      );
    const doc = this.parse(raw);
    for (const d of this.defaults)
      if (!Object.prototype.hasOwnProperty.call(doc.tasks, d.id))
        startupError(
          "STARTUP_SETTINGS_INVALID",
          "启动项记录缺失，请恢复配置后重新加载"
        );
    if (recover && this.reloadExecution) {
      const before = JSON.stringify(doc);
      this.recoverExecutions(doc);
      const changed = before !== JSON.stringify(doc);
      if (changed) await this.commit(doc, raw);
      this.reloadExecution = false;
      return {
        raw: changed ? Buffer.from(JSON.stringify(doc, null, 2)) : raw,
        doc,
      };
    }
    return { raw, doc };
  }
  private async commit(doc: StartupDocument, before?: Buffer) {
    if (this.compromised)
      startupError("STARTUP_OWNER_LOST", "启动项保存锁已失效，请重启后台");
    const current = await this.bytes(FILE);
    if (
      (current === undefined) !== (before === undefined) ||
      (current && before && !current.equals(before))
    )
      startupError(
        "STARTUP_SETTINGS_CHANGED",
        "启动项文件已更新，请重新加载后重试"
      );
    const text = JSON.stringify(doc, null, 2);
    if (Buffer.byteLength(text) > LIMIT)
      startupError("STARTUP_SETTINGS_FULL", "启动项记录已满，请先整理保存文件");
    await writeAtomic(await applicationPath(this.root, FILE), text, 0o600);
    try {
      this.changed?.();
    } catch {
      /* durable state remains readable */
    }
  }
  private async ensureOwner() {
    if (this.compromised)
      startupError("STARTUP_OWNER_LOST", "启动项保存锁已失效，请重启后台");
    const target = await applicationPath(this.root, "backend/startup");
    await fs.mkdir(target, { recursive: true });
    try {
      this.release ??= await lock(target, {
        realpath: false,
        lockfilePath: await applicationPath(
          this.root,
          "backend/startup/owner.lock"
        ),
        stale: 30000,
        update: 5000,
        retries: 0,
        onCompromised: () => {
          this.compromised = true;
          this.ownerLost?.();
        },
      });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ELOCKED")
        startupError(
          "STARTUP_OWNER_BUSY",
          "启动项已由另一个后台持有，请关闭重复实例后重试"
        );
      throw error;
    }
  }
  initialize(): Promise<void> {
    if (this.closing)
      return Promise.reject(
        new ToolRuntimeError("STARTUP_STOPPED", "启动项服务正在退出")
      );
    return (this.initialized ??= this.serial(async () => {
      await this.ensureOwner();
      try {
        const before = await this.bytes(FILE);
        let doc: StartupDocument;
        if (before) doc = this.parse(before);
        else {
          const legacy = await this.bytes("app-settings/settings.json");
          doc = { version: 1, tasks: {}, operations: [] };
          if (legacy) {
            const source = this.json(legacy);
            if (source.startupTasks !== undefined) {
              assertArguments(source.startupTasks);
              if (Object.keys(source.startupTasks).length > 512)
                startupError("STARTUP_SETTINGS_INVALID", "旧启动项数量过多");
              for (const [id, state] of Object.entries(source.startupTasks)) {
                if (!isToolId(id))
                  startupError("STARTUP_SETTINGS_INVALID", "旧启动项标识无效");
                doc.tasks[id] = this.validateState(state, true);
              }
              const hash = fingerprint(legacy);
              await writeAtomic(
                await applicationPath(
                  this.root,
                  "backend/startup/legacy-app-settings-" +
                    hash.slice(0, 16) +
                    ".json"
                ),
                legacy,
                0o600
              );
              doc.migration = {
                source: "app-settings/settings.json",
                fingerprint: hash,
              };
            }
          }
        }
        this.recoverExecutions(doc);
        for (const d of this.defaults)
          if (!Object.prototype.hasOwnProperty.call(doc.tasks, d.id))
            doc.tasks[d.id] = {
              enabled: d.defaultEnabled ?? false,
              consecutiveFailures: 0,
              revision: randomUUID(),
            };
        await this.commit(doc, before);
      } catch (e) {
        await this.release?.().catch(() => {});
        this.release = undefined;
        throw e;
      }
    }).catch((e) => {
      this.initialized = undefined;
      throw e;
    }));
  }
  async archiveScope<T>(
    action: () => Promise<T>,
    restoring: boolean
  ): Promise<T> {
    if (restoring) await this.initialized?.catch(() => {});
    else await this.initialize();
    return this.serial(async () => {
      await this.ensureOwner();
      try {
        return await action();
      } finally {
        if (restoring) this.reloadExecution = true;
      }
    });
  }
  async validateArchive(paths?: readonly string[]) {
    if (paths && !paths.some((path) => path.toLowerCase() === FILE)) return;
    await this.load(false);
  }
  async read() {
    await this.initialize();
    return this.serial(async () => (await this.load()).doc);
  }
  async mutate<T>(fn: (doc: StartupDocument) => T) {
    await this.initialize();
    return this.serial(async () => {
      if (this.closing) startupError("STARTUP_STOPPED", "启动项服务正在退出");
      const { raw, doc } = await this.load();
      const before = JSON.stringify(doc);
      const value = fn(doc);
      if (JSON.stringify(doc) !== before) await this.commit(doc, raw);
      return value;
    });
  }
  async shutdown() {
    this.closing = true;
    await this.initialized?.catch(() => {});
    await this.queue.catch(() => {});
    await this.release?.().catch(() => {});
    this.release = undefined;
  }
}
