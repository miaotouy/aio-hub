// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import path from "node:path";
import { ContextFilePolicyReader } from "../../background-runtime/host/context-file-policy";
import { getToolWorkDirectory } from "../../background-runtime/host/tool-work-directory";
import type {
  AioFileOperatorConfig,
  OperationLogEntry,
} from "../../shared/file-operator/types";
import type {
  FileOperatorSettingsSave,
  FileOperatorSettingsSnapshot,
  FileOperatorAuditSnapshot,
} from "../../shared/file-operator/settings";
import {
  fileTaskAudit,
  clearedFileTaskAudit,
  type FileTaskAuditPosition,
} from "./audit";
import type { ToolTaskSnapshot } from "../../shared/runtime/tools";
import { getSecurityChanges } from "../../shared/file-operator/security-changes";
import { assertJson, ToolRuntimeError } from "../tools/types";
import {
  JsonDocumentFile,
  documentHash as hash,
  dataObject,
} from "../storage/json-document";
import { importLegacyFileAudit, type LegacyFileAudit } from "./legacy-audit";
interface AuditState {
  securityAudit: OperationLogEntry[];
  taskAuditPosition?: FileTaskAuditPosition;
  legacyAudit?: LegacyFileAudit;
}
function fail(code: string, message: string): never {
  throw new ToolRuntimeError(code, message);
}
function identity(value: unknown): asserts value is string {
  if (typeof value !== "string" || !/^[\w-]{1,128}$/.test(value))
    fail("FILE_SETTINGS_INVALID", "请提供有效的操作标识");
}
function revision(value: unknown): asserts value is string {
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value))
    fail("FILE_SETTINGS_INVALID", "请重新加载文件配置后重试");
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
/** Configuration and its bounded business audit publish in one atomic document. */
export class FileOperatorSettingsRepository {
  private reader: ContextFilePolicyReader;
  private file: JsonDocumentFile;
  constructor(
    private root: string,
    defaults: () => Promise<string[]> = async () => []
  ) {
    this.reader = new ContextFilePolicyReader(root, defaults);
    this.file = new JsonDocumentFile({
      root,
      file: "aio-file-operator/config.json",
      code: "FILE_SETTINGS",
      label: "文件安全配置",
      limit: 1024 ** 2,
    });
  }
  private state(loaded: Record<string, unknown>): AuditState {
    if (loaded.audit === undefined) return { securityAudit: [] };
    if (
      !dataObject(loaded.audit) ||
      !Array.isArray(loaded.audit.securityAudit) ||
      loaded.audit.securityAudit.length > 100
    )
      fail("FILE_SETTINGS_INVALID", "文件审计记录格式无效，请检查原文件");
    const state = loaded.audit as unknown as AuditState;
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
    return structuredClone(state);
  }
  private async configuration(
    loaded: Record<string, unknown>,
    workspace?: string
  ): Promise<AioFileOperatorConfig> {
    const policy = await this.reader.normalize(loaded, workspace);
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
      maxReadTextBytes: policy.maxReadTextBytes,
      enableAuditLog: boolean("enableAuditLog", true),
      overwritePolicy: policy.overwritePolicy ?? "follow",
      logPanelWidth: width,
      isLogCollapsed: boolean("isLogCollapsed", false),
    };
  }
  private async snapshot(
    loaded: Record<string, unknown>
  ): Promise<FileOperatorSettingsSnapshot> {
    const workspace = await getToolWorkDirectory(this.root);
    const config = await this.configuration(loaded, workspace);
    const state = this.state(loaded);
    return {
      config,
      revision: hash(config),
      workspace,
      securityAudit: state.securityAudit,
      auditRevision: hash(state.securityAudit),
    };
  }
  read() {
    return this.file.transact(async (value) => ({
      result: await this.snapshot(value),
    }));
  }
  async defaultDirectories() {
    this.file.assertOpen();
    return (await this.reader.normalize({})).allowedDirectories;
  }
  async save(command: FileOperatorSettingsSave) {
    assertJson(command);
    const frozen = structuredClone(command);
    identity(frozen?.operationId);
    revision(frozen?.expectedRevision);
    if (
      !frozen.config ||
      !Array.isArray(frozen.config.allowedDirectories) ||
      frozen.config.allowedDirectories.some(
        (directory) =>
          typeof directory !== "string" ||
          !path.isAbsolute(directory) ||
          directory.includes("\0")
      ) ||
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
    return this.file.transact(
      async (loaded) => {
        const before = await this.snapshot(loaded);
        if (before.revision !== frozen.expectedRevision)
          fail(
            "FILE_SETTINGS_CONFLICT",
            "文件安全配置已有更新，请保留草稿并重新加载"
          );
        const config = await this.configuration(
          { maxReadTextBytes: before.config.maxReadTextBytes, ...frozen.config },
          before.workspace
        );
        const state = this.state(loaded);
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
          for (const change of changes)
            state.securityAudit.push({
              ...change,
              category: "security",
              timestamp: Date.now(),
              result: { success: true, message: "已保存" },
            });
          state.securityAudit = state.securityAudit.slice(-100);
        }
        return {
          result: { revision: hash(config) },
          next: {
            ...loaded,
            ...config,
            // The workspace is projected dynamically, so switching it drops the implicit grant.
            allowedDirectories: config.allowedDirectories.filter(
              (directory) => path.relative(before.workspace, directory) !== ""
            ),
            audit: state,
          },
        };
      },
      {
        operation: {
          id: frozen.operationId,
          fingerprint: hash(["save", frozen.expectedRevision, frozen.config]),
        },
      }
    );
  }
  async clearSecurityAudit(command: {
    operationId: string;
    expectedAuditRevision: string;
  }) {
    assertJson(command);
    const frozen = structuredClone(command);
    identity(frozen?.operationId);
    revision(frozen?.expectedAuditRevision);
    return this.file.transact(
      (loaded) => {
        const state = this.state(loaded);
        if (hash(state.securityAudit) !== frozen.expectedAuditRevision)
          fail("FILE_AUDIT_CONFLICT", "安全日志已有更新，请刷新后确认清空");
        state.securityAudit = [];
        return { result: null, next: { ...loaded, audit: state } };
      },
      {
        operation: {
          id: frozen.operationId,
          fingerprint: hash(["clearSecurity", frozen.expectedAuditRevision]),
        },
      }
    );
  }
  private async audit(state: AuditState, source: FileTaskAuditSource) {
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
        revision: hash([tasks.revision, entries]),
      } satisfies FileOperatorAuditSnapshot,
      tasks,
    };
  }
  readAudit(source: FileTaskAuditSource): Promise<FileOperatorAuditSnapshot> {
    return this.file.transact(async (loaded) => {
      const state = this.state(loaded);
      const imported =
        state.legacyAudit === undefined
          ? await importLegacyFileAudit(this.root)
          : undefined;
      if (imported) state.legacyAudit = imported;
      return {
        result: (await this.audit(state, source)).snapshot,
        ...(imported ? { next: { ...loaded, audit: state } } : {}),
      };
    });
  }
  async clearAudit(
    command: { operationId: string; expectedAuditRevision: string },
    source: FileTaskAuditSource
  ) {
    assertJson(command);
    const frozen = structuredClone(command);
    identity(frozen?.operationId);
    revision(frozen?.expectedAuditRevision);
    return this.file.transact(
      async (loaded) => {
        const state = this.state(loaded);
        if (state.legacyAudit === undefined)
          state.legacyAudit = await importLegacyFileAudit(this.root);
        const { snapshot, tasks } = await this.audit(state, source);
        if (snapshot.revision !== frozen.expectedAuditRevision)
          fail("FILE_AUDIT_CONFLICT", "文件日志已有更新，请刷新后确认清空");
        state.legacyAudit = {
          version: 1,
          digest: state.legacyAudit?.digest ?? null,
          entries: [],
        };
        state.securityAudit = [];
        state.taskAuditPosition = tasks.position;
        return { result: null, next: { ...loaded, audit: state } };
      },
      {
        operation: {
          id: frozen.operationId,
          fingerprint: hash(["clearAll", frozen.expectedAuditRevision]),
        },
      }
    );
  }
  archiveScope<T>(action: () => Promise<T>, restoring: boolean) {
    return this.file.archiveScope(action, restoring);
  }
  validateArchive(paths?: readonly string[]) {
    return this.file.validateArchive(paths, async (loaded) => {
      await this.configuration(loaded);
      this.state(loaded);
    });
  }
  close() {
    return this.file.shutdown();
  }
}
