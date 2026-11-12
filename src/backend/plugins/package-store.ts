// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { withPluginRepositoryQueue } from "./repository-queue";
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { applicationPath } from "../../background-runtime/host/application-files";
import type { FileRecycleRequest } from "../../background-runtime/host/file-recycle";
import {
  hash,
  parseDocument,
  pluginError,
  pluginId,
  readBytes,
} from "./catalog";
const JOURNALS = "backend/plugins/package-transactions";
const BACKUPS = "backend/plugins/package-backups";
const REMOVALS = "backend/plugins/package-removals";
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const identityPattern = /^[a-f0-9]{64}$/;
interface Transaction {
  version: 1;
  id: string;
  pluginId: string;
  kind: "install" | "remove";
  createdAt: number;
  previous?: string;
  next?: string;
  stage?: string;
  decision?: "rollback";
}
interface Backup {
  version: 1;
  id: string;
  pluginId: string;
  identity: string;
  createdAt: number;
}
export type PluginRecyclePort = (
  request: FileRecycleRequest,
  signal: AbortSignal
) => Promise<unknown>;
async function syncDirectory(directory: string) {
  // Windows supports flushing journal files, but does not expose directory handles through this API.
  if (process.platform === "win32") return;
  const handle = await fs.open(directory, "r");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}
/** One source namespace. Readers cannot observe a directory between the two publication renames. */
export class PluginPackageStore {
  private queue = Promise.resolve<unknown>(undefined);
  private ready?: Promise<void>;
  private problems = new Map<string, string>();
  constructor(
    private root: string,
    private recycle?: PluginRecyclePort
  ) {}
  setRecyclePort(port?: PluginRecyclePort) {
    if (port) this.recycle = port;
  }
  private serial<T>(action: () => Promise<T>): Promise<T> {
    const task = this.queue
      .catch(() => {})
      .then(() => withPluginRepositoryQueue(this.root, "packages", action));
    this.queue = task;
    return task;
  }
  initialize() {
    return (this.ready ??= this.serial(async () => {
      await this.recoverRecords();
      if (!this.problems.size) {
        await this.cleanStages().catch(() => {});
        await this.pruneBackups().catch(() => {});
      }
    }));
  }
  async retryRecovery() {
    await this.initialize();
    if (this.problems.size) await this.serial(() => this.recoverRecords());
  }
  async read<T>(action: () => Promise<T>): Promise<T> {
    await this.initialize();
    return this.serial(action);
  }
  /** Hold publication/recovery and catalog reads through host archive completion. */
  archiveScope<T>(action: () => Promise<T>) {
    return this.read(async () => {
      if (this.problems.size)
        pluginError(
          "PLUGIN_PACKAGE_RECOVERY_REQUIRED",
          "插件包恢复尚未完成，请修复恢复记录后再归档"
        );
      return action();
    });
  }
  failures() {
    return [...this.problems].map(([id, message]) => ({ id, message }));
  }
  private unavailable(id: string) {
    this.problems.set(id, "插件包恢复尚未完成，请检查插件备份与恢复记录后刷新");
  }
  private writable(id: string) {
    if (this.problems.has(id) || this.problems.has("plugin-package-recovery"))
      pluginError(
        "PLUGIN_PACKAGE_RECOVERY_REQUIRED",
        "插件包恢复尚未完成，请检查备份记录后刷新再操作"
      );
  }
  private file(relative: string) {
    return applicationPath(this.root, relative);
  }
  private async identity(relative: string): Promise<string | undefined> {
    const filename = await this.file(relative);
    try {
      const info = await fs.lstat(filename, { bigint: true });
      if (!info.isDirectory() || info.isSymbolicLink())
        throw Error("Invalid package directory");
      return hash([
        info.dev.toString(),
        info.ino.toString(),
        info.birthtimeNs.toString(),
      ]);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  }
  private async durable(relative: string, document: Transaction | Backup) {
    const filename = await this.file(relative),
      directory = path.dirname(filename);
    await fs.mkdir(directory, { recursive: true });
    const temporary = await this.file(relative + "." + randomUUID() + ".tmp");
    try {
      const handle = await fs.open(temporary, "wx", 0o600);
      try {
        await handle.writeFile(JSON.stringify(document));
        await handle.sync();
      } finally {
        await handle.close();
      }
      await this.file(relative);
      await fs.rename(temporary, filename);
      await syncDirectory(directory);
    } finally {
      await fs.rm(temporary, { force: true }).catch(() => {});
    }
  }
  private async unlink(relative: string) {
    const filename = await this.file(relative);
    await fs.rm(filename, { force: true });
    await syncDirectory(path.dirname(filename));
  }
  private async move(from: string, to: string) {
    const source = await this.file(from),
      destination = await this.file(to);
    const expected = await this.identity(from);
    if (expected === undefined) throw Error("Package source directory missing");
    await fs.mkdir(path.dirname(destination), { recursive: true });
    for (let attempt = 0; ; attempt++) {
      if ((await this.identity(from)) !== expected)
        throw Error("Package source directory changed");
      if ((await this.identity(to)) !== undefined)
        throw Error("Package destination directory occupied");
      try {
        await fs.rename(source, destination);
        break;
      } catch (error) {
        // Native process teardown may leave a short-lived Windows sharing lock.
        if (
          process.platform !== "win32" ||
          attempt >= 6 ||
          !["EPERM", "EACCES", "EBUSY"].includes(
            (error as NodeJS.ErrnoException).code ?? ""
          )
        )
          throw error;
        await new Promise((resolve) =>
          setTimeout(resolve, (attempt + 1) * 100)
        );
      }
    }
    await syncDirectory(path.dirname(source));
    if (path.dirname(source) !== path.dirname(destination))
      await syncDirectory(path.dirname(destination));
  }
  private async removeOwned(relative: string, identity: string) {
    const current = await this.identity(relative);
    if (current === undefined) return;
    if (current !== identity) throw Error("Package directory changed");
    // relative is a validated application namespace, checked again immediately before removal.
    await fs.rm(await this.file(relative), {
      recursive: true,
      force: true,
      maxRetries: 6,
      retryDelay: 100,
    });
    await syncDirectory(path.dirname(await this.file(relative)));
  }
  private journal(record: Transaction) {
    return `${JOURNALS}/${record.id}.json`;
  }
  private holding(record: Transaction) {
    return `${record.kind === "install" ? BACKUPS : REMOVALS}/${record.id}`;
  }
  private async finish(record: Transaction, retainBackup: boolean) {
    if (retainBackup && record.previous)
      await this.durable(`${BACKUPS}/${record.id}.json`, {
        version: 1,
        id: record.id,
        pluginId: record.pluginId,
        identity: record.previous,
        createdAt: record.createdAt,
      });
    await this.unlink(this.journal(record));
  }
  private async cleanStage(record: Transaction) {
    if (record.stage && record.next)
      await this.removeOwned(record.stage, record.next);
  }
  private async recoverInstall(record: Transaction) {
    const target = `plugins/${record.pluginId}`,
      holding = this.holding(record);
    const installed = await this.identity(target),
      previous = await this.identity(holding);
    if (installed === record.next) {
      if (previous !== record.previous) throw Error("Package backup changed");
      await this.cleanStage(record);
      await this.finish(record, !!record.previous);
      return;
    }
    if (
      installed === record.previous &&
      installed !== undefined &&
      previous === undefined
    ) {
      await this.cleanStage(record);
      await this.finish(record, false);
      return;
    }
    if (installed !== undefined)
      throw Error("Foreign package occupies recovery target");
    if (record.previous) {
      if (previous !== record.previous) throw Error("Package backup missing");
      await this.move(holding, target);
    } else if (previous !== undefined) throw Error("Unexpected package backup");
    await this.cleanStage(record);
    await this.finish(record, false);
  }
  private async recycleOwned(record: Transaction, signal: AbortSignal) {
    const holding = this.holding(record);
    if ((await this.identity(holding)) !== record.previous)
      throw Error("Removal directory changed");
    if (!this.recycle) throw Error("Recycle service unavailable");
    const filename = await this.file(holding);
    await this.recycle(
      {
        path: filename,
        security: {
          sandboxMode: "whitelist",
          allowedDirectories: [filename],
          blackListRules: [],
          approvalGranted: true,
          maxFileSize: Number.MAX_SAFE_INTEGER,
        },
      },
      signal
    );
    if ((await this.identity(holding)) !== undefined)
      throw Error("Recycle did not remove the package");
    await syncDirectory(path.dirname(filename));
  }
  private async recoverRemoval(record: Transaction) {
    const target = `plugins/${record.pluginId}`;
    const installed = await this.identity(target),
      held = await this.identity(this.holding(record));
    if (record.decision === "rollback") {
      if (held !== undefined) {
        if (held !== record.previous || installed !== undefined)
          throw Error("Removal rollback target changed");
        await this.move(this.holding(record), target);
      } else if (installed !== record.previous)
        throw Error("Removal rollback source missing");
    } else if (held !== undefined) {
      if (held !== record.previous || installed === record.previous)
        throw Error("Removal source changed");
      await this.recycleOwned(record, new AbortController().signal);
    }
    await this.finish(record, false);
  }
  private parse(raw: Buffer, id: string): Transaction {
    const value = parseDocument(raw);
    pluginId(value.pluginId);
    if (
      value.version !== 1 ||
      value.id !== id ||
      !uuid.test(id) ||
      !["install", "remove"].includes(value.kind as string) ||
      !Number.isSafeInteger(value.createdAt) ||
      (value.createdAt as number) < 0 ||
      Object.keys(value).some(
        (key) =>
          ![
            "version",
            "id",
            "pluginId",
            "kind",
            "createdAt",
            "previous",
            "next",
            "stage",
            "decision",
          ].includes(key)
      ) ||
      (value.previous !== undefined &&
        (typeof value.previous !== "string" ||
          !identityPattern.test(value.previous)))
    )
      throw Error("Invalid package journal");
    if (value.kind === "install") {
      if (
        value.decision !== undefined ||
        typeof value.next !== "string" ||
        !identityPattern.test(value.next) ||
        typeof value.stage !== "string" ||
        !/^\.plugin-install\/package-[a-zA-Z0-9_-]+$/.test(value.stage)
      )
        throw Error("Invalid installation journal");
    } else if (
      !value.previous ||
      value.stage !== undefined ||
      value.next !== undefined ||
      (value.decision !== undefined && value.decision !== "rollback")
    )
      throw Error("Invalid removal journal");
    return value as unknown as Transaction;
  }
  private async names(relative: string) {
    try {
      const names = await fs.readdir(await this.file(relative));
      if (names.length > 4096)
        throw Error("Package recovery directory is too large");
      return names.sort();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  }
  private async recoverRecords() {
    this.problems.clear();
    const records: Transaction[] = [];
    try {
      for (const name of await this.names(JOURNALS)) {
        if (!name.endsWith(".json")) continue;
        try {
          const raw = await readBytes(this.root, `${JOURNALS}/${name}`, 65536);
          if (!raw) throw Error("Package journal missing");
          records.push(this.parse(raw, name.slice(0, -5)));
        } catch {
          this.unavailable("plugin-package-recovery");
        }
      }
    } catch {
      this.unavailable("plugin-package-recovery");
    }
    const counts = new Map<string, number>();
    for (const record of records)
      counts.set(record.pluginId, (counts.get(record.pluginId) ?? 0) + 1);
    // Conflicting decisions and unrecognized records require inspection before touching files.
    for (const record of records) {
      if (
        this.problems.has("plugin-package-recovery") ||
        counts.get(record.pluginId)! > 1
      ) {
        this.unavailable(record.pluginId);
        continue;
      }
      try {
        if (record.kind === "install") await this.recoverInstall(record);
        else await this.recoverRemoval(record);
      } catch {
        this.unavailable(record.pluginId);
      }
    }
  }
  async cleanupStage(stage: string) {
    const relative = path.relative(this.root, stage).split(path.sep).join("/");
    if (!/^\.plugin-install\/package-[a-zA-Z0-9_-]+$/.test(relative))
      throw Error("Invalid preparation workspace");
    await this.initialize();
    await this.serial(async () => {
      // A failed recovery may still refer to this workspace. Leave its ownership intact.
      if (this.problems.size) return;
      const identity = await this.identity(relative);
      if (identity) await this.removeOwned(relative, identity);
    });
  }
  private async cleanStages() {
    for (const name of await this.names(".plugin-install")) {
      if (!/^package-[a-zA-Z0-9_-]+$/.test(name)) continue;
      const relative = `.plugin-install/${name}`;
      try {
        const identity = await this.identity(relative);
        if (identity) await this.removeOwned(relative, identity);
      } catch {
        /* Unknown or redirected workspaces remain available for manual inspection. */
      }
    }
  }
  private async pruneBackups() {
    if (this.problems.size) return;
    const backups: Backup[] = [];
    for (const name of await this.names(BACKUPS)) {
      if (!name.endsWith(".json") || !uuid.test(name.slice(0, -5))) continue;
      try {
        const raw = await readBytes(this.root, `${BACKUPS}/${name}`, 65536);
        if (!raw) continue;
        const value = parseDocument(raw);
        pluginId(value.pluginId);
        if (
          value.version !== 1 ||
          value.id + ".json" !== name ||
          typeof value.identity !== "string" ||
          !identityPattern.test(value.identity) ||
          !Number.isSafeInteger(value.createdAt)
        )
          continue;
        backups.push(value as unknown as Backup);
      } catch {
        /* Legacy and unrecognized backups retain their original files. */
      }
    }
    const kept = new Map<string, number>();
    for (const backup of backups.sort(
      (a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id)
    )) {
      const count = kept.get(backup.pluginId) ?? 0;
      kept.set(backup.pluginId, count + 1);
      if (count < 2) continue;
      try {
        await this.removeOwned(`${BACKUPS}/${backup.id}`, backup.identity);
        await this.unlink(`${BACKUPS}/${backup.id}.json`);
      } catch {
        /* Retention cleanup cannot invalidate a completed installation. */
      }
    }
  }
  private async mutate<T>(id: string, action: () => Promise<T>): Promise<T> {
    await this.initialize();
    return this.serial(async () => {
      this.writable(id);
      return action();
    });
  }
  async install(id: string, stage: string, signal: AbortSignal) {
    pluginId(id);
    const relative = path.relative(this.root, stage).split(path.sep).join("/");
    if (!/^\.plugin-install\/package-[a-zA-Z0-9_-]+$/.test(relative))
      throw Error("Invalid package preparation workspace");
    return this.mutate(id, async () => {
      signal.throwIfAborted();
      const next = await this.identity(relative);
      if (!next) throw Error("Prepared package missing");
      const previous = await this.identity(`plugins/${id}`);
      const record: Transaction = {
        version: 1,
        id: randomUUID(),
        pluginId: id,
        kind: "install",
        createdAt: Date.now(),
        next,
        stage: relative,
        ...(previous ? { previous } : {}),
      };
      try {
        await this.durable(this.journal(record), record);
        signal.throwIfAborted();
        if (previous) await this.move(`plugins/${id}`, this.holding(record));
        await this.move(relative, `plugins/${id}`);
        await this.finish(record, !!previous);
      } catch (error) {
        const published =
          (await this.identity(`plugins/${id}`).catch(() => undefined)) ===
          next;
        try {
          await this.recoverInstall(record);
        } catch {
          this.unavailable(id);
          pluginError(
            "PLUGIN_PACKAGE_RECOVERY_REQUIRED",
            "插件文件已保留，恢复尚未完成，请检查备份记录后刷新"
          );
        }
        if (!published) throw error;
      }
      await this.pruneBackups().catch(() => {});
    });
  }
  async remove(id: string, signal: AbortSignal) {
    pluginId(id);
    return this.mutate(id, async () => {
      signal.throwIfAborted();
      const previous = await this.identity(`plugins/${id}`);
      if (!previous) throw Error("Installed package missing");
      const record: Transaction = {
        version: 1,
        id: randomUUID(),
        pluginId: id,
        kind: "remove",
        createdAt: Date.now(),
        previous,
      };
      try {
        await this.durable(this.journal(record), record);
        signal.throwIfAborted();
        await this.move(`plugins/${id}`, this.holding(record));
        await this.recycleOwned(record, signal);
        await this.finish(record, false);
      } catch (error) {
        try {
          const held = await this.identity(this.holding(record)),
            installed = await this.identity(`plugins/${id}`);
          if (held === undefined && installed === undefined) {
            await this.finish(record, false);
            return; // Recycling completed before its acknowledgement arrived.
          }
          if (held === previous && installed === undefined) {
            record.decision = "rollback";
            await this.durable(this.journal(record), record);
          } else if (held !== undefined || installed !== previous) throw error;
          await this.recoverRemoval(record);
        } catch {
          this.unavailable(id);
          pluginError(
            "PLUGIN_PACKAGE_RECOVERY_REQUIRED",
            "插件文件已保留，恢复尚未完成，请检查备份记录后刷新"
          );
        }
        throw error;
      }
    });
  }
  async close() {
    await this.ready?.catch(() => {});
    await this.queue.catch(() => {});
  }
}
