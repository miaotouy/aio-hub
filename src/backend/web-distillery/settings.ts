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
import {
  normalizeDistillerySettings,
  type DistillerySettingsSave,
  type DistillerySettingsSnapshot,
} from "../../shared/web-distillery/settings";
import { assertJson, ToolRuntimeError } from "../tools/types";
import { isEntityId } from "../../shared/runtime/entity-id";
const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const FILE = "web-distillery/settings.json";
const META = "__distillerySettingsBackend";
const queues = new Map<string, Promise<unknown>>();
const hash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
const revision = (v: unknown): v is string =>
  typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
export class DistillerySettingsError extends ToolRuntimeError {}
function fail(code: string, message: string): never {
  throw new DistillerySettingsError(code, message);
}
interface State {
  version: 1;
  generation?: string;
  operations: Array<{ id: string; fingerprint: string; revision: string }>;
}
/** Saved configuration is shared by editors and every new backend execution scope. */
export class DistillerySettingsRepository {
  private closing = false;
  private pending = new Set<Promise<unknown>>();
  constructor(
    private root: string,
    private changed?: () => void
  ) {}
  private async document(
    signal?: AbortSignal
  ): Promise<{ raw: string | null; value: Record<string, unknown> }> {
    signal?.throwIfAborted();
    let file;
    try {
      file = await fs.open(await applicationPath(this.root, FILE), "r");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT")
        return { raw: null, value: {} };
      throw error;
    }
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > 1024 * 1024)
        fail(
          "DISTILLERY_SETTINGS_INVALID",
          "网页偏好设置文件过大，请检查原文件"
        );
      const bytes = Buffer.alloc(1024 * 1024 + 1);
      let size = 0;
      while (size < bytes.length) {
        signal?.throwIfAborted();
        const read = await file.read(bytes, size, bytes.length - size, null);
        if (!read.bytesRead) break;
        size += read.bytesRead;
      }
      if (size > 1024 * 1024)
        fail(
          "DISTILLERY_SETTINGS_INVALID",
          "网页偏好设置文件过大，请检查原文件"
        );
      let raw: string, value: unknown;
      try {
        raw = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
          bytes.subarray(0, size)
        );
        value = JSON.parse(raw.replace(/^\uFEFF/, ""));
      } catch {
        fail(
          "DISTILLERY_SETTINGS_INVALID",
          "网页偏好设置格式无效，原文件已保留，请修复后重新加载"
        );
      }
      if (!object(value))
        fail(
          "DISTILLERY_SETTINGS_INVALID",
          "网页偏好设置需要 JSON 对象，请检查原文件"
        );
      this.config(value);
      await applicationPath(this.root, FILE);
      signal?.throwIfAborted();
      return { raw, value };
    } finally {
      await file.close();
    }
  }
  private config(value: unknown, full = false) {
    try {
      return normalizeDistillerySettings(value, full);
    } catch {
      return fail(
        "DISTILLERY_SETTINGS_INVALID",
        "网页偏好设置字段格式无效，请检查后重试"
      );
    }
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
        "DISTILLERY_SETTINGS_INVALID",
        "网页偏好设置的保存记录损坏，原文件已保留，请修复后重试"
      );
    return structuredClone(state) as unknown as State;
  }
  private revision(value: Record<string, unknown>) {
    return hash([
      this.config(value),
      value[META] !== undefined,
      this.state(value).generation ?? null,
    ]);
  }
  private snapshot(value: Record<string, unknown>): DistillerySettingsSnapshot {
    this.state(value);
    return {
      config: this.config(value),
      revision: this.revision(value),
    };
  }
  async read(signal?: AbortSignal) {
    if (this.closing)
      fail("DISTILLERY_SETTINGS_STOPPED", "网页偏好设置服务正在退出");
    return this.serial(async () =>
      this.snapshot((await this.document(signal)).value)
    );
  }

  archiveScope<T>(action: () => Promise<T>, restoring: boolean) {
    return this.serial(async () => {
      try {
        return await action();
      } finally {
        if (restoring) this.notify();
      }
    });
  }
  /** Only called within the archive file scope, including repair of corrupt source files. */
  async validateArchive(paths?: readonly string[]) {
    if (paths && !paths.some((p) => p.toLowerCase() === FILE)) return;
    this.snapshot((await this.document()).value);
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
        new DistillerySettingsError(
          "DISTILLERY_SETTINGS_STOPPED",
          "网页偏好设置服务正在退出"
        )
      );
    const key =
      process.platform === "win32"
        ? path.resolve(this.root).toLowerCase()
        : path.resolve(this.root);
    const task = (queues.get(key) ?? Promise.resolve())
      .catch(() => {})
      .then(async () => {
        await fs.mkdir(await applicationPath(this.root, "web-distillery"), {
          recursive: true,
        });
        const lockfilePath = await applicationPath(
          this.root,
          "web-distillery/settings.lock"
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
              "DISTILLERY_SETTINGS_LOCK_LOST",
              "网页偏好设置保存锁已失效，请重新加载后重试"
            );
          await applicationPath(this.root, "web-distillery");
          await applicationPath(this.root, "web-distillery/settings.lock");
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
      fail("DISTILLERY_SETTINGS_INVALID", "网页偏好设置过大，请精简后重试");
    if ((await this.document()).raw !== raw)
      fail(
        "DISTILLERY_SETTINGS_CONFLICT",
        "网页偏好设置已有外部更新，请保留当前编辑并重新加载"
      );
    if (raw !== null && value[META] === undefined)
      await writeAtomic(
        await applicationPath(
          this.root,
          "web-distillery/backups/settings-" + hash(raw) + ".json"
        ),
        raw,
        0o600
      );
    await check();
    return { relative: FILE, content };
  }
  async save(value: unknown) {
    if (this.closing)
      fail("DISTILLERY_SETTINGS_STOPPED", "网页偏好设置服务正在退出");
    assertJson(value);
    const command = structuredClone(value) as unknown as DistillerySettingsSave;
    if (
      !object(command) ||
      Object.keys(command).some(
        (k) => !["operationId", "expectedRevision", "config"].includes(k)
      ) ||
      !isEntityId(command.operationId) ||
      !revision(command.expectedRevision) ||
      !object(command.config)
    )
      fail("DISTILLERY_SETTINGS_INVALID", "请完整加载网页偏好设置后保存");
    command.config = this.config(command.config, true);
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
            "DISTILLERY_SETTINGS_OPERATION_CONFLICT",
            "此保存操作已用于其他内容，请重新加载后保存"
          );
        return { revision: prior.revision };
      }
      if (before.revision !== command.expectedRevision)
        fail(
          "DISTILLERY_SETTINGS_CONFLICT",
          "网页偏好设置已在其他窗口更新，请保留当前编辑并重新加载"
        );
      state.generation = randomUUID();
      const next = {
        ...value,
        version: value.version ?? "1.0.0",
        ...command.config,
        jina: {
          ...(object(value.jina) ? value.jina : {}),
          ...command.config.jina,
        },
        deepseek: {
          ...(object(value.deepseek) ? value.deepseek : {}),
          ...command.config.deepseek,
        },
        network: {
          ...(object(value.network) ? value.network : {}),
          ...command.config.network,
        },
        extractionRules: {
          ...(object(value.extractionRules) ? value.extractionRules : {}),
          ...command.config.extractionRules,
        },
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
        prepared.content,
        0o600
      );
      this.notify();
      return result;
    });
  }
  async shutdown() {
    this.closing = true;
    await Promise.allSettled(this.pending);
  }
}
