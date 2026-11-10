// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { lock } from "proper-lockfile";
import {
  applicationPath,
  writeAtomic,
} from "../../background-runtime/host/application-files";
import { DEFAULT_QUICK_ACTION_SETS } from "../../shared/quick-actions/defaults";
import type { QuickActionSet } from "../../shared/quick-actions/types";
import type {
  QuickActionMutation,
  QuickActionReceipt,
  QuickActionSnapshot,
} from "../../shared/runtime/quick-actions";
import type { JsonValue } from "../../shared/runtime/tools";
import { stableJson } from "../../shared/runtime/json";
import { isEntityId } from "../../shared/runtime/entity-id";
import { assertJson, ToolRuntimeError } from "../tools/types";
export const QUICK_ACTION_FILE = "llm-chat/quick-actions-index.json";
const LOCK = "llm-chat/quick-actions.lock",
  MAX_BYTES = 32 * 1024 ** 2;
const queues = new Map<string, Promise<unknown>>();
const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const hash = (v: string | Uint8Array) =>
  createHash("sha256").update(v).digest("hex");
const token = (v: unknown): v is string =>
  typeof v === "string" && /^[a-f0-9-]{36}$/.test(v);
function fail(code: string, message: string): never {
  throw new ToolRuntimeError("QUICK_ACTION_" + code, message);
}
function identity(v: unknown): asserts v is string {
  if (!isEntityId(v)) fail("INVALID", "快捷操作标识无效");
}
function document(value: unknown): QuickActionSet {
  assertJson(value);
  if (
    !object(value) ||
    !isEntityId(value.id) ||
    typeof value.name !== "string" ||
    !value.name.trim() ||
    typeof value.isEnabled !== "boolean" ||
    typeof value.updatedAt !== "string" ||
    !Number.isFinite(Date.parse(value.updatedAt)) ||
    !Array.isArray(value.actions) ||
    value.actions.length > 10000
  )
    fail("INVALID", "快捷操作组格式无效，请检查名称、更新时间和操作列表");
  if (value.description !== undefined && typeof value.description !== "string")
    fail("INVALID", "快捷操作组描述需要文本");
  const ids = new Set<string>();
  for (const action of value.actions) {
    if (
      !object(action) ||
      !isEntityId(action.id) ||
      ids.has(action.id) ||
      typeof action.label !== "string" ||
      typeof action.content !== "string" ||
      typeof action.autoSend !== "boolean"
    )
      fail("INVALID", "快捷操作内容无效，操作标识需保持唯一");
    ids.add(action.id);
    if (action.isEnabled !== undefined && typeof action.isEnabled !== "boolean")
      fail("INVALID", "快捷操作启用状态无效");
    for (const key of ["description", "hotkey"])
      if (action[key] !== undefined && typeof action[key] !== "string")
        fail("INVALID", "快捷操作文本字段无效");
    if (action.lineProcessing !== undefined) {
      const line = action.lineProcessing;
      if (!object(line) || typeof line.enabled !== "boolean")
        fail("INVALID", "逐行处理配置无效");
      for (const key of [
        "prefix",
        "suffix",
        "regexPattern",
        "regexReplace",
        "regexFlags",
      ])
        if (line[key] !== undefined && typeof line[key] !== "string")
          fail("INVALID", "逐行处理文本字段无效");
    }
  }
  const result = structuredClone(value) as unknown as QuickActionSet;
  delete result.repositoryRevision;
  return result;
}
interface State {
  schema: 1;
  generation: string;
  records: Array<{ revision: string; document: QuickActionSet }>;
  operations: Array<{
    id: string;
    fingerprint: string;
    receipt: QuickActionReceipt;
  }>;
}
/** One atomic file owns group contents, ordering, versions and retry receipts. Legacy files remain byte-preserved migration inputs. */
export class QuickActionRepository {
  private stopping = false;
  private archiveCheck?: () => Promise<void>;
  private archived = false;
  private pending = new Set<Promise<unknown>>();
  constructor(
    private root: string,
    private changed?: () => void
  ) {}
  private safe(relative: string) {
    return applicationPath(this.root, relative);
  }
  private async optional(relative: string): Promise<Buffer | null> {
    try {
      const file = await fs.open(await this.safe(relative), "r");
      try {
        const info = await file.stat();
        if (!info.isFile() || info.size > MAX_BYTES)
          fail("INVALID", "快捷操作文件过大或类型无效，请检查原文件");
        const raw = Buffer.alloc(info.size + 1);
        let size = 0;
        while (size < raw.length) {
          const read = await file.read(raw, size, raw.length - size, null);
          if (!read.bytesRead) break;
          size += read.bytesRead;
        }
        if (size !== info.size)
          fail("CONFLICT", "快捷操作文件在读取期间变化，请重新加载");
        await this.safe(relative);
        return raw.subarray(0, size);
      } finally {
        await file.close();
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }
  private parse(raw: Buffer): unknown {
    try {
      const value: unknown = JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(raw)
      );
      assertJson(value);
      return value;
    } catch {
      return fail(
        "INVALID",
        "快捷操作文件格式损坏，原文件已保留，请修复或恢复备份后重新加载"
      );
    }
  }
  private snapshot(state: State): QuickActionSnapshot {
    return {
      revision: state.generation,
      sets: state.records.map((r) => ({
        ...structuredClone(r.document),
        repositoryRevision: r.revision,
      })),
    };
  }
  private validate(value: unknown): State {
    if (
      !object(value) ||
      value.schema !== 1 ||
      !token(value.generation) ||
      !Array.isArray(value.records) ||
      value.records.length > 4096 ||
      !Array.isArray(value.operations) ||
      value.operations.length > 128
    )
      fail("INVALID", "快捷操作保存记录无效，请检查原文件");
    const ids = new Set<string>();
    for (const record of value.records) {
      if (!object(record) || !token(record.revision))
        fail("INVALID", "快捷操作组版本无效");
      const set = document(record.document);
      if (ids.has(set.id)) fail("INVALID", "快捷操作组标识重复");
      ids.add(set.id);
    }
    const operations = new Set<string>();
    for (const operation of value.operations) {
      if (
        !object(operation) ||
        !isEntityId(operation.id) ||
        operations.has(operation.id) ||
        typeof operation.fingerprint !== "string" ||
        !/^[a-f0-9]{64}$/.test(operation.fingerprint) ||
        !object(operation.receipt) ||
        !token(operation.receipt.revision) ||
        !Array.isArray(operation.receipt.sets) ||
        operation.receipt.sets.some(
          (v: unknown) =>
            !object(v) ||
            !isEntityId(v.id) ||
            (v.revision !== null && !token(v.revision))
        )
      )
        fail("INVALID", "快捷操作重试回执无效，请检查原文件");
      operations.add(operation.id);
    }
    return value as unknown as State;
  }
  private async same(relative: string, raw: Buffer | null) {
    const latest = await this.optional(relative);
    if ((raw === null) !== (latest === null) || (raw && !raw.equals(latest!)))
      fail("CONFLICT", "快捷操作已有外部更新，请保留编辑并重新加载");
  }
  private async commit(state: State, check: () => Promise<void>) {
    const text = JSON.stringify(
      { version: "2.0.0", repository: state },
      null,
      2
    );
    if (Buffer.byteLength(text) > MAX_BYTES)
      fail("INVALID", "快捷操作库过大，请精简后重试");
    await check();
    await writeAtomic(await this.safe(QUICK_ACTION_FILE), text, 0o600);
    return Buffer.from(text);
  }
  private async load(
    check: () => Promise<void>,
    persist = true
  ): Promise<{ state: State; raw: Buffer | null }> {
    const raw = await this.optional(QUICK_ACTION_FILE);
    const value = raw === null ? null : this.parse(raw);
    if (
      object(value) &&
      Object.prototype.hasOwnProperty.call(value, "repository")
    )
      return { state: this.validate(value.repository), raw: raw! };
    if (
      value !== null &&
      (!object(value) || !Array.isArray(value.quickActionSets))
    )
      fail("INVALID", "快捷操作索引格式无效，原文件已保留");
    const inputs: Array<{ relative: string; raw: Buffer }> =
      raw === null ? [] : [{ relative: QUICK_ACTION_FILE, raw }];
    const ids = new Set<string>();
    for (const meta of object(value)
      ? (value.quickActionSets as unknown[])
      : []) {
      if (!object(meta)) fail("INVALID", "快捷操作索引条目无效");
      identity(meta.id);
      if (ids.has(meta.id)) fail("INVALID", "快捷操作索引标识重复");
      ids.add(meta.id);
    }
    const directory = "llm-chat/quick-actions";
    const entries = await fs
      .readdir(await this.safe(directory), { withFileTypes: true })
      .catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return [];
        throw error;
      });
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.name.endsWith(".json")) continue;
      if (!entry.isFile())
        fail("INVALID", "历史快捷操作文件包含链接或特殊条目，请检查原目录");
      const id = entry.name.slice(0, -5);
      identity(id);
      ids.add(id);
    }
    const records: State["records"] = [];
    for (const id of ids) {
      const relative = directory + "/" + id + ".json",
        content = await this.optional(relative);
      if (content === null)
        fail(
          "LEGACY_MISSING",
          "快捷操作组文件缺失，请修复索引或恢复备份：" + id
        );
      const set = document(this.parse(content));
      if (set.id !== id) fail("INVALID", "快捷操作文件与组标识不一致：" + id);
      inputs.push({ relative, raw: content });
      records.push({ document: set, revision: randomUUID() });
    }
    if (raw === null && !ids.size)
      for (const set of DEFAULT_QUICK_ACTION_SETS)
        records.push({ document: document(set), revision: randomUUID() });
    const state: State = {
      schema: 1,
      generation: randomUUID(),
      records,
      operations: [],
    };
    if (!persist) return { state, raw };
    for (const input of inputs) {
      await this.same(input.relative, input.raw);
      await writeAtomic(
        await this.safe(
          "llm-chat/backups/quick-actions/" + hash(input.raw) + ".json"
        ),
        input.raw,
        0o600
      );
    }
    // Recheck all inputs after backups so a concurrent external edit cannot be silently accepted.
    for (const input of inputs) await this.same(input.relative, input.raw);
    await this.same(QUICK_ACTION_FILE, raw);
    const committed = await this.commit(state, check);
    return { state, raw: committed };
  }
  private transaction<T>(
    action: (
      state: State,
      raw: Buffer | null,
      check: () => Promise<void>
    ) => Promise<T>,
    persist = true
  ): Promise<T> {
    if (this.archived)
      return Promise.reject(
        new ToolRuntimeError(
          "REPOSITORY_RESTORING",
          "配置归档正在处理，请稍后重试快捷操作"
        )
      );
    return this.serial(async (check) => {
      const { state, raw } = await this.load(check, persist);
      return action(state, raw, check);
    });
  }
  private serial<T>(
    action: (check: () => Promise<void>) => Promise<T>
  ): Promise<T> {
    if (this.stopping)
      return Promise.reject(
        new ToolRuntimeError("QUICK_ACTION_STOPPED", "快捷操作后台正在退出")
      );
    const key =
      process.platform === "win32"
        ? path.resolve(this.root).toLowerCase()
        : path.resolve(this.root);
    const task = (queues.get(key) ?? Promise.resolve())
      .catch(() => {})
      .then(async () => {
        await fs.mkdir(await this.safe("llm-chat"), { recursive: true });
        const lockfilePath = await this.safe(LOCK);
        let compromised: Error | undefined;
        const release = await lock(lockfilePath, {
          realpath: false,
          lockfilePath,
          stale: 30000,
          update: 5000,
          retries: { retries: 200, factor: 1, minTimeout: 25, maxTimeout: 25 },
          onCompromised: (error) => {
            compromised = error;
          },
        });
        const check = async () => {
          if (compromised) fail("LOCK_LOST", "快捷操作保存锁已失效，请重试");
          await this.safe(QUICK_ACTION_FILE);
          await this.safe(LOCK);
        };
        try {
          await check();
          return await action(check);
        } finally {
          await release().catch((error) => {
            if (!compromised) throw error;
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
  read() {
    return this.transaction(async (state) => this.snapshot(state));
  }
  async mutate(input: QuickActionMutation): Promise<QuickActionReceipt> {
    assertJson(input);
    if (
      !object(input) ||
      Object.keys(input).some(
        (k) => !["operationId", "upserts", "deletes"].includes(k)
      ) ||
      !isEntityId(input.operationId) ||
      !Array.isArray(input.upserts) ||
      !Array.isArray(input.deletes) ||
      (!input.upserts.length && !input.deletes.length) ||
      input.upserts.length + input.deletes.length > 4096
    )
      fail("INVALID", "快捷操作保存参数无效");
    const command = structuredClone(input),
      ids = new Set<string>();
    for (const item of command.upserts) {
      if (
        !object(item) ||
        (item.expectedRevision !== null && !token(item.expectedRevision))
      )
        fail("INVALID", "请先加载快捷操作组后保存");
      item.set = document(item.set);
      if (ids.has(item.set.id)) fail("INVALID", "同一操作重复修改了快捷操作组");
      ids.add(item.set.id);
    }
    for (const item of command.deletes) {
      if (
        !object(item) ||
        !isEntityId(item.id) ||
        !token(item.expectedRevision) ||
        ids.has(item.id)
      )
        fail("INVALID", "请重新选择要删除的快捷操作组");
      ids.add(item.id);
    }
    const fingerprint = hash(
      stableJson({
        upserts: command.upserts,
        deletes: command.deletes,
      } as unknown as JsonValue)
    );
    return this.transaction(async (state, raw, check) => {
      const prior = state.operations.find(
        (op) => op.id === command.operationId
      );
      if (prior) {
        if (prior.fingerprint !== fingerprint)
          fail("OPERATION_CONFLICT", "保存操作已用于其他内容，请重新提交");
        return structuredClone(prior.receipt);
      }
      const find = (id: string) =>
        state.records.find((r) => r.document.id === id);
      for (const item of command.upserts)
        if ((find(item.set.id)?.revision ?? null) !== item.expectedRevision)
          fail(
            "CONFLICT",
            "快捷操作组已更新，当前草稿已保留，请重新加载后合并"
          );
      for (const item of command.deletes)
        if (find(item.id)?.revision !== item.expectedRevision)
          fail("CONFLICT", "待删除的快捷操作组已更新，请重新选择后删除");
      const receipt: QuickActionReceipt = { revision: randomUUID(), sets: [] };
      for (const item of command.upserts) {
        const record = { revision: randomUUID(), document: item.set },
          index = state.records.findIndex((r) => r.document.id === item.set.id);
        if (index < 0) state.records.push(record);
        else state.records[index] = record;
        receipt.sets.push({ id: item.set.id, revision: record.revision });
      }
      for (const item of command.deletes) {
        state.records = state.records.filter((r) => r.document.id !== item.id);
        receipt.sets.push({ id: item.id, revision: null });
      }
      if (state.records.length > 4096)
        fail("INVALID", "快捷操作组过多，请整理后重试");
      state.generation = receipt.revision;
      state.operations.push({ id: command.operationId, fingerprint, receipt });
      state.operations = state.operations.slice(-128);
      await this.same(QUICK_ACTION_FILE, raw);
      await this.commit(state, check);
      try {
        this.changed?.();
      } catch {
        /* Accepted writes survive observer failure. */
      }
      return receipt;
    });
  }
  /** Ordinary-file import calls this before publication, so validation and rollback cover the merged envelope. */
  async mergeArchive(
    source: Uint8Array,
    files: readonly { relative: string; content: Uint8Array }[]
  ) {
    const value = this.parse(Buffer.from(source));
    let incoming: State;
    if (
      object(value) &&
      Object.prototype.hasOwnProperty.call(value, "repository")
    )
      incoming = this.validate(value.repository);
    else {
      if (!object(value) || !Array.isArray(value.quickActionSets))
        fail("INVALID", "导入的快捷操作索引格式无效");
      const ids = new Set<string>();
      for (const meta of value.quickActionSets) {
        if (!object(meta)) fail("INVALID", "导入的快捷操作索引条目无效");
        identity(meta.id);
        if (ids.has(meta.id)) fail("INVALID", "导入的快捷操作组重复");
        ids.add(meta.id);
      }
      const prefix = "llm-chat/quick-actions/";
      for (const file of files)
        if (
          file.relative.startsWith(prefix) &&
          file.relative.endsWith(".json")
        ) {
          const id = file.relative.slice(prefix.length, -5);
          identity(id);
          ids.add(id);
        }
      const records: State["records"] = [];
      for (const id of ids) {
        const raw = files.find(
          (file) => file.relative === prefix + id + ".json"
        )?.content;
        if (!raw) fail("LEGACY_MISSING", "导入包缺少快捷操作组文件：" + id);
        const set = document(this.parse(Buffer.from(raw)));
        if (set.id !== id) fail("INVALID", "导入快捷操作文件与标识不一致");
        records.push({ document: set, revision: randomUUID() });
      }
      incoming = {
        schema: 1,
        generation: randomUUID(),
        records,
        operations: [],
      };
    }
    // The enclosing ordinary-file archive owns the cross-process lock.
    const { state } = await this.load(async () => {}, false);
    {
      const records = new Map(
        state.records.map((record) => [record.document.id, record])
      );
      for (const record of incoming.records)
        records.set(record.document.id, record);
      const operations = new Map(
        state.operations.map((operation) => [operation.id, operation])
      );
      for (const operation of incoming.operations) {
        const previous = operations.get(operation.id);
        if (previous && previous.fingerprint !== operation.fingerprint)
          fail(
            "OPERATION_CONFLICT",
            "备份中的快捷操作回执与当前记录冲突，请选择覆盖恢复或使用其他配置包"
          );
        operations.set(operation.id, operation);
      }
      const merged: State = {
        schema: 1,
        generation: randomUUID(),
        records: [...records.values()],
        operations: [...operations.values()].slice(-128),
      };
      this.validate(merged);
      return { version: "2.0.0", repository: merged };
    }
  }
  async archiveScope<T>(
    action: () => Promise<T>,
    restoring: boolean
  ): Promise<T> {
    if (this.archived)
      throw new ToolRuntimeError("REPOSITORY_RESTORING", "配置归档正在处理");
    this.archived = true;
    try {
      return await this.serial(async (check) => {
        this.archiveCheck = check;
        try {
          if (!restoring) await this.load(check);
          return await action();
        } finally {
          this.archiveCheck = undefined;
        }
      });
    } finally {
      this.archived = false;
      if (restoring) {
        try {
          this.changed?.();
        } catch {
          /* Refresh is best effort. */
        }
      }
    }
  }
  async validateArchive(paths?: readonly string[]) {
    if (
      paths &&
      !paths.some(
        (p) =>
          p.toLowerCase() === QUICK_ACTION_FILE ||
          p.toLowerCase().startsWith("llm-chat/quick-actions/")
      )
    )
      return;
    if (this.archiveCheck) await this.load(this.archiveCheck, false);
    else await this.transaction(async () => {}, false);
  }
  async close() {
    this.stopping = true;
    await Promise.allSettled(this.pending);
  }
}
