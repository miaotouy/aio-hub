// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { applicationPath } from "../../background-runtime/host/application-files";
import {
  REPOSITORY_DOMAIN_PATHS,
  type RepositoryDomainKey,
  type RepositorySnapshotLease,
} from "../../shared/runtime/repository-archive";
import { ToolRuntimeError } from "../tools/types";
import { createModuleLogger } from "../logging";
const logger = createModuleLogger("backend/repository-archive/leases");
export const REPOSITORY_SNAPSHOT_ROOT = "backend/repository-archives";
const UUID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
type SnapshotKey = "sessions" | "tools" | RepositoryDomainKey;
interface Snapshot {
  expiresAt: number;
  kind: "full" | "session";
  ready: boolean;
}
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const error = (code: string, message: string) =>
  new ToolRuntimeError(code, message);
export function validateSnapshotLease(
  value: unknown
): asserts value is RepositorySnapshotLease | undefined {
  if (value === undefined) return;
  if (
    !object(value) ||
    typeof value.owner !== "string" ||
    !UUID.test(value.owner) ||
    !Number.isSafeInteger(value.expiresAt) ||
    Number(value.expiresAt) < 0 ||
    Object.keys(value).some((key) => !["owner", "expiresAt"].includes(key))
  )
    throw error("INVALID_REPOSITORY_SNAPSHOT", "备份租约无效，请重新导出配置");
}
/** Active snapshots belong to this backend; restart invalidates native tickets and reclaims private files. */
export class RepositorySnapshotLeases {
  private readonly owner = randomUUID();
  private snapshots = new Map<string, Snapshot>();
  private pending: Promise<unknown> = Promise.resolve();
  private started?: Promise<void>;
  private timer?: ReturnType<typeof setInterval>;
  private stopping?: Promise<void>;
  private warned = new Set<string>();
  constructor(
    private root: string,
    private intervalMs = 60_000
  ) {}
  relative(id: string, key: SnapshotKey) {
    return `${REPOSITORY_SNAPSHOT_ROOT}/${this.id(id)}/${key}.sqlite`;
  }
  private id(value: string) {
    if (typeof value !== "string" || !UUID.test(value))
      throw error(
        "INVALID_REPOSITORY_SNAPSHOT",
        "备份标识无效，请重新导出配置"
      );
    return value.toLowerCase();
  }
  private serial<T>(action: () => Promise<T>): Promise<T> {
    const next = this.pending.catch(() => {}).then(action);
    this.pending = next;
    return next;
  }
  initialize(): Promise<void> {
    if (this.stopping)
      return Promise.reject(error("RUNTIME_STOPPED", "配置备份服务正在退出"));
    return (this.started ??= this.serial(async () => {
      await fs.mkdir(applicationPath(this.root, REPOSITORY_SNAPSHOT_ROOT), {
        recursive: true,
        mode: 0o700,
      });
      await this.collect();
      if (!this.stopping) {
        this.timer = setInterval(() => {
          void this.sweep().catch((failure) =>
            logger.warn("备份临时文件清理未完成，将稍后重试", failure)
          );
        }, this.intervalMs);
        this.timer.unref?.();
      }
    }));
  }
  private async clean(id: string): Promise<boolean> {
    const directory = applicationPath(
      this.root,
      `${REPOSITORY_SNAPSHOT_ROOT}/${id}`
    );
    try {
      const info = await fs.lstat(directory);
      if (!info.isDirectory() || info.isSymbolicLink())
        throw error(
          "REPOSITORY_SNAPSHOT_CHANGED",
          "备份临时目录已变化，请检查应用数据目录"
        );
      const entries = await fs.readdir(directory, { withFileTypes: true });
      const names = new Set(
        ["sessions", "tools", ...Object.keys(REPOSITORY_DOMAIN_PATHS)].flatMap(
          (key) =>
            ["", "-wal", "-shm", "-journal"].map(
              (suffix) => `${key}.sqlite${suffix}`
            )
        )
      );
      // Only known private files are disposable; links and user-added contents remain untouched.
      if (
        entries.some(
          (entry) =>
            !entry.isFile() || entry.isSymbolicLink() || !names.has(entry.name)
        )
      )
        throw error(
          "REPOSITORY_SNAPSHOT_CHANGED",
          "备份临时目录包含未知内容，请检查应用数据目录"
        );
      for (const entry of entries)
        await fs.unlink(
          applicationPath(
            this.root,
            `${REPOSITORY_SNAPSHOT_ROOT}/${id}/${entry.name}`
          )
        );
      await fs.rmdir(directory);
      this.warned.delete(id);
      return true;
    } catch (failure) {
      if ((failure as NodeJS.ErrnoException).code === "ENOENT") return true;
      if (!this.warned.has(id)) {
        this.warned.add(id);
        logger.warn("备份临时文件仍被占用或已变化，将稍后重试清理", failure);
      }
      return false;
    }
  }
  private async collect() {
    for (const [id, snapshot] of this.snapshots) {
      const consumed =
        snapshot.kind === "session" &&
        snapshot.ready &&
        (await fs
          .lstat(applicationPath(this.root, this.relative(id, "sessions")))
          .then(
            () => false,
            (failure: NodeJS.ErrnoException) => {
              if (failure.code === "ENOENT") return true;
              throw failure;
            }
          ));
      if (snapshot.expiresAt <= Date.now() || consumed)
        this.snapshots.delete(id);
    }
    for (const entry of await fs.readdir(
      applicationPath(this.root, REPOSITORY_SNAPSHOT_ROOT),
      { withFileTypes: true }
    )) {
      if (
        UUID.test(entry.name) &&
        !this.snapshots.has(entry.name.toLowerCase())
      )
        await this.clean(entry.name);
      else if (
        entry.isFile() &&
        (entry.name === "leases.json" ||
          /^leases\.json\.[a-f0-9-]{36}\.tmp$/i.test(entry.name))
      )
        await fs
          .unlink(
            applicationPath(
              this.root,
              `${REPOSITORY_SNAPSHOT_ROOT}/${entry.name}`
            )
          )
          .catch((failure) =>
            logger.warn("旧备份临时记录仍被占用，将稍后清理", failure)
          );
    }
  }
  async sweep() {
    await this.initialize();
    await this.serial(() => this.collect());
  }
  async begin(id: string, leaseMs: number, kind: "full" | "session" = "full") {
    id = this.id(id);
    await this.initialize();
    await this.serial(async () => {
      await this.collect();
      if (this.snapshots.has(id) || this.snapshots.size >= 2)
        throw error("REPOSITORY_SNAPSHOT_BUSY", "请等待当前配置备份完成后重试");
      const directory = applicationPath(
        this.root,
        `${REPOSITORY_SNAPSHOT_ROOT}/${id}`
      );
      await fs.mkdir(directory, { mode: 0o700 });
      this.snapshots.set(id, {
        expiresAt: Date.now() + leaseMs,
        kind,
        ready: false,
      });
    });
  }
  async captured(
    id: string,
    leaseMs: number
  ): Promise<RepositorySnapshotLease> {
    id = this.id(id);
    await this.initialize();
    const snapshot = this.snapshots.get(id);
    if (!snapshot || snapshot.expiresAt <= Date.now())
      throw error("REPOSITORY_LEASE_EXPIRED", "配置归档耗时过长，请重新操作");
    snapshot.ready = true;
    snapshot.expiresAt = Date.now() + leaseMs;
    return { owner: this.owner, expiresAt: snapshot.expiresAt };
  }
  private ticket(ticket?: RepositorySnapshotLease) {
    validateSnapshotLease(ticket);
    if (ticket && ticket.owner !== this.owner)
      throw error(
        "REPOSITORY_SNAPSHOT_INTERRUPTED",
        "备份期间后台已中断，请重新导出配置"
      );
    if (ticket && ticket.expiresAt <= Date.now())
      throw error("REPOSITORY_LEASE_EXPIRED", "配置归档耗时过长，请重新操作");
  }
  async check(id: string, expected?: RepositorySnapshotLease) {
    id = this.id(id);
    await this.initialize();
    this.ticket(expected);
    const snapshot = this.snapshots.get(id);
    if (snapshot && snapshot.expiresAt <= Date.now())
      throw error("REPOSITORY_LEASE_EXPIRED", "配置归档耗时过长，请重新操作");
    if (expected && (!snapshot || expected.expiresAt !== snapshot.expiresAt))
      throw error(
        "REPOSITORY_SNAPSHOT_CHANGED",
        "备份已结束或发生变化，请重新导出配置"
      );
  }
  async release(id: string, ticket?: RepositorySnapshotLease) {
    id = this.id(id);
    await this.initialize();
    await this.serial(async () => {
      const snapshot = this.snapshots.get(id);
      this.ticket(ticket);
      if (snapshot && ticket && snapshot.expiresAt !== ticket.expiresAt)
        throw error(
          "REPOSITORY_SNAPSHOT_CHANGED",
          "备份凭据已变化，请重新导出配置"
        );
      this.snapshots.delete(id);
      const cleaned = await this.clean(id);
      if (snapshot && snapshot.expiresAt <= Date.now())
        throw error("REPOSITORY_LEASE_EXPIRED", "配置归档耗时过长，请重新操作");
      if (!cleaned)
        throw error(
          "REPOSITORY_SNAPSHOT_CLEANUP_PENDING",
          "备份临时文件仍被占用，请关闭占用程序后重试"
        );
    });
  }
  async failed(id: string) {
    id = this.id(id);
    await this.initialize();
    await this.serial(async () => {
      this.snapshots.delete(id);
      await this.clean(id);
    });
  }
  close(): Promise<void> {
    return (this.stopping ??= (async () => {
      if (this.timer) clearInterval(this.timer);
      await this.started?.catch(() => {});
      if (this.timer) clearInterval(this.timer);
      await this.serial(async () => {
        const ids = [...this.snapshots.keys()];
        this.snapshots.clear();
        for (const id of ids) await this.clean(id);
      });
    })());
  }
}
