// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import lockfile from "proper-lockfile";
import { createHash, randomUUID } from "node:crypto";
import {
  applicationPath,
  writeAtomic,
} from "../../background-runtime/host/application-files";
import {
  ContextFilePolicyReader,
  readFileOperatorDocument,
} from "../../background-runtime/host/context-file-policy";
import type {
  AioFileOperatorConfig,
  OperationLogEntry,
} from "../../tools/aio-file-operator/types";
import type {
  FileOperatorSettingsSave,
  FileOperatorSettingsSnapshot,
} from "../../shared/file-operator/settings";
import {
  fileTaskAudit,
  clearedFileTaskAudit,
  type FileTaskAuditPosition,
} from "./audit";
import type { ToolTaskSnapshot } from "../../shared/runtime/tools";
import type { FileOperatorAuditSnapshot } from "../../shared/file-operator/settings";
import { getSecurityChanges } from "../../shared/file-operator/security-changes";
import { assertJson, ToolRuntimeError } from "../tools/types";
import { importLegacyFileAudit, type LegacyFileAudit } from "./legacy-audit";
const FILE = "aio-file-operator/config.json";
const META = "__fileOperatorBackend";
const MAX_BYTES = 1024 * 1024;
const queues = new Map<string, Promise<unknown>>();
const hash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
interface State {
  version: 1;
  operations: Array<{ id: string; fingerprint: string; revision: string }>;
  securityAudit: OperationLogEntry[];
  securityAuditGeneration?: string;
  taskAuditPosition?: FileTaskAuditPosition;
  legacyAudit?: LegacyFileAudit;
}
function fail(code: string, message: string): never {
  throw new ToolRuntimeError(code, message);
}
function identity(value: unknown): asserts value is string {
  if (typeof value !== "string" || !/^[\w-]{1,128}$/.test(value))
    fail("FILE_SETTINGS_INVALID", "请提供有效的保存操作标识");
}
function revision(value: unknown): asserts value is string {
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value))
    fail("FILE_SETTINGS_INVALID", "请重新加载文件安全配置后重试");
}
export type FileTaskAuditSource = (
  position?: FileTaskAuditPosition
) => Promise<{
  entries: OperationLogEntry[];
  revision: string;
  position?: FileTaskAuditPosition;
}>;
export function projectFileTaskAudit(
  tasks: readonly ToolTaskSnapshot[],
  position?: FileTaskAuditPosition,
  active: ReadonlySet<string> = new Set()
) {
  const records = fileTaskAudit(tasks, position, active)
    .sort((a, b) => a.entry.timestamp - b.entry.timestamp)
    .slice(-100);
  return {
    entries: records.map((record) => record.entry),
    revision: hash(records),
    position: clearedFileTaskAudit(tasks, active),
  };
}
/** One atomic flat document preserves the existing native policy readers. */
export class FileOperatorSettingsRepository {
  private reader: ContextFilePolicyReader;
  private pending = new Set<Promise<unknown>>();
  private stopping = false;
  private verifyLock: () => Promise<void> = async () => {};
  constructor(
    private root: string,
    defaults: () => Promise<string[]> = async () => []
  ) {
    this.reader = new ContextFilePolicyReader(root, defaults);
  }
  private serial<T>(run: () => Promise<T>): Promise<T> {
    if (this.stopping) return Promise.reject(Error("文件配置服务正在关闭"));
    const key =
      process.platform === "win32"
        ? path.resolve(this.root).toLowerCase()
        : path.resolve(this.root);
    const task = (queues.get(key) ?? Promise.resolve())
      .catch(() => {})
      .then(async () => {
        const directory = await applicationPath(this.root, "aio-file-operator");
        await fs.mkdir(directory, { recursive: true });
        const target = await applicationPath(
          this.root,
          "aio-file-operator/settings.lock"
        );
        let compromised: Error | undefined;
        const release = await lockfile.lock(directory, {
          realpath: false,
          lockfilePath: target,
          stale: 30000,
          update: 5000,
          retries: { retries: 20, minTimeout: 50, maxTimeout: 100 },
          onCompromised(error) {
            compromised = error;
          },
        });
        const check = async () => {
          if (compromised)
            fail(
              "FILE_SETTINGS_LOCK_LOST",
              "文件配置保存锁已失效，请重新加载后重试"
            );
          await applicationPath(this.root, FILE);
          await applicationPath(this.root, "aio-file-operator/settings.lock");
        };
        this.verifyLock = check;
        try {
          await check();
          const result = await run();
          await check();
          return result;
        } finally {
          this.verifyLock = async () => {};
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
  private state(loaded: Record<string, unknown>): State {
    const value = loaded[META];
    if (value === undefined)
      return { version: 1, operations: [], securityAudit: [] };
    const state = value as State;
    if (
      !state ||
      state.version !== 1 ||
      !Array.isArray(state.operations) ||
      state.operations.length > 128 ||
      !Array.isArray(state.securityAudit) ||
      state.securityAudit.length > 100
    )
      fail(
        "FILE_SETTINGS_CORRUPT",
        "文件配置的保存记录损坏，原文件已保留，请检查备份"
      );
    if (state.securityAuditGeneration !== undefined)
      identity(state.securityAuditGeneration);
    if (state.taskAuditPosition !== undefined) {
      identity(state.taskAuditPosition?.through);
      if (
        !Array.isArray(state.taskAuditPosition.pending) ||
        state.taskAuditPosition.pending.length > 4096
      )
        fail(
          "FILE_SETTINGS_CORRUPT",
          "文件日志的清空记录损坏，原文件已保留，请检查备份"
        );
      state.taskAuditPosition.pending.forEach(identity);
    }
    if (state.legacyAudit !== undefined) {
      const legacy = state.legacyAudit;
      if (
        !legacy ||
        legacy.version !== 1 ||
        (legacy.digest !== null &&
          (typeof legacy.digest !== "string" ||
            !/^[a-f0-9]{64}$/.test(legacy.digest))) ||
        !Array.isArray(legacy.entries) ||
        legacy.entries.length > 100 ||
        !legacy.entries.every(
          (entry) =>
            entry &&
            Number.isSafeInteger(entry.timestamp) &&
            typeof entry.method === "string" &&
            entry.params &&
            typeof entry.params === "object" &&
            entry.result &&
            typeof entry.result.success === "boolean" &&
            typeof entry.result.message === "string"
        )
      )
        fail(
          "FILE_SETTINGS_CORRUPT",
          "历史文件审计记录损坏，原文件已保留，请检查备份"
        );
    }
    for (const op of state.operations) {
      identity(op?.id);
      revision(op?.fingerprint);
      revision(op?.revision);
    }
    for (const entry of state.securityAudit)
      if (
        !entry ||
        entry.category !== "security" ||
        !Number.isSafeInteger(entry.timestamp) ||
        typeof entry.method !== "string" ||
        !entry.params ||
        typeof entry.params !== "object" ||
        !entry.result ||
        entry.result.success !== true ||
        typeof entry.result.message !== "string"
      )
        fail(
          "FILE_SETTINGS_CORRUPT",
          "文件安全审计记录损坏，原文件已保留，请检查备份"
        );
    return state;
  }
  private async configuration(
    loaded: Record<string, unknown>
  ): Promise<AioFileOperatorConfig> {
    const policy = await this.reader.normalize(loaded);
    const boolean = (name: string, fallback: boolean) => {
      if (loaded[name] !== undefined && typeof loaded[name] !== "boolean")
        fail("FILE_SETTINGS_INVALID", "文件配置的开关值无效");
      return (loaded[name] ?? fallback) as boolean;
    };
    const width = loaded.logPanelWidth ?? 350;
    if (
      typeof width !== "number" ||
      !Number.isFinite(width) ||
      width < 160 ||
      width > 2000
    )
      fail("FILE_SETTINGS_INVALID", "日志面板宽度无效");
    const rawRules = (loaded.blackListRules ?? []) as Array<{ id?: unknown }>;
    const rules = policy.blackListRules.map((rule, index) => {
      const id =
        rawRules[index].id ?? hash([rule.path, rule.type, index]).slice(0, 24);
      identity(id);
      return { ...rule, id };
    });
    if (new Set(rules.map((rule) => rule.id)).size !== rules.length)
      fail("FILE_SETTINGS_INVALID", "文件安全规则标识重复，请重新加载配置");
    return {
      allowedDirectories: policy.allowedDirectories,
      blackListRules: rules,
      sandboxMode: policy.sandboxMode,
      maxFileSize: policy.maxFileSize!,
      enableAuditLog: boolean("enableAuditLog", true),
      overwritePolicy: policy.overwritePolicy ?? "follow",
      logPanelWidth: width,
      isLogCollapsed: boolean("isLogCollapsed", false),
    };
  }
  private async snapshot(
    loaded: Record<string, unknown>
  ): Promise<FileOperatorSettingsSnapshot> {
    const config = await this.configuration(loaded);
    const state = this.state(loaded);
    return {
      config,
      revision: hash(config),
      workspace: await applicationPath(this.root, "workspace"),
      securityAudit: structuredClone(state.securityAudit),
      auditRevision: hash([
        state.securityAuditGeneration ?? null,
        state.securityAudit,
      ]),
    };
  }
  read() {
    return this.serial(async () =>
      this.snapshot((await readFileOperatorDocument(this.root)).loaded)
    );
  }
  defaultDirectories() {
    return this.serial(
      async () => (await this.reader.normalize({})).allowedDirectories
    );
  }
  private async persist(
    loaded: Record<string, unknown>,
    raw: string | null,
    config: AioFileOperatorConfig,
    state: State
  ) {
    this.state({ [META]: state });
    const text = JSON.stringify(
      { ...loaded, ...config, [META]: state },
      null,
      2
    );
    if (Buffer.byteLength(text) > MAX_BYTES)
      fail(
        "FILE_SETTINGS_FULL",
        "文件安全配置过大，请精简目录、规则或清空安全日志后重试"
      );
    if ((await readFileOperatorDocument(this.root)).raw !== raw)
      fail(
        "FILE_SETTINGS_CONFLICT",
        "文件安全配置已有外部更新，请保留当前编辑并重新加载"
      );
    if (raw !== null && loaded[META] === undefined) {
      const backup = await applicationPath(
        this.root,
        "aio-file-operator/backups/config-" + hash(raw) + ".json"
      );
      await writeAtomic(backup, raw);
    }
    await this.verifyLock();
    await writeAtomic(await applicationPath(this.root, FILE), text);
    await applicationPath(this.root, FILE);
  }
  save(command: FileOperatorSettingsSave) {
    assertJson(command);
    const frozen = structuredClone(command);
    return this.serial(async () => {
      identity(frozen?.operationId);
      revision(frozen?.expectedRevision);
      if (
        !frozen.config ||
        [
          "allowedDirectories",
          "blackListRules",
          "sandboxMode",
          "maxFileSize",
          "enableAuditLog",
          "overwritePolicy",
        ].some(
          (name) =>
            (frozen.config as unknown as Record<string, unknown>)[name] ===
            undefined
        )
      )
        fail("FILE_SETTINGS_INVALID", "请完整加载文件安全配置后保存");
      const { loaded, raw } = await readFileOperatorDocument(this.root);
      const before = await this.snapshot(loaded),
        state = this.state(loaded);
      const config = await this.configuration(
        frozen.config as unknown as Record<string, unknown>
      );
      const fingerprint = hash([frozen.expectedRevision, config]);
      const prior = state.operations.find((op) => op.id === frozen.operationId);
      if (prior) {
        if (prior.fingerprint !== fingerprint)
          fail(
            "FILE_SETTINGS_OPERATION_CONFLICT",
            "保存操作标识已用于其他内容，请重新保存"
          );
        return { revision: prior.revision };
      }
      if (before.revision !== frozen.expectedRevision)
        fail(
          "FILE_SETTINGS_CONFLICT",
          "文件安全配置已在其他窗口更新，请保留当前编辑并重新加载"
        );
      if (config.enableAuditLog) {
        const changes = getSecurityChanges(before.config, config);
        for (const [key, name] of [
          ["maxFileSize", "调整文件大小限制"],
          ["overwritePolicy", "调整文件覆盖策略"],
        ] as const)
          if (before.config[key] !== config[key])
            changes.push({
              method: name,
              params: {
                before:
                  key === "maxFileSize"
                    ? `${before.config.maxFileSize} 字节`
                    : {
                        follow: "遵循 Agent 传参",
                        always: "总是覆盖",
                        never: "从不覆盖",
                      }[before.config.overwritePolicy],
                after:
                  key === "maxFileSize"
                    ? `${config.maxFileSize} 字节`
                    : {
                        follow: "遵循 Agent 传参",
                        always: "总是覆盖",
                        never: "从不覆盖",
                      }[config.overwritePolicy],
              },
            });
        if (changes.length) state.securityAuditGeneration = randomUUID();
        for (const change of changes)
          state.securityAudit.push({
            ...change,
            category: "security",
            timestamp: Date.now(),
            result: { success: true, message: "已保存" },
          });
        state.securityAudit = state.securityAudit.slice(-100);
      }
      const result = { revision: hash(config) };
      state.operations.push({ id: frozen.operationId, fingerprint, ...result });
      state.operations = state.operations.slice(-128);
      await this.persist(loaded, raw, config, state);
      return result;
    });
  }
  clearSecurityAudit(command: {
    operationId: string;
    expectedAuditRevision: string;
  }) {
    assertJson(command);
    const frozen = structuredClone(command);
    return this.serial(async () => {
      identity(frozen?.operationId);
      revision(frozen?.expectedAuditRevision);
      const { loaded, raw } = await readFileOperatorDocument(this.root);
      const snapshot = await this.snapshot(loaded),
        state = this.state(loaded);
      const fingerprint = hash(["clearAudit", frozen.expectedAuditRevision]);
      const prior = state.operations.find((op) => op.id === frozen.operationId);
      if (prior) {
        if (prior.fingerprint !== fingerprint)
          fail(
            "FILE_SETTINGS_OPERATION_CONFLICT",
            "操作标识已用于其他内容，请刷新后重试"
          );
        return null;
      }
      if (snapshot.auditRevision !== frozen.expectedAuditRevision)
        fail("FILE_AUDIT_CONFLICT", "安全日志已有更新，请刷新后确认清空");
      state.securityAudit = [];
      state.securityAuditGeneration = randomUUID();
      state.operations.push({
        id: frozen.operationId,
        fingerprint,
        revision: snapshot.revision,
      });
      state.operations = state.operations.slice(-128);
      await this.persist(loaded, raw, snapshot.config, state);
      return null;
    });
  }
  private async audit(
    loaded: Record<string, unknown>,
    source: FileTaskAuditSource
  ) {
    const state = this.state(loaded);
    const tasks = await source(state.taskAuditPosition);
    const entries = [
      ...(state.legacyAudit?.entries ?? []),
      ...state.securityAudit,
      ...tasks.entries,
    ]
      .sort((a, b) => a.timestamp - b.timestamp)
      .slice(-100);
    return {
      snapshot: {
        entries,
        revision: hash([
          state.securityAuditGeneration ?? null,
          tasks.revision,
          entries,
        ]),
      } satisfies FileOperatorAuditSnapshot,
      tasks,
    };
  }
  private async migratedDocument() {
    let document = await readFileOperatorDocument(this.root);
    const state = this.state(document.loaded);
    if (state.legacyAudit === undefined) {
      const imported = await importLegacyFileAudit(this.root, this.verifyLock);
      if (imported) {
        state.legacyAudit = imported;
        await this.persist(
          document.loaded,
          document.raw,
          await this.configuration(document.loaded),
          state
        );
        document = await readFileOperatorDocument(this.root);
      }
    }
    return document;
  }
  readAudit(source: FileTaskAuditSource): Promise<FileOperatorAuditSnapshot> {
    return this.serial(
      async () =>
        (await this.audit((await this.migratedDocument()).loaded, source))
          .snapshot
    );
  }
  clearAudit(
    command: { operationId: string; expectedAuditRevision: string },
    source: FileTaskAuditSource
  ) {
    assertJson(command);
    const frozen = structuredClone(command);
    return this.serial(async () => {
      identity(frozen?.operationId);
      revision(frozen?.expectedAuditRevision);
      const { loaded, raw } = await this.migratedDocument();
      const state = this.state(loaded);
      const fingerprint = hash([
        "clearFileAudit",
        frozen.expectedAuditRevision,
      ]);
      const prior = state.operations.find((op) => op.id === frozen.operationId);
      if (prior) {
        if (prior.fingerprint !== fingerprint)
          fail(
            "FILE_SETTINGS_OPERATION_CONFLICT",
            "操作标识已用于其他内容，请刷新后重试"
          );
        return null;
      }
      const { snapshot, tasks } = await this.audit(loaded, source);
      if (snapshot.revision !== frozen.expectedAuditRevision)
        fail("FILE_AUDIT_CONFLICT", "文件日志已有更新，请刷新后确认清空");
      const config = await this.configuration(loaded);
      state.legacyAudit = {
        version: 1,
        digest: state.legacyAudit?.digest ?? null,
        entries: [],
      };
      state.securityAudit = [];
      state.securityAuditGeneration = randomUUID();
      state.taskAuditPosition = tasks.position;
      state.operations.push({
        id: frozen.operationId,
        fingerprint,
        revision: hash(config),
      });
      state.operations = state.operations.slice(-128);
      await this.persist(loaded, raw, config, state);
      return null;
    });
  }
  async close() {
    this.stopping = true;
    await Promise.allSettled(Array.from(this.pending));
  }
}
