// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  QuickActionRepository,
  QUICK_ACTION_FILE,
} from "../quick-actions/repository";
import { isRepositoryInputPath } from "../../shared/runtime/repository-archive";
import fs from "node:fs/promises";
import { isRecallPrivatePath } from "../../shared/runtime/recall-archive";
import { isKnowledgeJournalPath } from "../../shared/runtime/knowledge-archive";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { openSessionDatabase } from "../chat/database";
import { lock } from "proper-lockfile";
import {
  containedApplicationPath,
  canonicalPath,
  applicationDomainPath,
  applicationPath,
  relativeApplicationPath,
} from "../../background-runtime/host/application-files";
import {
  FileSecurity,
  withinPath,
} from "../../background-runtime/host/file-security";
import { REPOSITORY_DOMAIN_PATHS } from "../../shared/runtime/repository-archive";
import {
  FileReplacementJournals,
  type ReplacementRecoveryReport,
} from "../file-operator/transfer-journal";
import { prepareFile } from "../file-operator/transfer";
import { ToolRecoveryError, ToolRuntimeError } from "../tools/types";

export const REPOSITORY_RESTORE_ROOT = "backend/repository-restores";
const MAX_FILE = 256 * 1024 ** 2,
  MAX_TOTAL = 1024 ** 3,
  MAX_ENTRIES = 20000;
const protectedRoots = [
  ".aiohub-data.lock",
  "tmp/agent-asset-inputs",
  REPOSITORY_RESTORE_ROOT,
  REPOSITORY_RESTORE_ROOT + ".lock",
  "backend/repository-inputs",
  "backend/repository-inputs.lock",
  "backend/repository-archives",
  "backend/file-replacements",
  "backend/plugins",
  "web-distillery/settings.lock",
  "web-distillery/recipes.json.lock",
  "web-distillery/cookie-profiles.json.lock",
  ".plugin-install",
  "backend/repository-transfer",
  "backend/tool-transfer",
  "llm-chat/session-transfer",
  "llm-chat/quick-actions.lock",
];
const databases = [
  "llm-chat/session-repository.sqlite",
  "backend/tool-runtime.sqlite",
  ...Object.values(REPOSITORY_DOMAIN_PATHS),
];
export interface RepositoryRestoreFile {
  relative: string;
  content: Uint8Array;
}
function invalid(message = "配置文件恢复参数无效，请重新选择配置包"): never {
  throw new ToolRuntimeError("INVALID_REPOSITORY_ARCHIVE", message);
}
function mergeJson(target: unknown, source: unknown): unknown {
  if (Array.isArray(target) && Array.isArray(source)) {
    const result = [...target];
    for (const value of source)
      if (!result.some((item) => isDeepStrictEqual(item, value)))
        result.push(value);
    return result;
  }
  if (
    target &&
    source &&
    typeof target === "object" &&
    typeof source === "object" &&
    !Array.isArray(target) &&
    !Array.isArray(source)
  ) {
    const result = { ...target } as Record<string, unknown>;
    for (const [key, value] of Object.entries(source))
      Object.defineProperty(result, key, {
        value: Object.prototype.hasOwnProperty.call(result, key)
          ? mergeJson(result[key], value)
          : value,
        enumerable: true,
        configurable: true,
        writable: true,
      });
    return result;
  }
  return source;
}
const version = (info: Awaited<ReturnType<typeof fs.lstat>>) =>
  JSON.stringify([info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs]);
async function stat(filename: string) {
  return fs.lstat(filename).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
}
/** Before-images stay in the existing physical file journal until a durable database receipt decides the group. */
export class RepositoryFileTransaction {
  private journals: FileReplacementJournals;
  private pending: Promise<unknown> = Promise.resolve();
  private stopped = false;
  private uncertain?: unknown;
  constructor(
    private root: string,
    private committed: (operationId: string) => Promise<boolean>
  ) {
    this.journals = new FileReplacementJournals(root, {
      directory: REPOSITORY_RESTORE_ROOT,
      committed,
    });
  }
  private async reports(reports: ReplacementRecoveryReport[]) {
    const unresolved = reports.filter(
      (report) => report.error.code !== "FILE_TRANSFER_RECOVERED"
    );
    for (const report of reports)
      if (report.error.code === "FILE_TRANSFER_RECOVERED")
        await this.journals.acknowledge(report.id);
    if (unresolved.length)
      throw new ToolRecoveryError(
        "REPOSITORY_FILE_RECOVERY_REQUIRED",
        "配置文件恢复需要处理，请打开“设置 → 通用 → 常用设置 → 恢复检查”查看目标文件和旧内容保护区",
        {
          paths: unresolved
            .slice(0, 64)
            .map((report) => report.error.details ?? null),
          pendingCount: unresolved.length,
        }
      );
  }
  private serial<T>(
    action: () => Promise<T>,
    recoveryControl = false
  ): Promise<T> {
    if (this.stopped)
      return Promise.reject(
        new ToolRuntimeError("RUNTIME_STOPPED", "配置文件恢复服务正在退出")
      );
    const result = this.pending
      .catch(() => {})
      .then(async () => {
        if (this.uncertain && !recoveryControl) throw this.uncertain;
        const directory = applicationPath(this.root, REPOSITORY_RESTORE_ROOT);
        await fs.mkdir(directory, { recursive: true, mode: 0o700 });
        let compromised: unknown;
        let release: () => Promise<void>;
        try {
          release = await lock(directory, {
            realpath: false,
            stale: 30000,
            update: 5000,
            retries: 0,
            onCompromised(error) {
              compromised = error;
            },
          });
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ELOCKED")
            throw new ToolRuntimeError(
              "REPOSITORY_RESTORING",
              "其他后台正在恢复配置，请等待完成后重试"
            );
          throw error;
        }
        this.checkLock = () => {
          if (compromised) throw compromised;
        };
        try {
          if (!recoveryControl) {
            await this.reports(await this.journals.refreshPreparedRecovery());
            await this.journals.assertPreparedIdle();
          }
          this.checkLock();
          return await action();
        } finally {
          this.checkLock = () => {};
          await release();
        }
      });
    this.pending = result;
    return result;
  }
  private checkLock: () => void = () => {};
  assertAvailable() {
    if (this.uncertain) throw this.uncertain;
    if (this.stopped)
      throw new ToolRuntimeError("RUNTIME_STOPPED", "配置文件恢复服务正在退出");
  }
  initialize() {
    return this.serial(async () => {});
  }
  inspectRecovery() {
    return this.serial(() => this.journals.inspectPreparedRecovery(), true);
  }
  assertOperationOpen(operationId: string) {
    return this.serial(
      () => this.journals.assertPreparedTaskOpen(operationId),
      true
    );
  }
  readRecovery() {
    return this.serial(
      async () => ({
        issues: await this.journals.inspectPreparedRecovery(),
        ...(await this.journals.reviewPreparedRecovery()),
        ...(await this.journals.inspectRetainedRecovery()),
        ...(await this.journals.inspectOrphanWorkspaces()),
        ...(await this.journals.legacyTransfers()),
      }),
      true
    );
  }
  preserveRecovery(token: string, allowNew = true) {
    return this.serial(async () => {
      this.checkLock();
      await this.journals.preservePreparedRecovery(token, allowNew);
      this.checkLock();
      const issues = await this.journals.inspectPreparedRecovery();
      if (!issues.length) {
        await this.journals.assertPreparedIdle();
        this.uncertain = undefined;
      }
      return issues;
    }, true);
  }
  exportRecovery(siteId: string, operationId: string, directory: string) {
    return this.serial(
      () =>
        this.journals.exportRetainedRecovery(
          siteId,
          operationId,
          directory,
          this.checkLock
        ),
      true
    );
  }
  finishRecovery(siteId: string, operationId: string) {
    return this.serial(
      () =>
        this.journals.finishRetainedRecovery(
          siteId,
          operationId,
          this.checkLock
        ),
      true
    );
  }
  retainLegacyTransfer(name: string, token: string) {
    return this.serial(
      () => this.journals.retainLegacyTransfer(name, token, this.checkLock),
      true
    );
  }
  assertLegacyTransferOpen(
    command:
      | import("../../shared/runtime/repository-archive").RepositoryRestoreCommand
      | import("../../shared/runtime/repository-archive").RepositoryFileRestoreCommand
  ) {
    return this.serial(
      () => this.journals.assertLegacyTransferOpen(command),
      true
    );
  }
  retainedInputs() {
    return this.serial(() => this.journals.retainedInputs(), true);
  }
  retainInput(record: import("./input-recovery").RetainedInputRecord) {
    return this.serial(
      () => this.journals.retainInput(record, this.checkLock),
      true
    );
  }
  retainWorkspace(name: string, token: string) {
    return this.serial(
      () => this.journals.retainOrphanWorkspace(name, token, this.checkLock),
      true
    );
  }
  tidyRecovery(siteId: string) {
    return this.serial(
      () => this.journals.tidyRetainedRecovery(siteId, this.checkLock),
      true
    );
  }
  retryRecovery() {
    return this.serial(async () => {
      try {
        await this.reports(await this.journals.refreshPreparedRecovery(true));
        await this.journals.assertPreparedIdle();
        this.checkLock();
        this.uncertain = undefined;
      } catch (error) {
        this.uncertain = error;
        if (
          !(error instanceof ToolRecoveryError) ||
          error.code !== "REPOSITORY_FILE_RECOVERY_REQUIRED"
        )
          throw error;
      }
      return this.journals.inspectPreparedRecovery();
    }, true);
  }
  run<T>(
    operationId: string,
    files: readonly RepositoryRestoreFile[],
    merge: boolean,
    commit: (counts: { fileCount: number; mergedCount: number }) => Promise<T>
  ): Promise<{ value: T; fileCount: number; mergedCount: number }> {
    if (
      typeof operationId !== "string" ||
      !operationId ||
      operationId.length > 128 ||
      typeof merge !== "boolean" ||
      !Array.isArray(files) ||
      files.length > MAX_ENTRIES
    )
      invalid();
    const names = new Set<string>();
    let total = 0;
    const input = files.map((file) => {
      if (
        !file ||
        typeof file.relative !== "string" ||
        !(file.content instanceof Uint8Array)
      )
        invalid();
      const relative = relativeApplicationPath(file.relative),
        normalized = relative.toLowerCase();
      if (
        isKnowledgeJournalPath(normalized) ||
        isRecallPrivatePath(normalized) ||
        protectedRoots.some(
          (root) => normalized === root || normalized.startsWith(root + "/")
        ) ||
        databases.some(
          (file) =>
            normalized === file ||
            ["-wal", "-shm", "-journal"].some(
              (suffix) => normalized === file + suffix
            )
        ) ||
        relative
          .split("/")
          .some((part) => /\.aio-[a-f0-9-]+\.(tmp|previous)$/i.test(part))
      )
        invalid("配置包包含后台恢复保留路径，请重新导出配置");
      if (names.has(normalized)) invalid("配置包包含重复目标路径");
      names.add(normalized);
      total += file.content.byteLength;
      if (file.content.byteLength > MAX_FILE || total > MAX_TOTAL)
        invalid("配置包展开内容超过恢复限量");
      return { relative, content: Uint8Array.from(file.content) };
    });
    for (const name of names) {
      const parts = name.split("/");
      for (let i = 1; i < parts.length; i++)
        if (names.has(parts.slice(0, i).join("/")))
          invalid("配置包文件与目录路径相互重叠");
    }
    return this.serial(async () => {
      await this.journals.assertPreparedTaskOpen(operationId);
      if (await this.committed(operationId))
        invalid("配置恢复已有数据库回执，请通过原导入命令重试");
      const plan: {
        target: string;
        content: Uint8Array;
        expected: string | null;
      }[] = [];
      let mergedCount = 0,
        total = 0;
      for (const file of input) {
        this.checkLock();
        const target = await applicationDomainPath(this.root, file.relative),
          before = await stat(target);
        if (before && (!before.isFile() || before.isSymbolicLink()))
          invalid("配置恢复目标包含链接或特殊文件，请先检查目标路径");
        let content: Uint8Array = file.content;
        if (merge && file.relative.endsWith(".json") && before) {
          if (before.size > MAX_FILE)
            invalid("已有配置文件超过合并限量，请单独处理该文件");
          try {
            const decoder = new TextDecoder("utf-8", { fatal: true });
            content = Buffer.from(
              JSON.stringify(
                file.relative === QUICK_ACTION_FILE
                  ? await new QuickActionRepository(this.root).mergeArchive(
                      content,
                      input
                    )
                  : mergeJson(
                      JSON.parse(decoder.decode(await fs.readFile(target))),
                      JSON.parse(decoder.decode(content))
                    ),
                null,
                2
              )
            );
            mergedCount++;
          } catch (error) {
            if (
              !(error instanceof SyntaxError) &&
              !(error instanceof TypeError)
            )
              throw error;
          }
          const after = await stat(target);
          if (!after || version(before) !== version(after))
            throw new ToolRuntimeError(
              "FILE_CHANGED",
              "配置在恢复准备期间发生变化，请重新发起恢复"
            );
        }
        total += content.byteLength;
        if (content.byteLength > MAX_FILE || total > MAX_TOTAL)
          invalid("合并后的配置内容超过恢复限量");
        plan.push({
          target: await canonicalPath(target),
          content,
          expected: before ? version(before) : null,
        });
      }
      const domainRoots = await Promise.all(
        [
          ...new Set(
            input.map((file) => {
              const first = file.relative.indexOf("/");
              return first < 0
                ? this.root
                : applicationPath(this.root, file.relative.slice(0, first));
            })
          ),
        ].map(async (declared) => ({
          declared,
          real: await canonicalPath(declared),
        }))
      );
      const security = new FileSecurity({
        sandboxMode: "whitelist",
        allowedDirectories: domainRoots.map((domain) => domain.real),
        blackListRules: [],
        maxFileSize: MAX_FILE,
      });
      const access = {
        security,
        guard: async (paths: string[] = []) => {
          this.checkLock();
          for (const filename of paths) {
            const real = await canonicalPath(filename);
            const domain = domainRoots.find((value) =>
              withinPath(real, value.real)
            );
            if (
              !domain ||
              (await canonicalPath(domain.declared)) !== domain.real
            )
              invalid("配置恢复目录已变化，请检查目标目录后重试");
            const relative = path.relative(domain.real, real);
            if (relative)
              await containedApplicationPath(
                domain.real,
                relative.split(path.sep).join("/")
              );
          }
        },
      };
      const context = {
        taskId: operationId,
        signal: new AbortController().signal,
        settings: {},
        reportProgress() {},
        async requestApproval() {
          throw new Error("配置恢复无需工具审批");
        },
      };
      let value!: T, failure: { error: unknown } | undefined;
      try {
        for (const file of plan)
          await prepareFile(
            file.target,
            file.content,
            file.expected,
            access,
            context,
            this.journals
          );
        await this.journals.verifyPrepared(operationId);
        this.checkLock();
        value = await commit({ fileCount: plan.length, mergedCount });
        if (!(await this.committed(operationId)))
          throw new ToolRuntimeError(
            "REPOSITORY_COMMIT_NOT_SAVED",
            "配置数据库回执尚未保存，已撤回本次文件发布"
          );
      } catch (error) {
        failure = { error };
      }
      try {
        await this.reports(await this.journals.finishPrepared(operationId));
      } catch (error) {
        this.uncertain = error;
        throw error;
      }
      if (failure) throw failure.error;
      return { value, fileCount: plan.length, mergedCount };
    });
  }
  async close() {
    this.stopped = true;
    await this.pending.catch(() => {});
    await this.journals.close();
  }
}

/** Read only the durable witness, before legacy files can be migrated on startup. */
export async function repositoryFileCommitted(
  root: string,
  operationId: string
): Promise<boolean> {
  const filename = applicationPath(root, "llm-chat/session-repository.sqlite");
  const info = await stat(filename);
  if (!info) return false;
  if (!info.isFile() || info.isSymbolicLink())
    invalid("配置数据库路径已变化，请先检查恢复现场");
  const db = await openSessionDatabase(filename);
  try {
    const tables = db.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='operations'"
    );
    try {
      if (!tables.get()) return false;
    } finally {
      tables.finalize?.();
    }
    const receipt = db.prepare("SELECT id FROM operations WHERE id=?");
    try {
      return !!receipt.get(operationId);
    } finally {
      receipt.finalize?.();
    }
  } finally {
    db.close();
  }
}

/** Native hosts stage ordinary bytes privately; the RPC carries only one manifest path. */
export async function readRepositoryFiles(
  root: string,
  relative: string
): Promise<RepositoryRestoreFile[]> {
  if (
    !/^backend\/repository-transfer\/[a-zA-Z0-9-]+-files\.json$/.test(
      relative
    ) &&
    !isRepositoryInputPath(relative, "files")
  )
    invalid();
  const read = async (relative: string, maximum: number) => {
    const filename = applicationPath(root, relative),
      before = await fs.lstat(filename);
    if (!before.isFile() || before.isSymbolicLink() || before.size > maximum)
      invalid();
    const handle = await fs.open(filename, "r");
    try {
      if (version(before) !== version(await handle.stat()))
        invalid("配置暂存文件已变化");
      const data = Buffer.alloc(before.size);
      let offset = 0;
      while (offset < data.length) {
        const { bytesRead } = await handle.read(
          data,
          offset,
          Math.min(256 * 1024, data.length - offset),
          offset
        );
        if (!bytesRead) invalid("配置暂存内容读取未完成");
        offset += bytesRead;
      }
      if (
        version(before) !== version(await handle.stat()) ||
        version(before) !== version(await fs.lstat(filename))
      )
        invalid("配置暂存文件已变化");

      return data;
    } finally {
      await handle.close();
    }
  };
  const manifest: unknown = JSON.parse(
    new TextDecoder("utf-8", { fatal: true }).decode(
      await read(relative, 8 * 1024 ** 2)
    )
  );
  if (!Array.isArray(manifest) || manifest.length > MAX_ENTRIES) invalid();
  const prefix = relative.slice(0, -"files.json".length);
  const files: RepositoryRestoreFile[] = [];
  let total = 0;
  for (const [index, entry] of manifest.entries()) {
    if (
      !entry ||
      typeof entry !== "object" ||
      Object.keys(entry).some((key) => !["relative", "staged"].includes(key)) ||
      typeof entry.relative !== "string" ||
      entry.staged !== prefix + index + ".bin"
    )
      invalid();
    const content = await read(
      entry.staged,
      Math.min(MAX_FILE, MAX_TOTAL - total)
    );
    total += content.byteLength;
    files.push({ relative: entry.relative, content });
  }
  return files;
}
