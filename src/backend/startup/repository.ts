// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  applicationPath,
  writeAtomic,
} from "../../background-runtime/host/application-files";
import { isEntityId } from "../../shared/runtime/entity-id";
import { isToolId } from "../../shared/runtime/tool-id";
import type {
  StartupTaskState,
  StartupExecution,
} from "../../shared/runtime/startup";
import { assertArguments, ToolRuntimeError } from "../tools/types";
import { JsonDocumentFile, documentHash } from "../storage/json-document";
const FILE = "backend/startup/tasks.json";
export function startupError(code: string, message: string): never {
  throw new ToolRuntimeError(code, message);
}
export interface StartupRecord extends StartupTaskState {
  revision: string;
  execution?: StartupExecution;
}
export interface StartupDocument {
  version: 1;
  tasks: Record<string, StartupRecord>;
  [key: string]: unknown;
}
/** Execution identities remain business records; editor revisions describe policy content only. */
export function startupRevision(
  value: Record<string, unknown> | StartupRecord
) {
  return documentHash({
    enabled: value.enabled,
    consecutiveFailures: value.consecutiveFailures ?? 0,
    autoDisabled: value.autoDisabled ?? false,
    lastError: value.lastError ?? "",
  });
}

function content(doc: StartupDocument) {
  return {
    ...doc,
    tasks: Object.fromEntries(
      Object.entries(doc.tasks).map(
        ([id, { revision: _revision, ...state }]) => [id, state]
      )
    ),
  };
}
export class StartupRepository {
  private file: JsonDocumentFile;
  private legacy: JsonDocumentFile;
  private initialized?: Promise<void>;
  constructor(
    private root: string,
    private defaults: Array<{ id: string; defaultEnabled?: boolean }>,
    private changed?: () => void
  ) {
    this.file = new JsonDocumentFile({
      root,
      file: FILE,
      code: "STARTUP_SETTINGS",
      label: "启动项",
      limit: 2 * 1024 ** 2,
    });
    this.legacy = new JsonDocumentFile({
      root,
      file: "app-settings/settings.json",
      code: "STARTUP_SETTINGS",
      label: "旧应用设置",
      limit: 2 * 1024 ** 2,
    });
  }
  private validateState(value: unknown, legacy = false): StartupRecord {
    assertArguments(value);
    const failures = value.consecutiveFailures ?? (legacy ? 0 : undefined);
    if (
      typeof value.enabled !== "boolean" ||
      !Number.isSafeInteger(failures) ||
      (failures as number) < 0 ||
      (value.autoDisabled !== undefined &&
        typeof value.autoDisabled !== "boolean") ||
      (value.lastError !== undefined &&
        (typeof value.lastError !== "string" ||
          value.lastError.length > 4096)) ||
      (!legacy && value.autoDisabled === true && value.enabled !== false)
    )
      startupError(
        "STARTUP_SETTINGS_INVALID",
        "启动项状态无效，原文件已保留，请修复后重新加载"
      );
    if (!legacy && value.execution !== undefined) {
      assertArguments(value.execution);
      const e = value.execution;
      if (
        !isEntityId(e.id) ||
        ![
          "running",
          "completed",
          "failed",
          "cancelled",
          "interrupted",
        ].includes(e.status as string) ||
        typeof e.startedAt !== "number" ||
        !Number.isFinite(e.startedAt) ||
        typeof e.duration !== "number" ||
        !Number.isFinite(e.duration) ||
        e.duration < 0 ||
        (e.error !== undefined &&
          (typeof e.error !== "string" || e.error.length > 4096))
      )
        startupError(
          "STARTUP_SETTINGS_INVALID",
          "启动项执行记录无效，原文件已保留"
        );
    }
    return {
      ...value,
      enabled: value.autoDisabled === true ? false : value.enabled,
      consecutiveFailures: failures,
      revision: startupRevision({
        ...value,
        enabled: value.autoDisabled === true ? false : value.enabled,
        consecutiveFailures: failures,
      }),
    } as unknown as StartupRecord;
  }
  private parse(value: Record<string, unknown>): StartupDocument {
    assertArguments(value.tasks);
    if (value.version !== 1 || Object.keys(value.tasks).length > 512)
      startupError(
        "STARTUP_SETTINGS_INVALID",
        "启动项保存记录无效，原文件已保留"
      );
    const tasks: Record<string, StartupRecord> = {};
    for (const [id, state] of Object.entries(value.tasks)) {
      if (!isToolId(id))
        startupError("STARTUP_SETTINGS_INVALID", "启动项标识无效");
      tasks[id] = this.validateState(state);
    }
    const { operations: _operations, ...document } = value;
    return { ...document, version: 1, tasks };
  }
  private async project(value: Record<string, unknown>) {
    let doc: StartupDocument,
      migration: { relative: string; raw: Buffer } | undefined;
    if (Object.keys(value).length) doc = this.parse(value);
    else {
      doc = { version: 1, tasks: {} };
      const legacy = await this.legacy.read();
      if (legacy.value.startupTasks !== undefined) {
        assertArguments(legacy.value.startupTasks);
        if (Object.keys(legacy.value.startupTasks).length > 512)
          startupError("STARTUP_SETTINGS_INVALID", "旧启动项数量过多");
        for (const [id, state] of Object.entries(legacy.value.startupTasks)) {
          if (!isToolId(id))
            startupError("STARTUP_SETTINGS_INVALID", "旧启动项标识无效");
          doc.tasks[id] = this.validateState(state, true);
        }
        if (legacy.raw) {
          const fingerprint = documentHash(legacy.value);
          migration = {
            relative:
              "backend/startup/legacy-app-settings-" +
              fingerprint.slice(0, 16) +
              ".json",
            raw: legacy.raw,
          };
          doc.migration = { source: "app-settings/settings.json", fingerprint };
        }
      }
    }
    for (const d of this.defaults)
      if (!Object.prototype.hasOwnProperty.call(doc.tasks, d.id)) {
        const state = {
          enabled: d.defaultEnabled ?? false,
          consecutiveFailures: 0,
        };
        doc.tasks[d.id] = { ...state, revision: startupRevision(state) };
      }
    return { doc, migration };
  }
  private recoverExecutions(doc: StartupDocument) {
    for (const state of Object.values(doc.tasks))
      if (state.execution?.status === "running") {
        state.execution.status = "interrupted";
        state.execution.error = "上次启动执行中断，请检查模块状态";
        state.execution.duration = Math.max(
          0,
          Date.now() - state.execution.startedAt
        );
        state.consecutiveFailures++;
        state.lastError = state.execution.error;
        if (state.consecutiveFailures >= 3) {
          state.autoDisabled = true;
          state.enabled = false;
        }
        state.revision = startupRevision(state);
      }
  }
  private reconcile() {
    return this.file.transact(
      async (value) => {
        const { doc, migration } = await this.project(value);
        this.recoverExecutions(doc);
        if (migration)
          await writeAtomic(
            applicationPath(this.root, migration.relative),
            migration.raw,
            0o600
          );
        const next = content(doc);
        return {
          result: undefined,
          ...(JSON.stringify(next) === JSON.stringify(value) ? {} : { next }),
        };
      },
      { committed: this.changed }
    );
  }
  initialize(): Promise<void> {
    this.file.assertOpen();
    return (this.initialized ??= this.reconcile().catch((error) => {
      this.initialized = undefined;
      throw error;
    }));
  }
  async archiveScope<T>(
    action: () => Promise<T>,
    restoring: boolean
  ): Promise<T> {
    if (restoring) await this.initialized?.catch(() => {});
    try {
      return await this.file.archiveScope(action, restoring);
    } finally {
      if (restoring) await this.reconcile();
    }
  }
  validateArchive(paths?: readonly string[]) {
    return this.file.validateArchive(paths, (value) => this.parse(value));
  }
  read() {
    return this.file.transact(async (value) => ({
      result: (await this.project(value)).doc,
    }));
  }
  async mutate<T>(
    fn: (doc: StartupDocument) => T,
    operation?: { id: string; fingerprint: string }
  ) {
    await this.initialize();
    return this.file.transact(
      async (value) => {
        const doc = this.parse(value),
          before = JSON.stringify(content(doc));
        const result = fn(doc),
          next = content(doc);
        return { result, ...(JSON.stringify(next) === before ? {} : { next }) };
      },
      { operation, committed: this.changed }
    );
  }
  async shutdown() {
    await this.file.shutdown();
    await this.legacy.shutdown();
  }
}
