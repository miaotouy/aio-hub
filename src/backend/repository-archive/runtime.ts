// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type {
  RepositoryStorageKey,
  RepositoryStorageEntry,
  RepositoryStorageCompaction,
} from "../../shared/runtime/repository-storage";
import { isRepositoryInputPath } from "../../shared/runtime/repository-archive";
import type { SessionRepository } from "../chat/repository";
import type { BackendToolRuntime } from "../tools/runtime";
import { ToolRuntimeError } from "../tools/types";
import {
  REPOSITORY_DOMAIN_PATHS,
  type RepositoryDomainFiles,
  type RepositoryFileRestoreCommand,
  type RepositoryFileRestoreReceipt,
  type RepositoryRestoreCommand,
  type RepositoryRestoreReceipt,
  type RepositorySnapshot,
  type RepositorySnapshotLease,
} from "../../shared/runtime/repository-archive";
import type { PreparedRepositorySnapshot } from "./snapshot";
import type { RepositoryDomain } from "./domain";
import type { RepositoryDomainRestore } from "./restore";
import { validateSnapshotLease, type RepositorySnapshotLeases } from "./leases";
function deferred<T = void>() {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
const busy = () =>
  new ToolRuntimeError("REPOSITORY_RESTORING", "配置归档正在处理，请稍后重试");
/** Owns immutable database snapshots and keeps file owners frozen until the native ZIP consumer finishes. */
export class RepositoryArchives {
  private maintenance?: Promise<RepositoryStorageCompaction>;
  private maintenanceScope = async <T>(action: () => Promise<T>): Promise<T> =>
    action();
  setMaintenanceScope(scope: RepositoryArchives["maintenanceScope"]) {
    this.maintenanceScope = scope;
  }
  private standalone = new Set<Promise<string>>();
  private captures = new Map<string, Promise<RepositorySnapshot>>();
  private releases = new Map<
    string,
    { lease?: RepositorySnapshotLease; promise: Promise<null> }
  >();
  private snapshots = new Map<
    string,
    { files: readonly PreparedRepositorySnapshot[]; result: RepositorySnapshot }
  >();
  private holds = new Map<string, { release(): void; done: Promise<void> }>();
  private expiredSnapshots = new Set<string>();
  private importOutcomes = new Map<string, Promise<RepositoryRestoreReceipt>>();
  private domains = new Map<string, RepositoryDomain>();
  private captureScope = async <T>(
    action: () => Promise<T>,
    _mode: "capture" | "restore"
  ): Promise<T> => action();
  private importScope = async <T>(action: () => Promise<T>): Promise<T> =>
    action();
  private inputScope: <T>(
    command: RepositoryRestoreCommand | RepositoryFileRestoreCommand,
    action: () => Promise<T>
  ) => Promise<T> = async (_command, action) => action();
  setInputScope(scope: RepositoryArchives["inputScope"]) {
    this.inputScope = scope;
  }
  private validateInput: (
    command: RepositoryRestoreCommand | RepositoryFileRestoreCommand
  ) => Promise<void> = async () => {};
  setInputValidation(validate: RepositoryArchives["validateInput"]) {
    this.validateInput = validate;
  }
  private fileValidators: ((paths?: readonly string[]) => Promise<void>)[] = [];
  private fileRestore?: <T>(
    command: RepositoryFileRestoreCommand,
    commit: (
      counts: { fileCount: number; mergedCount: number },
      paths?: readonly string[]
    ) => Promise<T>
  ) => Promise<T & { fileCount: number; mergedCount: number }>;
  private stopping?: Promise<void>;
  private importing?: {
    operationId: string;
    key: string;
    promise: Promise<RepositoryRestoreReceipt>;
    done: Promise<RepositoryRestoreReceipt>;
    release(): void;
  };
  constructor(
    private sessions: SessionRepository,
    private tools: BackendToolRuntime,
    private beforeCapture: (
      restoreOperationId?: string
    ) => Promise<void> = async () => {},
    private restoreScope: <T>(action: () => Promise<T>) => Promise<T> = async (
      action
    ) => action(),
    private afterRestore: () => Promise<void> = async () => {},
    private leaseMs = 10 * 60_000,
    private leases?: RepositorySnapshotLeases
  ) {}
  initialize(): Promise<void> {
    return this.leases?.initialize() ?? Promise.resolve();
  }
  exportSession(): Promise<string> {
    if (this.stopping)
      return Promise.reject(
        new ToolRuntimeError("RUNTIME_STOPPED", "配置备份服务正在退出")
      );
    if (this.importing || this.maintenance) return Promise.reject(busy());
    const task = (async () => {
      await this.beforeCapture();
      if (!this.leases) return this.sessions.exportRepository();
      const id = crypto.randomUUID();
      await this.leases.begin(id, this.leaseMs, "session");
      let snapshot: PreparedRepositorySnapshot | undefined;
      try {
        snapshot = await this.sessions.prepareSnapshot(
          this.leases.relative(id, "sessions")
        );
        snapshot.write();
        await this.leases.captured(id, this.leaseMs);
        return snapshot.path;
      } catch (error) {
        await snapshot?.dispose();
        await this.leases.failed(id);
        throw error;
      }
    })();
    this.standalone.add(task);
    void task.finally(() => this.standalone.delete(task)).catch(() => {});
    return task;
  }
  registerDomains(...domains: RepositoryDomain[]) {
    for (const domain of domains) {
      if (this.domains.has(domain.key))
        throw Error("Duplicate repository domain: " + domain.key);
      this.domains.set(domain.key, domain);
    }
  }
  setFileRestore(scope: NonNullable<RepositoryArchives["fileRestore"]>) {
    this.fileRestore = scope;
  }
  setImportScope(scope: <T>(action: () => Promise<T>) => Promise<T>) {
    this.importScope = scope;
  }
  registerFileScope(
    scope: <T>(
      action: () => Promise<T>,
      mode: "capture" | "restore"
    ) => Promise<T>,
    validate?: (paths?: readonly string[]) => Promise<void>
  ) {
    const previous = this.captureScope;
    this.captureScope = (action, mode) =>
      previous(() => scope(action, mode), mode);
    if (validate) this.fileValidators.push(validate);
  }
  registerRestoreScope(scope: <T>(action: () => Promise<T>) => Promise<T>) {
    const previous = this.restoreScope;
    this.restoreScope = (action) => previous(() => scope(action));
  }
  private restoreFiles<T>(
    command: RepositoryFileRestoreCommand,
    commit: (counts: { fileCount: number; mergedCount: number }) => Promise<T>
  ) {
    if (!this.fileRestore)
      throw new ToolRuntimeError(
        "REPOSITORY_UNAVAILABLE",
        "配置文件恢复服务尚未连接，请重启应用后重试"
      );
    return this.fileRestore(command, async (counts, paths) => {
      for (const validate of this.fileValidators) await validate(paths);
      return commit(counts);
    });
  }
  private validateId(id: string) {
    if (
      typeof id !== "string" ||
      !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id)
    )
      throw new ToolRuntimeError(
        "INVALID_REPOSITORY_SNAPSHOT",
        "备份标识无效，请重新导出配置"
      );
  }
  export(id: string): Promise<RepositorySnapshot> {
    try {
      this.validateId(id);
    } catch (error) {
      return Promise.reject(error);
    }
    id = id.toLowerCase();
    if (this.stopping)
      return Promise.reject(
        new ToolRuntimeError("RUNTIME_STOPPED", "配置备份服务正在退出")
      );
    if (this.importing || this.maintenance) return Promise.reject(busy());
    if (this.releases.has(id))
      return Promise.reject(
        new ToolRuntimeError(
          "REPOSITORY_SNAPSHOT_RELEASING",
          "备份已结束，请重新导出配置"
        )
      );
    if (this.expiredSnapshots.has(id)) return Promise.reject(this.expired());
    const pending = this.captures.get(id);
    if (pending) return pending;
    const previous = this.snapshots.get(id);
    if (previous)
      return (
        this.leases?.check(id, previous.result.lease) ?? Promise.resolve()
      ).then(() => structuredClone(previous.result));
    if (this.captures.size + this.snapshots.size >= 2)
      return Promise.reject(
        new ToolRuntimeError(
          "REPOSITORY_SNAPSHOT_BUSY",
          "请等待当前配置备份完成后重试"
        )
      );
    const task = this.capture(id);
    this.captures.set(id, task);
    void task.finally(() => this.captures.delete(id)).catch(() => {});
    return task;
  }
  private expired() {
    return new ToolRuntimeError(
      "REPOSITORY_LEASE_EXPIRED",
      "配置归档耗时过长，请重新操作"
    );
  }
  private capture(id: string): Promise<RepositorySnapshot> {
    const ready = deferred<RepositorySnapshot>(),
      gate = deferred();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let expired = false;
    const done = (async () => {
      try {
        await this.leases?.check(id);
        await this.beforeCapture();
        await this.captureScope(async () => {
          const files: PreparedRepositorySnapshot[] = [];
          try {
            await this.leases?.begin(id, this.leaseMs);
            const sessions = await this.sessions.prepareSnapshot(
              this.leases?.relative(id, "sessions")
            );
            files.push(sessions);
            const domains: RepositoryDomainFiles = {};
            for (const domain of this.domains.values()) {
              const prepared = await domain.prepareSnapshot(
                this.leases?.relative(id, domain.key)
              );
              files.push(prepared);
              domains[domain.key] = prepared.path;
            }
            const tools = await this.tools.captureRepositories(
              sessions,
              files.slice(1),
              this.leases?.relative(id, "tools")
            );
            files.splice(1, 0, tools);
            const lease = await this.leases?.captured(id, this.leaseMs);
            const result: RepositorySnapshot = {
              id,
              sessions: sessions.path,
              tools: tools.path,
              ...(Object.keys(domains).length ? { domains } : {}),
              ...(lease ? { lease } : {}),
            };
            this.snapshots.set(id, { files, result });
            timer = setTimeout(
              () => {
                expired = true;
                gate.resolve();
              },
              lease === undefined
                ? this.leaseMs
                : Math.max(1, lease.expiresAt - Date.now())
            );
            timer.unref?.();
            ready.resolve(structuredClone(result));
          } catch (error) {
            await Promise.allSettled(files.map((file) => file.dispose()));
            await this.leases?.failed(id);
            throw error;
          }
          await gate.promise;
          if (expired) {
            this.expiredSnapshots.add(id);
            if (this.expiredSnapshots.size > 64)
              this.expiredSnapshots.delete(
                this.expiredSnapshots.values().next().value!
              );
            const entry = this.snapshots.get(id);
            if (entry) {
              await Promise.all(entry.files.map((file) => file.dispose()));
              this.snapshots.delete(id);
            }
            await this.leases?.sweep();
          }
        }, "capture");
      } catch (error) {
        ready.reject(error);
        throw error;
      } finally {
        if (timer) clearTimeout(timer);
      }
    })();
    this.holds.set(id, { release: () => gate.resolve(), done });
    void done.finally(() => this.holds.delete(id)).catch(() => {});
    return ready.promise;
  }
  async release(id: string, lease?: RepositorySnapshotLease): Promise<null> {
    this.validateId(id);
    validateSnapshotLease(lease);
    lease = lease ? { ...lease } : undefined;
    id = id.toLowerCase();
    const prior = this.releases.get(id);
    const same = (a?: RepositorySnapshotLease, b?: RepositorySnapshotLease) =>
      a?.owner === b?.owner && a?.expiresAt === b?.expiresAt;
    if (prior) {
      if (!same(prior.lease, lease))
        throw new ToolRuntimeError(
          "REPOSITORY_SNAPSHOT_CHANGED",
          "备份租约已变化，请重新导出配置"
        );
      return prior.promise;
    }
    const released = (async () => {
      await this.captures.get(id)?.catch(() => {});
      const local = this.snapshots.get(id)?.result.lease;
      if (lease && local && !same(lease, local))
        throw new ToolRuntimeError(
          "REPOSITORY_SNAPSHOT_CHANGED",
          "备份租约已变化，请重新导出配置"
        );
      const hold = this.holds.get(id);
      hold?.release();
      await hold?.done.catch(() => {});
      const entry = this.snapshots.get(id);
      if (entry) {
        await Promise.all(entry.files.map((file) => file.dispose()));
        this.snapshots.delete(id);
      }
      await this.leases?.release(id, lease);
      if (this.expiredSnapshots.has(id)) throw this.expired();
      return null;
    })();
    this.releases.set(id, { lease, promise: released });
    void released.finally(() => this.releases.delete(id)).catch(() => {});
    return released;
  }
  private valid(command: RepositoryRestoreCommand) {
    if (
      !command ||
      typeof command.operationId !== "string" ||
      !command.operationId ||
      command.operationId.length > 128 ||
      typeof command.merge !== "boolean" ||
      typeof command.sessions !== "string" ||
      (!/^llm-chat\/session-transfer\/[a-zA-Z0-9-]+\.sqlite$/.test(
        command.sessions
      ) &&
        !isRepositoryInputPath(command.sessions, "sessions")) ||
      (command.tools !== undefined &&
        (typeof command.tools !== "string" ||
          (!/^backend\/tool-transfer\/[a-zA-Z0-9-]+\.sqlite$/.test(
            command.tools
          ) &&
            !isRepositoryInputPath(command.tools, "tools")))) ||
      (command.files !== undefined &&
        (typeof command.files !== "string" ||
          (!/^backend\/repository-transfer\/[a-zA-Z0-9-]+-files\.json$/.test(
            command.files
          ) &&
            !isRepositoryInputPath(command.files, "files")))) ||
      (command.hold !== undefined && typeof command.hold !== "boolean") ||
      Object.keys(command).some(
        (key) =>
          ![
            "operationId",
            "sessions",
            "tools",
            "domains",
            "files",
            "hold",
            "merge",
          ].includes(key)
      )
    )
      return false;
    if (command.domains !== undefined) {
      if (
        !command.tools ||
        !command.domains ||
        typeof command.domains !== "object" ||
        Array.isArray(command.domains)
      )
        return false;
      for (const [key, path] of Object.entries(command.domains))
        if (
          !Object.prototype.hasOwnProperty.call(REPOSITORY_DOMAIN_PATHS, key) ||
          typeof path !== "string" ||
          (!/^backend\/repository-transfer\/[a-zA-Z0-9-]+\.sqlite$/.test(
            path
          ) &&
            !isRepositoryInputPath(path, "domain"))
        )
          return false;
      if (
        new Set(Object.values(command.domains)).size !==
        Object.keys(command.domains).length
      )
        return false;
    }
    return true;
  }
  private retainImport(
    operationId: string,
    key: string,
    promise: Promise<RepositoryRestoreReceipt>,
    done: Promise<RepositoryRestoreReceipt>,
    release: () => void
  ) {
    this.importOutcomes.set(operationId, done);
    if (this.importOutcomes.size > 64)
      this.importOutcomes.delete(this.importOutcomes.keys().next().value!);
    this.importing = { operationId, key, promise, done, release };
    void done
      .finally(() => {
        if (this.importing?.done === done) this.importing = undefined;
      })
      .catch(() => {});
  }
  importFiles(
    command: RepositoryFileRestoreCommand
  ): Promise<RepositoryFileRestoreReceipt> {
    if (this.maintenance) return Promise.reject(busy());
    if (this.stopping)
      return Promise.reject(
        new ToolRuntimeError("RUNTIME_STOPPED", "配置恢复服务正在退出")
      );
    if (
      !command ||
      typeof command.operationId !== "string" ||
      !command.operationId ||
      command.operationId.length > 128 ||
      typeof command.merge !== "boolean" ||
      typeof command.files !== "string" ||
      (!/^backend\/repository-transfer\/[a-zA-Z0-9-]+-files\.json$/.test(
        command.files
      ) &&
        !isRepositoryInputPath(command.files, "files")) ||
      Object.keys(command).some(
        (key) => !["operationId", "files", "merge"].includes(key)
      )
    )
      return Promise.reject(
        new ToolRuntimeError(
          "INVALID_REPOSITORY_ARCHIVE",
          "配置文件备份参数无效，请重新选择配置包"
        )
      );
    const input = structuredClone(command),
      key = JSON.stringify([
        "files",
        input.operationId,
        input.files,
        input.merge,
      ]);
    if (this.importing)
      return this.importing.key === key
        ? (this.importing.promise as Promise<RepositoryFileRestoreReceipt>)
        : Promise.reject(busy());
    if (
      this.holds.size ||
      this.captures.size ||
      this.snapshots.size ||
      this.standalone.size
    )
      return Promise.reject(
        new ToolRuntimeError(
          "REPOSITORY_SNAPSHOT_BUSY",
          "请等待配置备份完成后再导入"
        )
      );
    const done = this.inputScope(input, () =>
      this.importScope(async () => {
        await this.beforeCapture(input.operationId);
        const prior = await this.sessions.fileImportReceipt(input);
        if (prior) {
          await this.afterRestore();
          return prior;
        }
        await this.validateInput(input);
        // Preserve current sessions/tasks while freezing the same active owners as a full restore.
        const receipt = await this.restoreScope(() =>
          this.tools.withRepositoryRestore(undefined, input.merge, () =>
            this.captureScope(
              () =>
                this.restoreFiles(input, (counts) =>
                  this.sessions.commitFileImport(input, counts)
                ),
              "restore"
            )
          )
        );
        await this.afterRestore();
        return receipt as RepositoryFileRestoreReceipt;
      })
    );
    const ready = deferred<RepositoryFileRestoreReceipt>();
    this.retainImport(input.operationId, key, ready.promise, done, () => {});
    void done.then(ready.resolve, ready.reject);
    return ready.promise;
  }
  import(command: RepositoryRestoreCommand): Promise<RepositoryRestoreReceipt> {
    if (this.maintenance) return Promise.reject(busy());
    if (this.stopping)
      return Promise.reject(
        new ToolRuntimeError("RUNTIME_STOPPED", "配置恢复服务正在退出")
      );
    if (!this.valid(command))
      return Promise.reject(
        new ToolRuntimeError(
          "INVALID_REPOSITORY_ARCHIVE",
          "数据库备份参数无效，请重新选择配置包"
        )
      );
    const input = structuredClone(command),
      key = JSON.stringify([
        input.operationId,
        input.sessions,
        input.tools,
        input.domains,
        input.files,
        input.merge,
        input.hold,
      ]);
    if (this.importing)
      return this.importing.key === key
        ? this.importing.promise
        : Promise.reject(busy());
    if (
      this.holds.size ||
      this.captures.size ||
      this.snapshots.size ||
      this.standalone.size
    )
      return Promise.reject(
        new ToolRuntimeError(
          "REPOSITORY_SNAPSHOT_BUSY",
          "请等待配置备份完成后再导入"
        )
      );
    const ready = deferred<RepositoryRestoreReceipt>(),
      gate = deferred();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let expired = false;
    const holdForHost = async (receipt: RepositoryRestoreReceipt) => {
      if (!input.hold) return;
      ready.resolve(receipt);
      timer = setTimeout(() => {
        expired = true;
        gate.resolve();
      }, this.leaseMs);
      timer.unref?.();
      await gate.promise;
      if (expired) throw this.expired();
    };
    const done = this.inputScope(input, () =>
      this.importScope(async () => {
        try {
          await this.beforeCapture(input.operationId);
          const sessionCommand = {
            operationId: input.operationId,
            relative: input.sessions,
            merge: input.merge,
          };
          const receiptCommand = {
            ...sessionCommand,
            ...(input.tools ? { tools: input.tools } : {}),
            ...(input.domains ? { domains: input.domains } : {}),
            ...(input.files ? { files: input.files } : {}),
          };
          const prior =
            await this.sessions.repositoryImportReceipt(receiptCommand);
          if (prior) {
            const receipt = { ...prior, taskCount: prior.taskCount ?? 0 };
            await holdForHost(receipt);
            await this.afterRestore();
            return receipt;
          }
          await this.validateInput(input);
          let fileCounts:
            { fileCount: number; mergedCount: number } | undefined;
          await this.restoreScope(() =>
            this.tools.withRepositoryRestore(
              input.tools,
              input.merge,
              async (companion) =>
                this.captureScope(async () => {
                  const participants: RepositoryDomainRestore[] = [];
                  const entries = Object.entries(input.domains ?? {});
                  const enter = async (
                    index: number
                  ): Promise<RepositoryRestoreReceipt> => {
                    const entry = entries[index];
                    if (entry) {
                      const domain = this.domains.get(entry[0]);
                      if (!domain)
                        throw new ToolRuntimeError(
                          "REPOSITORY_UNAVAILABLE",
                          "配置包中的数据服务尚未连接，请重启应用后重试"
                        );
                      return domain.withRestore(
                        entry[1]!,
                        input.merge,
                        async (participant) => {
                          participants.push(participant);
                          return enter(index + 1);
                        }
                      );
                    }
                    const commit = (counts?: {
                      fileCount: number;
                      mergedCount: number;
                    }) =>
                      this.sessions.importRepository(
                        sessionCommand,
                        companion
                          ? { ...companion, domains: participants }
                          : undefined,
                        input.domains,
                        input.files,
                        counts
                      );
                    const result = input.files
                      ? await this.restoreFiles(
                          {
                            operationId: input.operationId,
                            files: input.files,
                            merge: input.merge,
                          },
                          commit
                        )
                      : await commit();
                    if (
                      typeof result.fileCount === "number" &&
                      typeof result.mergedCount === "number"
                    )
                      fileCounts = {
                        fileCount: result.fileCount,
                        mergedCount: result.mergedCount,
                      };
                    const receipt = {
                      ...result,
                      taskCount: result.taskCount ?? 0,
                    };
                    await holdForHost(receipt);
                    return receipt;
                  };
                  return enter(0);
                }, "restore")
            )
          );
          await this.afterRestore();
          // Publish completion after the import scope releases all owners and admission.
          const restored =
            await this.sessions.repositoryImportReceipt(receiptCommand);
          return {
            ...restored!,
            taskCount: restored!.taskCount ?? 0,
            ...fileCounts,
          };
        } finally {
          if (timer) clearTimeout(timer);
        }
      })
    );
    this.retainImport(input.operationId, key, ready.promise, done, () =>
      gate.resolve()
    );
    void done.then(ready.resolve, ready.reject);
    return ready.promise;
  }
  async finishImport(operationId: string): Promise<null> {
    if (typeof operationId !== "string" || !operationId)
      throw new ToolRuntimeError(
        "INVALID_REPOSITORY_ARCHIVE",
        "配置恢复标识无效"
      );
    const current = this.importing;
    if (current?.operationId === operationId) current.release();
    await this.importOutcomes.get(operationId);
    return null;
  }
  async storageUsage(): Promise<RepositoryStorageEntry[]> {
    if (this.stopping)
      throw new ToolRuntimeError("RUNTIME_STOPPED", "数据库服务正在退出");
    if (this.importing || this.maintenance) throw busy();
    const result: RepositoryStorageEntry[] = [];
    for (const [key, owner] of this.storageOwners()) {
      const { before } = await owner.storageUsage();
      result.push({ key, ...before });
    }
    return result;
  }
  private storageOwners() {
    return new Map<
      RepositoryStorageKey,
      {
        storageUsage(compact?: boolean): Promise<{
          before: import("../../shared/runtime/repository-storage").DatabaseStorageUsage;
          after: import("../../shared/runtime/repository-storage").DatabaseStorageUsage;
        }>;
      }
    >([
      ["sessions", this.sessions],
      ["tools", this.tools],
      ...[...this.domains.values()].map(
        (domain) => [domain.key, domain] as const
      ),
    ]);
  }
  compactStorage(
    key: RepositoryStorageKey
  ): Promise<RepositoryStorageCompaction> {
    if (this.stopping)
      return Promise.reject(
        new ToolRuntimeError("RUNTIME_STOPPED", "数据库服务正在退出")
      );
    if (
      this.maintenance ||
      this.importing ||
      this.holds.size ||
      this.captures.size ||
      this.snapshots.size ||
      this.standalone.size
    )
      return Promise.reject(busy());
    const owner = this.storageOwners().get(key);
    if (!owner)
      return Promise.reject(
        new ToolRuntimeError("INVALID_ARGUMENTS", "请选择有效的数据库")
      );
    const task = this.importScope(async () => {
      await this.beforeCapture();
      return this.maintenanceScope(() =>
        this.restoreScope(() =>
          this.captureScope(async () => {
            // Freeze tool admission and require all accepted tasks/resources to be settled.
            // This boundary also protects maintenance of non-tool databases.
            return this.tools.withStorageMaintenance(async (compactTools) => {
              const result = await (key === "tools"
                ? compactTools()
                : owner.storageUsage(true));
              return { key, ...result, completedAt: Date.now() };
            });
          }, "capture")
        )
      );
    }).catch((cause) => {
      if (cause instanceof Error && /导入配置|备份配置/.test(cause.message)) {
        const code = (cause as Error & { code?: unknown }).code;
        throw Object.assign(
          new ToolRuntimeError(
            typeof code === "string" ? code : "REPOSITORY_STORAGE_BUSY",
            cause.message.replace(/导入配置|备份配置/g, "整理数据库")
          ),
          { cause }
        );
      }
      throw cause;
    });

    this.maintenance = task;
    void task
      .finally(() => {
        if (this.maintenance === task) this.maintenance = undefined;
      })
      .catch(() => {});
    return task;
  }
  shutdown(): Promise<void> {
    if (this.stopping) return this.stopping;
    this.stopping = (async () => {
      await this.maintenance?.catch(() => {});
      this.importing?.release();
      await this.importing?.done.catch(() => {});
      // Release existing and queued file freezes before waiting for capture preparation.
      for (const hold of this.holds.values()) hold.release();
      await Promise.allSettled(this.captures.values());
      await Promise.allSettled(this.standalone);
      await Promise.allSettled(
        [...this.snapshots.keys()].map((id) => this.release(id))
      );
      await this.leases?.close();
    })();
    return this.stopping;
  }
}
