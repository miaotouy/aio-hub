// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import { createHash } from "node:crypto";
import { lock } from "proper-lockfile";
import {
  applicationPath,
  writeAtomic,
} from "../../background-runtime/host/application-files";
import { ToolRuntimeError } from "../tools/types";
import { isEntityId } from "../../shared/runtime/entity-id";
import { VCP_MESSAGE_TYPES, type VcpMessage } from "../../shared/vcp/messages";
const FILE = "vcp-connector/messages.json",
  LIMIT = 32 * 1024 * 1024,
  META = "__vcpRuntimeBackend";
const object = (v: unknown): v is Record<string, any> =>
  !!v && typeof v === "object" && !Array.isArray(v);
function invalid(): never {
  throw new ToolRuntimeError(
    "VCP_HISTORY_INVALID",
    "VCP 历史记录格式无效，原文件已保留，请修复后重试"
  );
}
async function readHistory(filename: string): Promise<string | null> {
  let file;
  try {
    file = await fs.open(filename, "r");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > LIMIT) invalid();
    const chunks: Buffer[] = [];
    let size = 0;
    while (size <= LIMIT) {
      const chunk = Buffer.alloc(Math.min(65536, LIMIT + 1 - size));
      const { bytesRead } = await file.read(chunk, 0, chunk.length, null);
      if (!bytesRead) break;
      chunks.push(chunk.subarray(0, bytesRead));
      size += bytesRead;
    }
    if (size > LIMIT) invalid();
    try {
      return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
        Buffer.concat(chunks)
      );
    } catch {
      invalid();
    }
  } finally {
    await file.close();
  }
}
function parseHistory(raw: string | null): Record<string, any> {
  let value: Record<string, any> = { list: [] };
  if (raw !== null) {
    try {
      value = JSON.parse(raw.replace(/^\uFEFF/, ""));
    } catch {
      invalid();
    }
    if (
      !object(value) ||
      !Array.isArray(value.list) ||
      value.list.length > 100000 ||
      value.list.some(
        (m: unknown) =>
          !object(m) ||
          !([...VCP_MESSAGE_TYPES, "UNKNOWN"] as string[]).includes(m.type)
      )
    )
      invalid();
    const meta = value[META];
    if (
      meta !== undefined &&
      (!object(meta) ||
        meta.version !== 1 ||
        !Number.isSafeInteger(meta.sequence) ||
        meta.sequence < value.list.length ||
        !Array.isArray(meta.clears) ||
        meta.clears.length > 128 ||
        new Set(meta.clears.map((v: any) => v?.id)).size !==
          meta.clears.length ||
        meta.clears.some(
          (v: any) =>
            !object(v) ||
            !isEntityId(v.id) ||
            !Number.isSafeInteger(v.before) ||
            v.before < 0 ||
            !Number.isSafeInteger(v.after) ||
            v.after !== v.before + 1 ||
            v.after > meta.sequence
        ))
    )
      invalid();
  }
  return value;
}
/** One physical owner, including legacy migration and explicit clear receipts. */
export class VcpHistory {
  private value: Record<string, any> = { list: [] };
  private raw: string | null = null;
  private loaded = false;
  private legacy = false;
  private loading?: Promise<void>;
  private release?: () => Promise<void>;
  private compromised?: Error;
  private queue: Promise<unknown> = Promise.resolve();
  private timer?: ReturnType<typeof setTimeout>;
  private dirty = false;
  private pendingMessages = 0;
  private pendingBytes = 0;
  private closing = false;
  error = "";
  constructor(
    private root: string,
    private changed: () => void
  ) {}
  get sequence(): number {
    return this.value[META]?.sequence ?? this.value.list.length;
  }
  get messages(): VcpMessage[] {
    return structuredClone(this.value.list);
  }
  private async ensureOwner() {
    if (this.compromised)
      throw new ToolRuntimeError(
        "VCP_HISTORY_LOCK_LOST",
        "VCP 历史记录写锁失效，请重新启动应用"
      );
    const dir = await applicationPath(this.root, "vcp-connector");
    await fs.mkdir(dir, { recursive: true });
    const target = await applicationPath(
      this.root,
      "vcp-connector/runtime.lock"
    );
    try {
      this.release ??= await lock(target, {
        realpath: false,
        lockfilePath: target,
        stale: 30000,
        update: 5000,
        retries: 0,
        onCompromised: (error) => {
          this.compromised = error;
          this.error = "VCP 历史记录写锁失效，请重新启动应用";
          this.changed();
        },
      });
    } catch {
      throw new ToolRuntimeError(
        "VCP_RUNTIME_IN_USE",
        "VCP 运行记录正在由其他实例使用，请关闭该实例后重试"
      );
    }
  }
  private archiveBarrier?: Promise<void>;
  async initialize(): Promise<void> {
    if (this.archiveBarrier)
      return this.archiveBarrier.then(() => this.initialize());
    if (this.loaded) return;
    if (this.loading) return this.loading;
    this.loading = (async () => {
      await this.ensureOwner();
      try {
        this.raw = await readHistory(await applicationPath(this.root, FILE));
        if (this.raw !== null) {
          this.value = parseHistory(this.raw);
        }
        this.legacy = this.raw !== null && this.value[META] === undefined;
        await applicationPath(this.root, FILE);
        this.loaded = true;
        this.error = "";
      } catch (e) {
        await this.release?.().catch(() => {});
        this.release = undefined;
        this.raw = null;
        this.value = { list: [] };
        throw e;
      }
    })()
      .catch((error) => {
        const message =
          error instanceof ToolRuntimeError
            ? error.message
            : "VCP 历史记录读取失败，请检查文件权限后重试";
        if (this.error !== message) {
          this.error = message;
          this.changed();
        }
        throw error;
      })
      .finally(() => {
        this.loading = undefined;
      });
    return this.loading;
  }
  async archiveScope<T>(
    action: () => Promise<T>,
    restoring: boolean
  ): Promise<T> {
    if (restoring) await this.loading?.catch(() => {});
    else await this.initialize();
    return this.serial(async () => {
      await this.ensureOwner();
      if (this.timer) clearTimeout(this.timer);
      this.timer = undefined;
      await this.flushNow();
      let release!: () => void;
      this.archiveBarrier = new Promise<void>((done) => {
        release = done;
      });
      try {
        return await action();
      } finally {
        if (restoring) {
          this.value = { list: [] };
          this.raw = null;
          this.loaded = false;
          this.dirty = false;
          this.legacy = false;
        }
        this.archiveBarrier = undefined;
        release();
      }
    });
  }
  async validateArchive(paths?: readonly string[]) {
    if (paths && !paths.some((path) => path.toLowerCase() === FILE)) return;
    parseHistory(await readHistory(await applicationPath(this.root, FILE)));
  }
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    if (this.closing)
      return Promise.reject(
        new ToolRuntimeError("VCP_RUNTIME_STOPPED", "VCP 服务正在退出")
      );
    const task = this.queue.catch(() => {}).then(fn);
    this.queue = task;
    return task;
  }
  private state() {
    return (
      this.value[META] ?? { version: 1, sequence: this.sequence, clears: [] }
    );
  }
  private async persist(value: Record<string, any>) {
    if (this.compromised)
      throw new ToolRuntimeError(
        "VCP_HISTORY_LOCK_LOST",
        "VCP 历史记录写锁失效，请重新启动应用"
      );
    const filename = await applicationPath(this.root, FILE);
    const original = await readHistory(filename);
    if (original !== this.raw)
      throw new ToolRuntimeError(
        "VCP_HISTORY_CONFLICT",
        "VCP 历史记录已有外部修改，请保留原文件并重新启动应用"
      );
    const content = JSON.stringify(value);
    if (Buffer.byteLength(content) > LIMIT) invalid();
    if (this.raw !== null && this.legacy) {
      const digest = createHash("sha256").update(this.raw).digest("hex");
      await writeAtomic(
        await applicationPath(
          this.root,
          "vcp-connector/backups/messages-" + digest + ".json"
        ),
        this.raw,
        0o600
      );
    }
    await writeAtomic(await applicationPath(this.root, FILE), content, 0o600);
    this.raw = content;
    this.legacy = false;
  }
  private async flushNow() {
    if (!this.dirty) return;
    await this.persist(this.value);
    this.dirty = false;
    this.error = "";
  }
  async append(message: VcpMessage, max: number) {
    const bytes = Buffer.byteLength(JSON.stringify(message));
    if (bytes > 8 * 1024 * 1024)
      throw new ToolRuntimeError(
        "VCP_MESSAGE_TOO_LARGE",
        "VCP 消息过大，请检查服务端输出"
      );
    if (this.pendingMessages >= 256 || this.pendingBytes + bytes > LIMIT)
      throw new ToolRuntimeError(
        "VCP_HISTORY_BUSY",
        "VCP 历史队列已满，请等待配置备份或磁盘写入完成"
      );
    const input = structuredClone(message);
    this.pendingMessages++;
    this.pendingBytes += bytes;
    try {
      return await this.serial(async () => {
        await this.initialize();
        const meta = structuredClone(this.state());
        if (meta.sequence >= Number.MAX_SAFE_INTEGER) invalid();
        meta.sequence++;
        const next = {
          ...this.value,
          list: [...this.value.list, input],
          [META]: meta,
        };
        next.list = next.list.slice(-max);
        if (Buffer.byteLength(JSON.stringify(next)) > LIMIT) {
          const list = next.list;
          let low = 0,
            high = list.length;
          while (low < high) {
            const keep = Math.ceil((low + high) / 2);
            next.list = list.slice(-keep);
            if (Buffer.byteLength(JSON.stringify(next)) <= LIMIT) low = keep;
            else high = keep - 1;
          }
          next.list = low ? list.slice(-low) : [];
          if (Buffer.byteLength(JSON.stringify(next)) > LIMIT) invalid();
        }
        this.value = next;
        this.dirty = true;
        if (!this.timer)
          this.timer = setTimeout(() => {
            this.timer = undefined;
            void this.serial(() => this.flushNow()).catch((e) => {
              this.error = e.message;
              this.changed();
            });
          }, 250);
      });
    } finally {
      this.pendingMessages--;
      this.pendingBytes -= bytes;
    }
  }
  trim(max: number) {
    return this.serial(async () => {
      await this.initialize();
      if (this.value.list.length > max) {
        this.value = {
          ...this.value,
          list: this.value.list.slice(-max),
          [META]: this.state(),
        };
        this.dirty = true;
        await this.flushNow();
      }
    });
  }
  clear(id: string, expectedSequence: number) {
    return this.serial(async () => {
      await this.initialize();
      if (!isEntityId(id) || !Number.isSafeInteger(expectedSequence))
        throw new ToolRuntimeError(
          "VCP_REQUEST_INVALID",
          "请重新加载 VCP 消息后清空"
        );
      const state = structuredClone(this.state()),
        prior = state.clears.find((v: any) => v.id === id);
      if (prior) {
        if (prior.before !== expectedSequence)
          throw new ToolRuntimeError(
            "VCP_OPERATION_CONFLICT",
            "此操作已用于其他清空请求"
          );
        return { sequence: prior.after };
      }
      if (expectedSequence !== this.sequence)
        throw new ToolRuntimeError(
          "VCP_HISTORY_CONFLICT",
          "有新消息到达，请重新确认清空"
        );
      if (state.sequence >= Number.MAX_SAFE_INTEGER) invalid();
      state.sequence++;
      state.clears = [
        ...state.clears,
        { id, before: expectedSequence, after: state.sequence },
      ].slice(-128);
      const next = { ...this.value, list: [], [META]: state };
      await this.persist(next);
      this.value = next;
      this.dirty = false;
      this.error = "";
      return { sequence: state.sequence };
    });
  }
  async shutdown() {
    if (this.closing) return;
    this.closing = true;
    if (this.timer) clearTimeout(this.timer);
    await this.loading?.catch(() => {});
    await this.queue.catch(() => {});
    try {
      await this.flushNow();
    } finally {
      await this.release?.().catch(() => {});
      this.release = undefined;
    }
  }
}
