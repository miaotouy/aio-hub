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
import { readSkillConfig, validateSkillConfig, object } from "./config";
import { assertJson, ToolRuntimeError } from "../tools/types";
import { isEntityId } from "../../shared/runtime/entity-id";
import type {
  SkillManagerConfig,
  SkillSettingsSave,
  SkillSettingsSnapshot,
} from "../../shared/runtime/skill-settings";
const FILE = "skill-manager/config.json",
  META = "__skillSettingsBackend";
const queues = new Map<string, Promise<unknown>>();
const hash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
const revision = (v: unknown): v is string =>
  typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
export class SkillSettingsError extends ToolRuntimeError {}
function fail(code: string, message: string): never {
  throw new SkillSettingsError(code, message);
}
interface State {
  version: 1;
  generation?: string;
  operations: Array<{ id: string; fingerprint: string; revision: string }>;
}
/** Saved configuration is shared by editors and every new backend execution scope. */
export class SkillSettingsRepository {
  private closing = false;
  private pending = new Set<Promise<unknown>>();
  constructor(
    private root: string,
    private changed?: () => void
  ) {}
  private async document(signal?: AbortSignal) {
    signal?.throwIfAborted();
    let raw: string | null = null;
    try {
      const filename = await applicationPath(this.root, FILE);
      const handle = await fs.open(filename, "r");
      try {
        const stat = await handle.stat();
        if (!stat.isFile() || stat.size > 1024 * 1024)
          fail("SKILL_SETTINGS_INVALID", "技能配置过大，请检查原文件");
        const bytes = Buffer.alloc(stat.size + 1);
        let size = 0;
        while (size < bytes.length) {
          signal?.throwIfAborted();
          const read = await handle.read(
            bytes,
            size,
            bytes.length - size,
            null
          );
          if (!read.bytesRead) break;
          size += read.bytesRead;
        }
        if (size > stat.size)
          fail("SKILL_SETTINGS_CONFLICT", "技能配置读取期间变化，请重新加载");
        raw = new TextDecoder("utf-8", { fatal: true }).decode(
          bytes.subarray(0, size)
        );
      } finally {
        await handle.close();
      }
      await applicationPath(this.root, FILE);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    signal?.throwIfAborted();
    let value: unknown;
    try {
      value = raw === null ? {} : JSON.parse(raw.replace(/^\uFEFF/, ""));
    } catch {
      fail(
        "SKILL_SETTINGS_INVALID",
        "技能配置格式无效，原文件已保留，请修复后重试"
      );
    }
    if (!object(value))
      fail(
        "SKILL_SETTINGS_INVALID",
        "技能配置格式无效，原文件已保留，请修复后重试"
      );
    readSkillConfig(value);
    return { raw, value };
  }
  private state(value: Record<string, unknown>): State {
    const state = value[META];
    if (state === undefined) return { version: 1, operations: [] };
    if (
      !object(state) ||
      state.version !== 1 ||
      (state.generation !== undefined && !isEntityId(state.generation)) ||
      !Array.isArray(state.operations) ||
      state.operations.length > 128 ||
      state.operations.some(
        (op) =>
          !object(op) ||
          !isEntityId(op.id) ||
          !revision(op.fingerprint) ||
          !revision(op.revision)
      )
    )
      fail(
        "SKILL_SETTINGS_INVALID",
        "技能的保存记录损坏，原文件已保留，请修复后重试"
      );
    return structuredClone(state) as unknown as State;
  }
  private revision(value: Record<string, unknown>) {
    return hash([
      readSkillConfig(value),
      value[META] !== undefined,
      this.state(value).generation ?? null,
    ]);
  }
  private snapshot(value: Record<string, unknown>): SkillSettingsSnapshot {
    this.state(value);
    return { config: readSkillConfig(value), revision: this.revision(value) };
  }
  async read(signal?: AbortSignal) {
    if (this.closing) fail("SKILL_SETTINGS_STOPPED", "技能配置服务正在退出");
    return this.snapshot((await this.document(signal)).value);
  }

  private notify() {
    try {
      this.changed?.();
    } catch {
      /* A committed update remains accepted. */
    }
  }
  private serial<T>(
    action: (check: () => Promise<void>) => Promise<T>
  ): Promise<T> {
    if (this.closing)
      return Promise.reject(
        new SkillSettingsError("SKILL_SETTINGS_STOPPED", "技能配置服务正在退出")
      );
    const key =
      process.platform === "win32"
        ? path.resolve(this.root).toLowerCase()
        : path.resolve(this.root);
    const task = (queues.get(key) ?? Promise.resolve())
      .catch(() => {})
      .then(async () => {
        await fs.mkdir(await applicationPath(this.root, "skill-manager"), {
          recursive: true,
        });
        const lockfilePath = await applicationPath(
          this.root,
          "skill-manager/settings.lock"
        );
        let compromised: Error | undefined;
        const release = await lock(lockfilePath, {
          realpath: false,
          lockfilePath,
          stale: 30000,
          update: 5000,
          retries: { retries: 100, factor: 1, minTimeout: 25, maxTimeout: 25 },
          onCompromised: (error) => {
            compromised = error;
          },
        });
        const check = async () => {
          if (compromised)
            fail(
              "SKILL_SETTINGS_LOCK_LOST",
              "技能配置保存锁已失效，请重新加载后重试"
            );
          await applicationPath(this.root, FILE);
          await applicationPath(this.root, "skill-manager/settings.lock");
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
  private async prepare(
    raw: string | null,
    value: Record<string, unknown>,
    next: Record<string, unknown>,
    check: () => Promise<void>
  ) {
    const content = JSON.stringify(next, null, 2);
    if (Buffer.byteLength(content) > 1024 * 1024)
      fail("SKILL_SETTINGS_INVALID", "技能配置过大，请精简后重试");
    if ((await this.document()).raw !== raw)
      fail(
        "SKILL_SETTINGS_CONFLICT",
        "技能配置已有外部更新，请保留当前编辑并重新加载"
      );
    if (raw !== null && value[META] === undefined)
      await writeAtomic(
        await applicationPath(
          this.root,
          "skill-manager/backups/config-" + hash(raw) + ".json"
        ),
        raw
      );
    await check();
    return { relative: FILE, content };
  }
  async save(value: unknown) {
    if (this.closing) fail("SKILL_SETTINGS_STOPPED", "技能配置服务正在退出");
    assertJson(value);
    const command = structuredClone(value) as unknown as SkillSettingsSave;
    if (
      !object(command) ||
      Object.keys(command).some(
        (k) => !["operationId", "expectedRevision", "config"].includes(k)
      ) ||
      !isEntityId(command.operationId) ||
      !revision(command.expectedRevision) ||
      !object(command.config)
    )
      fail("SKILL_SETTINGS_INVALID", "请完整加载技能配置后保存");
    command.config = validateSkillConfig(command.config);
    return this.serial(async (check) => {
      const { raw, value } = await this.document(),
        before = this.snapshot(value),
        state = this.state(value);
      const fingerprint = hash([command.expectedRevision, command.config]);
      const prior = state.operations.find(
        (op) => op.id === command.operationId
      );
      if (prior) {
        if (prior.fingerprint !== fingerprint)
          fail(
            "SKILL_SETTINGS_OPERATION_CONFLICT",
            "此保存操作已用于其他内容，请重新加载后保存"
          );
        return { revision: prior.revision };
      }
      if (before.revision !== command.expectedRevision)
        fail(
          "SKILL_SETTINGS_CONFLICT",
          "技能已在其他窗口更新，请保留当前编辑并重新加载"
        );
      state.generation = randomUUID();
      const next = {
        ...value,
        version: value.version ?? "1.0.0",
        ...command.config,
        [META]: state,
      };
      const result = { revision: this.revision(next) };
      state.operations.push({
        id: command.operationId,
        fingerprint,
        ...result,
      });
      state.operations = state.operations.slice(-128);
      const prepared = await this.prepare(raw, value, next, check);
      await writeAtomic(
        await applicationPath(this.root, prepared.relative),
        prepared.content
      );
      this.notify();
      return result;
    });
  }
  /** Internal domain transaction: the caller includes the prepared config in its rollback set. */
  transact<T>(
    mutate: (config: SkillManagerConfig) => void | Promise<void>,
    commit: (config?: { relative: string; content: string }) => Promise<T>
  ): Promise<T> {
    return this.serial(async (check) => {
      const { raw, value } = await this.document(),
        before = this.snapshot(value);
      const config = structuredClone(before.config);
      await mutate(config);
      const normalized = validateSkillConfig(config);
      if (hash(normalized) === hash(before.config)) {
        if ((await this.document()).raw !== raw)
          fail(
            "SKILL_SETTINGS_CONFLICT",
            "技能配置已有外部更新，请重新加载后重试"
          );
        await check();
        return await commit();
      }
      const state = this.state(value);
      state.generation = randomUUID();
      const next = {
        ...value,
        version: value.version ?? "1.0.0",
        ...normalized,
        [META]: state,
      };
      const prepared = await this.prepare(raw, value, next, check);
      const result = await commit(prepared);
      this.notify();
      return result;
    });
  }
  async shutdown() {
    this.closing = true;
    await Promise.allSettled(this.pending);
  }
}
