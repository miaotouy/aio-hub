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
  readVcpDocument,
  readVcpConfig,
  object,
  VCP_SETTINGS_FILES,
} from "./config";
import { assertJson, ToolRuntimeError } from "../tools/types";
import { isEntityId } from "../../shared/runtime/entity-id";
import type {
  VcpSettingsScope,
  VcpSettingsSave,
  VcpSettingsSnapshot,
} from "../../shared/vcp/settings";
const META = "__vcpSettingsBackend";
const queues = new Map<string, Promise<unknown>>();
const hash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
const revision = (v: unknown): v is string =>
  typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
export class VcpSettingsError extends ToolRuntimeError {}
function fail(code: string, message: string): never {
  throw new VcpSettingsError(code, message);
}
interface State {
  version: 1;
  generation?: string;
  operations: Array<{ id: string; fingerprint: string; revision: string }>;
}
/** Saved configuration is shared by editors and every new backend execution scope. */
export class VcpSettingsRepository {
  private closing = false;
  private pending = new Set<Promise<unknown>>();
  constructor(
    private root: string,
    private changed?: () => void
  ) {}
  private document(scope: VcpSettingsScope, signal?: AbortSignal) {
    return readVcpDocument(this.root, scope, signal);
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
        "VCP_SETTINGS_INVALID",
        "VCP 的保存记录损坏，原文件已保留，请修复后重试"
      );
    return structuredClone(state) as unknown as State;
  }
  private revision(scope: VcpSettingsScope, value: Record<string, unknown>) {
    return hash([
      readVcpConfig(scope, value),
      value[META] !== undefined,
      this.state(value).generation ?? null,
    ]);
  }
  private snapshot<S extends VcpSettingsScope>(
    scope: S,
    value: Record<string, unknown>
  ): VcpSettingsSnapshot<S> {
    this.state(value);
    return {
      config: readVcpConfig(scope, value),
      revision: this.revision(scope, value),
    };
  }
  async read<S extends VcpSettingsScope>(scope: S, signal?: AbortSignal) {
    if (this.closing) fail("VCP_SETTINGS_STOPPED", "VCP 配置服务正在退出");
    return this.snapshot(scope, (await this.document(scope, signal)).value);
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
        new VcpSettingsError("VCP_SETTINGS_STOPPED", "VCP 配置服务正在退出")
      );
    const key =
      process.platform === "win32"
        ? path.resolve(this.root).toLowerCase()
        : path.resolve(this.root);
    const task = (queues.get(key) ?? Promise.resolve())
      .catch(() => {})
      .then(async () => {
        await fs.mkdir(await applicationPath(this.root, "vcp-connector"), {
          recursive: true,
        });
        const lockfilePath = await applicationPath(
          this.root,
          "vcp-connector/settings.lock"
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
              "VCP_SETTINGS_LOCK_LOST",
              "VCP 配置保存锁已失效，请重新加载后重试"
            );
          await applicationPath(this.root, "vcp-connector");
          await applicationPath(this.root, "vcp-connector/settings.lock");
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
  archiveScope<T>(action: () => Promise<T>): Promise<T> {
    return this.serial(async (check) => {
      await check();
      return action();
    });
  }
  async validateArchive(paths?: readonly string[]) {
    for (const scope of ["connection", "distributed"] as const) {
      if (
        paths &&
        !paths.some((path) => path.toLowerCase() === VCP_SETTINGS_FILES[scope])
      )
        continue;
      const { value } = await this.document(scope);
      this.snapshot(scope, value);
    }
  }
  private async prepare(
    scope: VcpSettingsScope,
    raw: string | null,
    value: Record<string, unknown>,
    next: Record<string, unknown>,
    check: () => Promise<void>
  ) {
    const content = JSON.stringify(next, null, 2);
    if (Buffer.byteLength(content) > 1024 * 1024)
      fail("VCP_SETTINGS_INVALID", "VCP 配置过大，请精简后重试");
    if ((await this.document(scope)).raw !== raw)
      fail(
        "VCP_SETTINGS_CONFLICT",
        "VCP 配置已有外部更新，请保留当前编辑并重新加载"
      );
    if (raw !== null && value[META] === undefined)
      await writeAtomic(
        await applicationPath(
          this.root,
          "vcp-connector/backups/" + scope + "-" + hash(raw) + ".json"
        ),
        raw,
        0o600
      );
    await check();
    return { relative: VCP_SETTINGS_FILES[scope], content };
  }
  async save(value: unknown) {
    if (this.closing) fail("VCP_SETTINGS_STOPPED", "VCP 配置服务正在退出");
    assertJson(value);
    const command = structuredClone(
      value
    ) as unknown as VcpSettingsSave<VcpSettingsScope>;
    if (
      !object(command) ||
      Object.keys(command).some(
        (k) =>
          !["scope", "operationId", "expectedRevision", "config"].includes(k)
      ) ||
      !["connection", "distributed"].includes(command.scope) ||
      !isEntityId(command.operationId) ||
      !revision(command.expectedRevision) ||
      !object(command.config)
    )
      fail("VCP_SETTINGS_INVALID", "请完整加载 VCP 配置后保存");
    const scope = command.scope;
    command.config = readVcpConfig(scope, command.config, true);
    return this.serial(async (check) => {
      const { raw, value } = await this.document(scope),
        before = this.snapshot(scope, value),
        state = this.state(value);
      const fingerprint = hash([command.expectedRevision, command.config]);
      const prior = state.operations.find(
        (op) => op.id === command.operationId
      );
      if (prior) {
        if (prior.fingerprint !== fingerprint)
          fail(
            "VCP_SETTINGS_OPERATION_CONFLICT",
            "此保存操作已用于其他内容，请重新加载后保存"
          );
        return { revision: prior.revision };
      }
      if (before.revision !== command.expectedRevision)
        fail(
          "VCP_SETTINGS_CONFLICT",
          "VCP 已在其他窗口更新，请保留当前编辑并重新加载"
        );
      state.generation = randomUUID();
      const next = {
        ...value,
        version: value.version ?? "1.0.0",
        ...command.config,
        [META]: state,
      };
      const result = { revision: this.revision(scope, next) };
      state.operations.push({
        id: command.operationId,
        fingerprint,
        ...result,
      });
      state.operations = state.operations.slice(-128);
      const prepared = await this.prepare(scope, raw, value, next, check);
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
