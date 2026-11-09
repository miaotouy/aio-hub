// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { lock } from "proper-lockfile";
import {
  applicationPath,
  writeAtomic,
} from "../../background-runtime/host/application-files";
import {
  REPOSITORY_DOMAIN_PATHS,
  type RepositoryDomainKey,
  type RepositorySnapshotLease,
} from "../../shared/runtime/repository-archive";
import { ToolRuntimeError } from "../tools/types";
import { createModuleLogger } from "../logging";
const logger = createModuleLogger("backend/repository-archive/leases");
export const REPOSITORY_SNAPSHOT_ROOT = "backend/repository-archives";
const FILE = REPOSITORY_SNAPSHOT_ROOT + "/leases.json";
const UUID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const STATES = [
  "capturing",
  "captured",
  "released",
  "failed",
  "interrupted",
  "expired",
] as const;
type State = (typeof STATES)[number];
type SnapshotKind = "full" | "session";
type SnapshotKey = "sessions" | "tools" | RepositoryDomainKey;
interface Lease {
  owner: string;
  pid: number;
  expiresAt: number;
  state: State;
  kind: SnapshotKind;
  directory?: { dev: string; ino: string };
  cleaned?: boolean;
  collision?: boolean;
}
interface Document {
  version: 1;
  leases: Record<string, Lease>;
}
const active = (lease: Lease) =>
  lease.state === "capturing" || lease.state === "captured";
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
function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (failure) {
    // EPERM and other uncertain failures keep a possibly live owner intact. PID reuse is conservative until expiry.
    return (failure as NodeJS.ErrnoException).code !== "ESRCH";
  }
}
/** Durable export ownership. Import staging is owned by the native host and never swept here. */
export class RepositorySnapshotLeases {
  private readonly owner = randomUUID();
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
  initialize(): Promise<void> {
    if (this.stopping)
      return Promise.reject(error("RUNTIME_STOPPED", "配置备份服务正在退出"));
    return (this.started ??= (async () => {
      await this.sweep();
      this.timer = setInterval(() => {
        void this.sweep().catch((failure) =>
          logger.warn("备份临时文件清理未完成，将稍后重试", failure)
        );
      }, this.intervalMs);
      this.timer.unref?.();
    })());
  }
  private parse(text: string): Document {
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      throw error(
        "INVALID_REPOSITORY_LEASES",
        "备份临时记录已损坏，请保留现场并重新启动应用"
      );
    }
    if (
      !object(value) ||
      value.version !== 1 ||
      !object(value.leases) ||
      Object.keys(value.leases).length > 2048
    )
      throw error(
        "INVALID_REPOSITORY_LEASES",
        "备份临时记录已损坏，请保留现场并重新启动应用"
      );
    for (const [id, lease] of Object.entries(value.leases)) {
      if (
        !UUID.test(id) ||
        id !== id.toLowerCase() ||
        !object(lease) ||
        typeof lease.owner !== "string" ||
        !UUID.test(lease.owner) ||
        !Number.isSafeInteger(lease.pid) ||
        Number(lease.pid) < 1 ||
        !Number.isSafeInteger(lease.expiresAt) ||
        Number(lease.expiresAt) < 0 ||
        !STATES.includes(lease.state as State) ||
        !["full", "session"].includes(String(lease.kind)) ||
        (lease.cleaned !== undefined && typeof lease.cleaned !== "boolean") ||
        (lease.collision !== undefined &&
          typeof lease.collision !== "boolean") ||
        (lease.directory !== undefined &&
          (!object(lease.directory) ||
            !/^\d+$/.test(String(lease.directory.dev)) ||
            !/^\d+$/.test(String(lease.directory.ino))))
      )
        throw error(
          "INVALID_REPOSITORY_LEASES",
          "备份临时记录已损坏，请保留现场并重新启动应用"
        );
    }
    return value as unknown as Document;
  }
  private async read() {
    const target = await applicationPath(this.root, FILE);
    try {
      const info = await fs.lstat(target);
      if (!info.isFile() || info.isSymbolicLink() || info.size > 2 * 1024 ** 2)
        throw error(
          "INVALID_REPOSITORY_LEASES",
          "备份临时记录无效，请保留现场并重新启动应用"
        );
      return this.parse(await fs.readFile(target, "utf8"));
    } catch (failure) {
      if ((failure as NodeJS.ErrnoException).code === "ENOENT")
        return { version: 1, leases: {} } as Document;
      throw failure;
    }
  }
  private async clean(id: string, lease: Lease) {
    if (lease.cleaned) return;
    if (lease.collision) {
      lease.cleaned = true;
      return;
    }
    try {
      const directory = await applicationPath(
        this.root,
        `${REPOSITORY_SNAPSHOT_ROOT}/${id}`
      );
      let info;
      try {
        info = await fs.lstat(directory, { bigint: true });
      } catch (failure) {
        if ((failure as NodeJS.ErrnoException).code !== "ENOENT") throw failure;
        lease.cleaned = true;
        this.warned.delete(id);
        return;
      }
      if (
        !info.isDirectory() ||
        info.isSymbolicLink() ||
        (lease.directory &&
          (String(info.dev) !== lease.directory.dev ||
            String(info.ino) !== lease.directory.ino))
      )
        throw error(
          "REPOSITORY_SNAPSHOT_CHANGED",
          "备份临时目录已变化，请关闭占用程序并检查应用数据目录"
        );
      const entries = await fs.readdir(directory, { withFileTypes: true });
      if (!lease.directory && entries.length)
        throw error(
          "REPOSITORY_SNAPSHOT_CHANGED",
          "备份临时目录包含未知文件，请保留现场并检查应用数据目录"
        );
      const names = new Set(
        ["sessions", "tools", ...Object.keys(REPOSITORY_DOMAIN_PATHS)].flatMap(
          (key) =>
            ["", "-wal", "-shm", "-journal"].map(
              (suffix) => `${key}.sqlite${suffix}`
            )
        )
      );
      // Preflight the complete directory before unlinking anything. Never follow links or recursively remove unknown data.
      for (const entry of entries) {
        if (!entry.isFile() || entry.isSymbolicLink() || !names.has(entry.name))
          throw error(
            "REPOSITORY_SNAPSHOT_CHANGED",
            "备份临时目录包含未知文件，请保留现场并检查应用数据目录"
          );
        await applicationPath(
          this.root,
          `${REPOSITORY_SNAPSHOT_ROOT}/${id}/${entry.name}`
        );
      }
      for (const entry of entries)
        await fs.unlink(
          await applicationPath(
            this.root,
            `${REPOSITORY_SNAPSHOT_ROOT}/${id}/${entry.name}`
          )
        );
      await fs.rmdir(directory);
      lease.cleaned = true;
      this.warned.delete(id);
    } catch (failure) {
      if (!this.warned.has(id)) {
        this.warned.add(id);
        logger.warn(
          "备份临时文件仍被占用或已变化，将保留现场并稍后重试",
          failure
        );
      }
    }
  }
  private transaction<T>(
    action: (doc: Document, save: () => Promise<void>) => Promise<T>
  ): Promise<T> {
    const next = this.pending
      .catch(() => {})
      .then(async () => {
        const directory = await applicationPath(
          this.root,
          REPOSITORY_SNAPSHOT_ROOT
        );
        await fs.mkdir(directory, { recursive: true, mode: 0o700 });
        let compromised: Error | undefined;
        const lockfilePath = await applicationPath(
          this.root,
          REPOSITORY_SNAPSHOT_ROOT + "/owner.lock"
        );
        const release = await lock(lockfilePath, {
          realpath: false,
          lockfilePath,
          stale: 5000,
          update: 1000,
          retries: {
            retries: 100,
            factor: 1,
            minTimeout: 100,
            maxTimeout: 100,
          },
          onCompromised: (failure) => {
            compromised = failure;
          },
        });
        try {
          const doc = await this.read();
          const save = async () => {
            if (compromised)
              throw error(
                "REPOSITORY_LEASE_OWNER_LOST",
                "备份临时记录保存锁已失效，请重新启动应用"
              );
            for (let attempt = 0; ; attempt++) {
              try {
                await writeAtomic(
                  await applicationPath(this.root, FILE),
                  JSON.stringify(doc),
                  0o600
                );
                break;
              } catch (failure) {
                // Windows readers and antivirus may briefly deny replacement of the ledger.
                if (
                  attempt >= 4 ||
                  !["EPERM", "EACCES", "EBUSY"].includes(
                    (failure as NodeJS.ErrnoException).code ?? ""
                  )
                )
                  throw failure;
                await new Promise((resolve) =>
                  setTimeout(resolve, 25 * 2 ** attempt)
                );
                if (compromised)
                  throw error(
                    "REPOSITORY_LEASE_OWNER_LOST",
                    "备份临时记录保存锁已失效，请重新启动应用"
                  );
              }
            }
          };
          let invalidated = false;
          for (const [id, lease] of Object.entries(doc.leases))
            if (active(lease)) {
              if (lease.expiresAt <= Date.now()) {
                lease.state = "expired";
                invalidated = true;
              } else if (!alive(lease.pid)) {
                lease.state = "interrupted";
                invalidated = true;
              } else if (
                lease.kind === "session" &&
                lease.state === "captured"
              ) {
                try {
                  await fs.lstat(
                    await applicationPath(
                      this.root,
                      this.relative(id, "sessions")
                    )
                  );
                } catch (failure) {
                  if ((failure as NodeJS.ErrnoException).code !== "ENOENT")
                    throw failure;
                  // Legacy callers acknowledge consumption by removing the returned standalone file.
                  lease.state = "released";
                  invalidated = true;
                }
              }
            }
          // Persist invalidation before deleting files: a retried native release must keep reporting interruption.
          if (invalidated) await save();
          for (const [id, lease] of Object.entries(doc.leases))
            if (!active(lease)) await this.clean(id, lease);
          for (const entry of await fs.readdir(directory, {
            withFileTypes: true,
          }))
            if (
              entry.isFile() &&
              /^leases\.json\.[a-f0-9-]{36}\.tmp$/i.test(entry.name)
            )
              await fs.unlink(
                await applicationPath(
                  this.root,
                  `${REPOSITORY_SNAPSHOT_ROOT}/${entry.name}`
                )
              );
          const result = await action(doc, save);
          const completed = Object.entries(doc.leases).filter(
            ([, lease]) => lease.cleaned && !active(lease)
          );
          for (const [id] of completed.slice(
            0,
            Math.max(0, completed.length - 128)
          ))
            delete doc.leases[id];
          await save();
          return result;
        } finally {
          await release();
        }
      });
    this.pending = next;
    return next;
  }
  sweep() {
    return this.transaction(async () => {});
  }
  async begin(id: string, leaseMs: number, kind: SnapshotKind = "full") {
    id = this.id(id);
    await this.initialize();
    return this.transaction(async (doc, save) => {
      const previous = doc.leases[id];
      if (
        previous &&
        previous.state !== "failed" &&
        !(
          previous.owner === this.owner &&
          previous.state === "released" &&
          previous.cleaned
        )
      )
        this.assertAvailable(previous);
      if (previous && !previous.cleaned)
        throw error(
          "REPOSITORY_SNAPSHOT_CLEANUP_PENDING",
          "备份临时文件仍被占用，请关闭占用程序后重试"
        );
      if (
        Object.values(doc.leases).filter((lease) => active(lease)).length >= 2
      )
        throw error("REPOSITORY_SNAPSHOT_BUSY", "请等待当前配置备份完成后重试");
      if (
        Object.values(doc.leases).filter(
          (lease) => !lease.cleaned && !active(lease)
        ).length >= 64
      )
        throw error(
          "REPOSITORY_SNAPSHOT_CLEANUP_PENDING",
          "备份临时文件仍被占用，请关闭占用程序后重试"
        );
      const lease: Lease = {
        owner: this.owner,
        pid: process.pid,
        expiresAt: Date.now() + leaseMs,
        state: "capturing",
        kind,
      };
      doc.leases[id] = lease;
      await save();
      const directory = await applicationPath(
        this.root,
        `${REPOSITORY_SNAPSHOT_ROOT}/${id}`
      );
      try {
        await fs.mkdir(directory, { mode: 0o700 });
        const info = await fs.lstat(directory, { bigint: true });
        lease.directory = { dev: String(info.dev), ino: String(info.ino) };
        await save();
      } catch (failure) {
        if ((failure as NodeJS.ErrnoException).code === "EEXIST")
          lease.collision = true;
        lease.state = "failed";
        await save();
        await this.clean(id, lease);
        await save();
        throw failure;
      }
    });
  }
  private assertAvailable(lease: Lease) {
    if (lease.state === "expired")
      throw error("REPOSITORY_LEASE_EXPIRED", "配置归档耗时过长，请重新操作");
    if (lease.state === "interrupted")
      throw error(
        "REPOSITORY_SNAPSHOT_INTERRUPTED",
        "备份期间后台已中断，请重新导出配置"
      );
    if (active(lease))
      throw error(
        "REPOSITORY_SNAPSHOT_BUSY",
        "该备份正由其他请求持有，请等待完成后重试"
      );
    throw error("REPOSITORY_SNAPSHOT_RELEASED", "备份已结束，请重新导出配置");
  }
  async captured(id: string, leaseMs: number) {
    id = this.id(id);
    return this.transaction(async (doc) => {
      const lease = doc.leases[id];
      if (!lease || lease.owner !== this.owner || lease.state !== "capturing") {
        if (lease) this.assertAvailable(lease);
        throw error(
          "REPOSITORY_SNAPSHOT_CHANGED",
          "备份临时记录已变化，请重新导出配置"
        );
      }
      lease.state = "captured";
      lease.expiresAt = Date.now() + leaseMs;
      return { owner: lease.owner, expiresAt: lease.expiresAt };
    });
  }
  async check(id: string, expected?: RepositorySnapshotLease) {
    id = this.id(id);
    await this.initialize();
    return this.transaction(async (doc) => {
      const lease = doc.leases[id];
      if (
        expected &&
        (!lease ||
          lease.owner !== expected.owner ||
          lease.expiresAt !== expected.expiresAt)
      )
        throw error(
          "REPOSITORY_SNAPSHOT_CHANGED",
          "备份临时记录已变化，请重新导出配置"
        );
      if (
        lease &&
        ((lease.owner === this.owner && active(lease)) ||
          (lease.state === "failed" && lease.cleaned))
      )
        return;
      if (lease) this.assertAvailable(lease);
    });
  }
  async release(id: string, ticket?: RepositorySnapshotLease) {
    id = this.id(id);
    validateSnapshotLease(ticket);
    ticket = ticket ? { ...ticket } : undefined;
    await this.initialize();
    const state = await this.transaction(async (doc, save) => {
      const lease = doc.leases[id];
      if (!lease) {
        // The native ticket keeps interruption/expiry observable even after bounded receipt compaction.
        if (ticket?.owner && ticket.owner !== this.owner)
          return "interrupted" as const;
        if (ticket && ticket.expiresAt <= Date.now()) return "expired" as const;
        return undefined;
      }
      if (
        ticket &&
        (ticket.owner !== lease.owner || ticket.expiresAt !== lease.expiresAt)
      )
        throw error(
          "REPOSITORY_SNAPSHOT_CHANGED",
          "备份租约已变化，请重新导出配置"
        );
      if (active(lease)) {
        if (lease.owner !== this.owner) this.assertAvailable(lease);
        lease.state = "released";
        await save();
      }
      await this.clean(id, lease);
      if (!lease.cleaned)
        throw error(
          "REPOSITORY_SNAPSHOT_CLEANUP_PENDING",
          "备份临时文件仍被占用，请关闭占用程序后重试"
        );
      return lease.state;
    });
    if (state === "expired" || state === "interrupted")
      this.assertAvailable({ state } as Lease);
  }
  async failed(id: string) {
    id = this.id(id);
    await this.transaction(async (doc, save) => {
      const lease = doc.leases[id];
      if (!lease || lease.owner !== this.owner || !active(lease)) return;
      lease.state = "failed";
      await save();
      await this.clean(id, lease);
    });
  }
  close(): Promise<void> {
    if (this.stopping) return this.stopping;
    if (this.timer) clearInterval(this.timer);
    this.stopping = (async () => {
      await this.started?.catch(() => {});
      if (this.timer) clearInterval(this.timer);
      await this.transaction(async (doc, save) => {
        for (const lease of Object.values(doc.leases))
          if (lease.owner === this.owner && active(lease))
            lease.state = "interrupted";
        await save();
        for (const [id, lease] of Object.entries(doc.leases))
          if (!active(lease)) await this.clean(id, lease);
      });
    })();
    return this.stopping;
  }
}
