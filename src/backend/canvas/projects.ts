// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { PROJECTS_SCHEMA, archivedCanvasDomain } from "./archive-database";
import {
  repositoryDomain,
  type RepositoryDomain,
} from "../repository-archive/domain";
import { prepareCanvasProjectRestore } from "./archive";
import fs from "node:fs/promises";
import { watch, type FSWatcher } from "node:fs";
import type { JsonValue } from "../../shared/runtime/tools";
import nodeFs from "node:fs";
import path from "node:path";
import git from "isomorphic-git";
import { applicationPath } from "../../background-runtime/host/application-files";
import { openSessionDatabase, type SessionDatabase } from "../chat/database";
import {
  assertCanvasId,
  normalizeCanvasRelativePath,
} from "../../shared/canvas/paths";
import type { CanvasDraftDecision } from "../../shared/canvas/files";
import type { CanvasMetadata } from "../../shared/canvas/metadata";
import type { CanvasListItem } from "../../shared/canvas/types";
import type {
  CanvasProjectCatalog,
  CanvasProjectSnapshot,
  CanvasProjectReceipt,
  CanvasProjectRecovery,
} from "../../shared/canvas/projects";
import { CanvasFiles } from "./files";
import { canvasGitStatus, prepareCanvasCheckpoint } from "./checkpoints";
import { CanvasTemplates } from "./templates";
import {
  canvasHash as hash,
  canvasFailure as fail,
  readCanvasBytes,
  parseCanvasJson,
  record,
  present,
  canvasTree,
  backupCanvasBytes,
  copyCanvasTree,
  writeAtomic,
} from "./project-files";
import { ToolRecoveryError, ToolRuntimeError } from "../tools/types";
import { createModuleLogger } from "../logging";
const logger = createModuleLogger("backend/canvas/projects");
import { stableJson } from "../../shared/runtime/json";
interface IndexEntry extends Record<string, unknown> {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  relPath: string;
}
interface Index extends Record<string, unknown> {
  version: string;
  lastUpdated: number;
  projects: IndexEntry[];
}
interface IndexState {
  bytes: Uint8Array | null;
  revision: string;
  value: Index;
  error?: string;
}
interface Plan {
  canvasId: string;
  name: string;
  kind: string;
  indexBefore: string;
  indexAfter: string;
  move?: { from: string; to: string; revision: string };
  metadata?: { path: string; before: string; after: string };
  receipt: CanvasProjectReceipt;
  restores?: string;
  draft?: CanvasDraftDecision;
  swap?: {
    project: string;
    stage: string;
    backup: string;
    before: string;
    after: string;
  };
  restoreEntry?: IndexEntry;
}
const indexJson = (entry: IndexEntry | undefined): JsonValue =>
  JSON.parse(JSON.stringify(entry ?? null));
const decode = <T>(value: unknown): T => JSON.parse(String(value)) as T;
const errorText = (error: unknown): string => {
  if (error instanceof ToolRuntimeError) return error.message;
  const code = (error as NodeJS.ErrnoException)?.code;
  if (code === "EACCES" || code === "EPERM" || code === "EBUSY")
    return "项目文件被占用或权限不足，请关闭占用程序后重试";
  if (code === "ENOSPC") return "磁盘空间不足，原项目已保留，请释放空间后重试";
  if (code === "ENOENT") return "项目文件已移动或缺失，请刷新项目与恢复记录";
  return "项目操作未完成，现场已保留，请刷新项目与恢复记录后重试";
};
const emptyIndex = (): Index => ({
  version: "1.0.0",
  lastUpdated: 0,
  projects: [],
});
function validEntry(value: unknown): value is IndexEntry {
  if (
    !record(value) ||
    typeof value.id !== "string" ||
    typeof value.name !== "string" ||
    !Number.isFinite(value.createdAt) ||
    !Number.isFinite(value.updatedAt)
  )
    return false;
  try {
    assertCanvasId(value.id);
    return value.relPath === `projects/${value.id}`;
  } catch {
    return false;
  }
}
function validMetadata(value: unknown, id: string): value is CanvasMetadata {
  if (
    !record(value) ||
    value.id !== id ||
    typeof value.name !== "string" ||
    !Number.isFinite(value.createdAt) ||
    !Number.isFinite(value.updatedAt) ||
    typeof value.entryFile !== "string"
  )
    return false;
  try {
    normalizeCanvasRelativePath(value.entryFile);
    return true;
  } catch {
    return false;
  }
}
function fromIndex(entry: IndexEntry): CanvasMetadata {
  return {
    ...entry,
    id: entry.id,
    name: entry.name,
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
    basePath: entry.id,
    entryFile: "index.html",
  } as CanvasMetadata;
}
function toIndex(meta: CanvasMetadata, previous?: IndexEntry): IndexEntry {
  return {
    ...previous,
    id: meta.id,
    name: meta.name,
    description: meta.description,
    createdAt: meta.createdAt,
    updatedAt: meta.updatedAt,
    relPath: `projects/${meta.id}`,
    fileCount: meta.fileCount,
    previewUrl: meta.previewUrl,
  };
}
/** One backend owner, serialized with physical file edits. Journals never replay an unknown publication. */
export class CanvasProjects {
  readonly templates: CanvasTemplates;
  private db?: SessionDatabase;
  private ready?: Promise<void>;
  private closing = false;
  private watcher?: FSWatcher;
  private timer?: ReturnType<typeof setTimeout>;
  constructor(
    private root: string,
    private files: CanvasFiles,
    builtinRoot?: string,
    private changed?: () => void
  ) {
    this.templates = new CanvasTemplates(root, builtinRoot);
  }
  private notify() {
    try {
      this.changed?.();
    } catch {
      /* observers do not own accepted operations */
    }
  }
  repositoryDomain(): RepositoryDomain {
    const live = repositoryDomain(
      this.root,
      "canvasProjects",
      async () => {
        await this.initialize();
        return this.db!;
      },
      async (action) => {
        await this.initialize();
        try {
          return await action(this.db!);
        } finally {
          this.notify();
        }
      },
      prepareCanvasProjectRestore
    );
    const dormant = archivedCanvasDomain(
      this.root,
      "canvasProjects",
      PROJECTS_SCHEMA,
      prepareCanvasProjectRestore
    );
    return {
      key: live.key,
      storageUsage: (compact) =>
        (this.closing || !this.ready ? dormant : live).storageUsage(compact),
      prepareSnapshot: (relative) =>
        (this.closing || !this.ready ? dormant : live).prepareSnapshot(
          relative
        ),
      withRestore: (relative, merge, action) =>
        (this.closing || !this.ready ? dormant : live).withRestore(
          relative,
          merge,
          action
        ),
    };
  }
  async initialize() {
    await (this.ready ??= (async () => {
      await fs.mkdir(applicationPath(this.root, "backend"), {
        recursive: true,
      });
      this.db = await openSessionDatabase(
        applicationPath(this.root, "backend/canvas-projects.sqlite")
      );
      this.db.exec(PROJECTS_SCHEMA);
      if (
        !this.db
          .prepare(
            "SELECT id FROM canvas_project_migration WHERE id='legacy-index'"
          )
          .get()
      ) {
        const original = await readCanvasBytes(
          applicationPath(this.root, "canvases/projects.json")
        );
        // Content-addressed backup is safe to repeat if the process stopped before the migration marker.
        if (original.bytes) {
          const filename = "index-legacy-" + hash(original.bytes) + ".json";
          const target = applicationPath(
            this.root,
            "canvases/backups/" + filename
          );
          if (!(await present(target)))
            await backupCanvasBytes(this.root, filename, original.bytes);
          else {
            const backup = await readCanvasBytes(target);
            if (!backup.bytes || hash(backup.bytes) !== hash(original.bytes))
              fail(
                "CANVAS_BACKUP_CONFLICT",
                "旧索引备份已变化，请检查备份文件后重试"
              );
          }
        }
        this.db
          .prepare(
            "INSERT INTO canvas_project_migration(id) VALUES('legacy-index')"
          )
          .run();
      }
      try {
        this.watcher = watch(
          applicationPath(this.root, "canvases"),
          { recursive: true },
          (_event, filename) => {
            const name = String(filename ?? "").replace(/\\/g, "/");
            if (
              name !== "projects.json" &&
              !/^projects\/[^/]+\/\.canvas\.json$/.test(name) &&
              !name.startsWith("templates/user/")
            )
              return;
            clearTimeout(this.timer);
            this.timer = setTimeout(() => this.notify(), 100);
          }
        );
        this.watcher.on("error", (error) => {
          logger.warn("画布项目监听停止，可手动扫描刷新", error);
          this.watcher?.close();
          this.watcher = undefined;
          this.notify();
        });
      } catch (error) {
        logger.warn("画布项目监听启动失败，可手动扫描刷新", error);
      }
      await this.files.initialize();
      for (const row of this.db
        .prepare(
          "SELECT * FROM canvas_project_operations WHERE status IN ('building','prepared')"
        )
        .all())
        await this.classify(String(row.id));
    })());
  }
  private run<T>(operation: () => Promise<T>): Promise<T> {
    return this.files.exclusive(async () => {
      await this.initialize();
      return operation();
    });
  }
  private project(id: string) {
    assertCanvasId(id);
    return applicationPath(this.root, `canvases/projects/${id}`);
  }
  private async index(): Promise<IndexState> {
    const raw = await readCanvasBytes(
      applicationPath(this.root, "canvases/projects.json")
    );
    if (!raw.bytes) return { ...raw, value: emptyIndex() };
    try {
      const value = parseCanvasJson(raw.bytes);
      if (
        !record(value) ||
        typeof value.version !== "string" ||
        !Array.isArray(value.projects) ||
        !value.projects.every(validEntry) ||
        new Set(value.projects.map((item) => item.id)).size !==
          value.projects.length
      )
        throw new Error();
      return { ...raw, value: value as Index };
    } catch {
      return {
        ...raw,
        value: emptyIndex(),
        error: "项目索引损坏，原文件已保留。请检查项目后重建索引",
      };
    }
  }
  private async snapshot(
    id: string,
    index: IndexState
  ): Promise<CanvasProjectSnapshot> {
    const base = await this.project(id),
      entry = index.value.projects.find((item) => item.id === id);
    const exists = await present(base);
    let metadata: CanvasMetadata = entry
      ? fromIndex(entry)
      : {
          id,
          name: id,
          createdAt: 0,
          updatedAt: 0,
          basePath: id,
          entryFile: "index.html",
        };
    let health: CanvasProjectSnapshot["health"] = exists
        ? entry
          ? "healthy"
          : "unindexed"
        : "missing",
      error: string | undefined;
    let treeRevision = hash("missing");
    if (exists) {
      treeRevision = (await canvasTree(base)).revision;
      const raw = await readCanvasBytes(applicationPath(base, ".canvas.json"));
      try {
        const value = raw.bytes ? parseCanvasJson(raw.bytes) : null;
        if (!validMetadata(value, id)) throw new Error();
        metadata = value;
      } catch {
        health = "corrupted";
        error = "项目元数据损坏，请从索引恢复并确认入口文件";
      }
    }
    return {
      canvasId: id,
      metadata,
      health,
      ...(error ? { error } : {}),
      revision: hash(treeRevision + stableJson(indexJson(entry))),
      indexRevision: index.revision,
    };
  }
  private async catalog(): Promise<CanvasProjectCatalog> {
    const index = await this.index(),
      ids = new Set(index.value.projects.map((item) => item.id)),
      issues = index.error ? [index.error] : [];
    const root = applicationPath(this.root, "canvases/projects");
    await fs.mkdir(root, { recursive: true });
    for (const entry of await fs.readdir(root, { withFileTypes: true })) {
      try {
        assertCanvasId(entry.name);
        ids.add(entry.name);
      } catch {
        continue;
      }
    }
    const projects: CanvasListItem[] = [],
      revisions: string[] = [];
    for (const id of [...ids].sort()) {
      try {
        const snapshot = await this.snapshot(id, index);
        revisions.push(snapshot.revision);
        projects.push({
          metadata: snapshot.metadata,
          health: snapshot.health,
          status: "idle",
          dirtyFileCount: 0,
        });
      } catch (error) {
        issues.push(`项目 ${id} 无法读取：${errorText(error)}`);
        revisions.push(hash(id + errorText(error)));
      }
    }
    return {
      projects: projects.sort(
        (a, b) => b.metadata.updatedAt - a.metadata.updatedAt
      ),
      revision: hash(index.revision + revisions.join("")),
      issues,
      recovery: await this.recoveries(),
    };
  }
  receipt(taskId: string) {
    return this.run(async () => {
      const row = this.row(taskId);
      return row?.receipt_json
        ? decode<CanvasProjectReceipt>(row.receipt_json)
        : null;
    });
  }
  list() {
    return this.run(() => this.catalog());
  }
  read(id: string) {
    return this.run(async () => this.snapshot(id, await this.index()));
  }
  listTemplates() {
    return this.run(() => this.templates.list());
  }
  private row(id: string) {
    return this.db!.prepare(
      "SELECT * FROM canvas_project_operations WHERE id=?"
    ).get(id);
  }
  private existing(
    id: string,
    fingerprint: string
  ): CanvasProjectReceipt | undefined {
    const row = this.row(id);
    if (!row) return;
    if (row.fingerprint !== fingerprint)
      fail("CANVAS_OPERATION_CONFLICT", "操作内容已变化，请刷新状态后重试");
    if (row.receipt_json) return decode<CanvasProjectReceipt>(row.receipt_json);
    throw new ToolRecoveryError(
      "CANVAS_PROJECT_RECOVERY",
      String(row.error ?? "上次项目操作已中断，请检查恢复面板")
    );
  }
  private begin(
    id: string,
    fingerprint: string,
    canvasId: string,
    name: string
  ) {
    this.db!.prepare(
      "INSERT INTO canvas_project_operations(id,fingerprint,status,canvas_id,name) VALUES(?,?,'building',?,?)"
    ).run(id, fingerprint, canvasId, name);
  }
  private prepared(id: string, plan: Plan) {
    this.db!.prepare(
      "UPDATE canvas_project_operations SET status='prepared',plan_json=? WHERE id=?"
    ).run(JSON.stringify(plan), id);
  }
  private finish(id: string, plan: Plan) {
    // A verified swap is already on disk. Close just that revision before sealing
    // its journal so a crash between databases leaves a recoverable prepared row.
    if (plan.kind === "draft" && plan.draft)
      this.files.confirmPublication(plan.draft);
    this.db!.exec("BEGIN IMMEDIATE");
    try {
      this.db!.prepare(
        "UPDATE canvas_project_operations SET status=?,receipt_json=?,error=NULL WHERE id=?"
      ).run(
        plan.kind === "delete"
          ? "deleted"
          : plan.swap
            ? "checkpoint"
            : "applied",
        JSON.stringify(plan.receipt),
        id
      );
      if (plan.restores)
        this.db!.prepare(
          "UPDATE canvas_project_operations SET status='restored' WHERE id=?"
        ).run(plan.restores);
      this.db!.exec("COMMIT");
    } catch (error) {
      this.db!.exec("ROLLBACK");
      throw error;
    }
    this.notify();
    return plan.receipt;
  }
  private async swapState(plan: Plan) {
    if (!plan.swap) return true;
    const swap = plan.swap,
      project = applicationPath(this.root, swap.project),
      backup = applicationPath(this.root, swap.backup),
      stage = applicationPath(this.root, swap.stage);
    return (
      !(await present(stage)) &&
      (await present(project)) &&
      (await present(backup)) &&
      (await canvasTree(project)).revision === swap.after &&
      (await canvasTree(backup)).revision === swap.before
    );
  }
  private async moveState(plan: Plan) {
    if (!plan.move) return true;
    const from = applicationPath(this.root, plan.move.from),
      to = applicationPath(this.root, plan.move.to);
    return (
      !(await present(from)) &&
      (await present(to)) &&
      (await canvasTree(to)).revision === plan.move.revision
    );
  }
  private async published(plan: Plan) {
    const index = await this.index();
    if (
      !index.bytes ||
      hash(index.bytes) !== hash(plan.indexAfter) ||
      !(await this.moveState(plan)) ||
      !(await this.swapState(plan))
    )
      return false;
    if (plan.metadata) {
      const raw = await readCanvasBytes(
        applicationPath(this.root, plan.metadata.path)
      );
      if (!raw.bytes || hash(raw.bytes) !== hash(plan.metadata.after))
        return false;
    }
    return true;
  }
  private async classify(id: string) {
    const row = this.row(id)!;
    if (row.plan_json) {
      try {
        const plan = decode<Plan>(row.plan_json);
        if (await this.published(plan)) {
          this.finish(id, plan);
          return;
        }
      } catch {
        /* Preserve the physical scene and report recovery below. */
      }
    }
    this.db!.prepare(
      "UPDATE canvas_project_operations SET status='interrupted',error=? WHERE id=?"
    ).run("项目操作已中断，现场已保留，请检查项目与恢复目录", id);
  }
  private afterIndex(index: IndexState, id: string, metadata?: CanvasMetadata) {
    const previous = index.value.projects.find((item) => item.id === id);
    return JSON.stringify(
      {
        ...index.value,
        lastUpdated: Date.now(),
        projects: [
          ...index.value.projects.filter((item) => item.id !== id),
          ...(metadata ? [toIndex(metadata, previous)] : []),
        ],
      },
      null,
      2
    );
  }
  private async publish(id: string, plan: Plan, signal: AbortSignal) {
    signal.throwIfAborted();
    if ((await this.index()).revision !== plan.indexBefore)
      fail("CANVAS_INDEX_CONFLICT", "项目索引已变化，请刷新后重试");
    if (plan.move) {
      const from = applicationPath(this.root, plan.move.from),
        to = applicationPath(this.root, plan.move.to);
      if (
        (await present(to)) ||
        !(await present(from)) ||
        (await canvasTree(from)).revision !== plan.move.revision
      )
        fail("CANVAS_PROJECT_CONFLICT", "项目目录已变化，请刷新后重试");
      await fs.mkdir(path.dirname(to), { recursive: true });
      signal.throwIfAborted();
      await fs.rename(from, to);
      if (!(await this.moveState(plan)))
        throw new ToolRecoveryError(
          "CANVAS_PROJECT_RECOVERY",
          "项目移动后检测到外部改动，请检查项目状态"
        );
    }
    if (plan.swap) {
      const swap = plan.swap,
        project = applicationPath(this.root, swap.project),
        backup = applicationPath(this.root, swap.backup),
        stage = applicationPath(this.root, swap.stage);
      if (
        (await present(backup)) ||
        !(await present(project)) ||
        !(await present(stage)) ||
        (await canvasTree(project)).revision !== swap.before ||
        (await canvasTree(stage)).revision !== swap.after
      )
        fail("CANVAS_PROJECT_CONFLICT", "项目已变化，请刷新后重新确认");
      await fs.mkdir(path.dirname(backup), { recursive: true });
      signal.throwIfAborted();
      await fs.rename(project, backup);
      // Once the old workspace has moved, preserve every partial scene until explicit recovery.
      if (
        (await present(project)) ||
        (await canvasTree(backup)).revision !== swap.before
      )
        throw new ToolRecoveryError(
          "CANVAS_PROJECT_RECOVERY",
          "项目替换已中断，原项目已保留，请在恢复记录中处理"
        );
      await fs.rename(stage, project);
      if (!(await this.swapState(plan)))
        throw new ToolRecoveryError(
          "CANVAS_PROJECT_RECOVERY",
          "项目替换结果待确认，请在恢复记录中检查"
        );
    }
    if (plan.metadata) {
      const target = applicationPath(this.root, plan.metadata.path);
      if ((await readCanvasBytes(target)).revision !== plan.metadata.before)
        fail("CANVAS_PROJECT_CONFLICT", "项目元数据已变化，请刷新后重试");
      await writeAtomic(target, plan.metadata.after);
    }
    // After the first physical publication cancellation drains this operation to a known outcome.
    if ((await this.index()).revision !== plan.indexBefore)
      throw new ToolRecoveryError(
        "CANVAS_INDEX_CONFLICT",
        "项目索引已变化，项目现场已保留，请检查后修复索引"
      );
    await writeAtomic(
      applicationPath(this.root, "canvases/projects.json"),
      plan.indexAfter
    );
    if (!(await this.published(plan)))
      throw new ToolRecoveryError(
        "CANVAS_PROJECT_RECOVERY",
        "项目保存结果待确认，请刷新项目状态"
      );
    return this.finish(id, plan);
  }
  private async settle(
    id: string,
    operation: () => Promise<CanvasProjectReceipt>
  ) {
    try {
      return await operation();
    } catch (error) {
      const row = this.row(id);
      if (row?.plan_json) {
        try {
          const plan = decode<Plan>(row.plan_json);
          if (await this.published(plan)) return this.finish(id, plan);
        } catch {
          /* Preserve the initial failure. */
        }
      }
      this.db!.prepare(
        "UPDATE canvas_project_operations SET status='interrupted',error=? WHERE id=?"
      ).run(errorText(error), id);
      this.notify();
      logger.warn("画布项目操作中断", { id, error });
      if (error instanceof ToolRuntimeError) throw error;
      throw new ToolRuntimeError("CANVAS_PROJECT_IO", errorText(error));
    }
  }
  create(
    id: string,
    input: { name: string; templateKey: string; templateRevision: string },
    signal: AbortSignal
  ) {
    return this.run(async () => {
      const fingerprint = hash(stableJson(input)),
        old = this.existing(id, fingerprint);
      if (old) return old;
      if (!input.name.trim() || input.name.length > 200)
        fail("CANVAS_NAME_INVALID", "请输入 1 至 200 字的项目名称");
      const index = await this.index();
      if (index.error) fail("CANVAS_INDEX_INVALID", index.error);
      const now = Date.now(),
        date = new Date(now),
        stamp = [
          date.getFullYear(),
          String(date.getMonth() + 1).padStart(2, "0"),
          String(date.getDate()).padStart(2, "0"),
        ].join("");
      const canvasId = `cp_${stamp}_${crypto.randomUUID().replace(/-/g, "").slice(0, 6)}`;
      this.begin(id, fingerprint, canvasId, input.name);
      return this.settle(id, async () => {
        const stageRelative = "canvases/staging/" + hash(id),
          stage = applicationPath(this.root, stageRelative);
        await fs.mkdir(path.dirname(stage), { recursive: true });
        await fs.mkdir(stage, { recursive: false });
        const template = await this.templates.copy(
          input.templateKey,
          input.templateRevision,
          stage,
          signal
        );
        await git.init({ fs: nodeFs, dir: stage, defaultBranch: "main" });
        await git.add({ fs: nodeFs, dir: stage, filepath: "." });
        signal.throwIfAborted();
        await git.commit({
          fs: nodeFs,
          dir: stage,
          message: `Initial commit from template: ${template.name}`,
          author: { name: "AIO Hub", email: "canvas@aiohub.local" },
        });
        const metadata: CanvasMetadata = {
          id: canvasId,
          name: input.name.trim(),
          createdAt: now,
          updatedAt: now,
          basePath: canvasId,
          entryFile: template.entryFile,
          template: template.id,
          fileCount: (await canvasTree(stage)).files.filter(
            (item) => !item.startsWith(".git/")
          ).length,
        };
        await writeAtomic(
          applicationPath(stage, ".canvas.json"),
          JSON.stringify(metadata, null, 2)
        );
        const current = await this.index();
        if (current.error) fail("CANVAS_INDEX_INVALID", current.error);
        const plan: Plan = {
          canvasId,
          name: metadata.name,
          kind: "create",
          indexBefore: current.revision,
          indexAfter: this.afterIndex(current, canvasId, metadata),
          move: {
            from: stageRelative,
            to: `canvases/projects/${canvasId}`,
            revision: (await canvasTree(stage)).revision,
          },
          receipt: { canvasId, deleted: false, metadata },
        };
        this.prepared(id, plan);
        return this.publish(id, plan, signal);
      });
    });
  }
  change(
    id: string,
    input: {
      canvasId: string;
      expectedRevision: string;
      action: "delete" | "remove_index" | "reindex" | "restore_metadata";
      entryFile?: string;
    },
    signal: AbortSignal
  ) {
    return this.run(async () => {
      const fingerprint = hash(stableJson(input)),
        old = this.existing(id, fingerprint);
      if (old) return old;
      const index = await this.index();
      if (index.error) fail("CANVAS_INDEX_INVALID", index.error);
      const snapshot = await this.snapshot(input.canvasId, index);
      if (snapshot.revision !== input.expectedRevision)
        fail("CANVAS_PROJECT_CONFLICT", "项目已变化，请刷新后重新确认");
      const base = await this.project(input.canvasId);
      if (input.action === "remove_index" && snapshot.health !== "missing")
        fail("CANVAS_PROJECT_PRESENT", "项目目录仍存在，请刷新项目状态");
      if (input.action !== "remove_index" && snapshot.health === "missing")
        fail("CANVAS_PROJECT_MISSING", "项目目录缺失，请检查路径或移除索引");
      if (input.action === "reindex" && snapshot.health === "corrupted")
        fail("CANVAS_METADATA_INVALID", "请先恢复项目元数据");
      let metadata: CanvasMetadata | undefined = [
        "delete",
        "remove_index",
      ].includes(input.action)
        ? undefined
        : snapshot.metadata;
      const plan: Plan = {
        canvasId: input.canvasId,
        name: snapshot.metadata.name,
        kind: input.action,
        indexBefore: index.revision,
        indexAfter: "",
        receipt: {
          canvasId: input.canvasId,
          deleted: input.action === "delete" || input.action === "remove_index",
        },
      };
      this.begin(id, fingerprint, input.canvasId, snapshot.metadata.name);
      return this.settle(id, async () => {
        if (input.action === "delete") {
          plan.restoreEntry = index.value.projects.find(
            (item) => item.id === input.canvasId
          );
          plan.move = {
            from: `canvases/projects/${input.canvasId}`,
            to: `canvases/recycle/${hash(id)}/${input.canvasId}`,
            revision: (await canvasTree(base)).revision,
          };
        }
        if (input.action === "restore_metadata") {
          if (
            snapshot.health !== "corrupted" ||
            !index.value.projects.some((item) => item.id === input.canvasId)
          )
            fail(
              "CANVAS_METADATA_UNAVAILABLE",
              "索引缺少可恢复信息，请检查项目元数据"
            );
          if (!input.entryFile)
            fail("CANVAS_ENTRY_REQUIRED", "请确认恢复后的入口文件");
          const entryFile = normalizeCanvasRelativePath(input.entryFile),
            tree = await canvasTree(base);
          if (!tree.files.includes(entryFile))
            fail("CANVAS_ENTRY_MISSING", "入口文件不存在，请选择项目内的文件");
          metadata = { ...snapshot.metadata, entryFile };
          const raw = await readCanvasBytes(
            applicationPath(base, ".canvas.json")
          );
          await backupCanvasBytes(
            this.root,
            "metadata-" + hash(id) + ".json",
            raw.bytes
          );
          plan.metadata = {
            path: `canvases/projects/${input.canvasId}/.canvas.json`,
            before: raw.revision,
            after: JSON.stringify(metadata, null, 2),
          };
        }
        plan.indexAfter = this.afterIndex(index, input.canvasId, metadata);
        if (metadata) plan.receipt.metadata = metadata;
        // Recheck the whole selected project, including Git, after preparing any recovery bytes.
        if (
          (await this.snapshot(input.canvasId, await this.index())).revision !==
          input.expectedRevision
        )
          fail("CANVAS_PROJECT_CONFLICT", "项目已变化，请刷新后重新确认");
        this.prepared(id, plan);
        return this.publish(id, plan, signal);
      });
    });
  }
  gitStatus(canvasId: string) {
    return this.run(async () => canvasGitStatus(await this.project(canvasId)));
  }
  acceptDraft(id: string, input: CanvasDraftDecision, signal: AbortSignal) {
    return this.publishWorkspace(id, { ...input, action: "draft" }, signal);
  }
  checkpoint(
    id: string,
    input: {
      canvasId: string;
      expectedRevision: string;
      action: "commit" | "discard";
      message?: string;
    },
    signal: AbortSignal
  ) {
    return this.publishWorkspace(id, input, signal);
  }
  private publishWorkspace(
    id: string,
    input:
      | (CanvasDraftDecision & { action: "draft" })
      | {
          canvasId: string;
          expectedRevision: string;
          action: "commit" | "discard";
          message?: string;
        },
    signal: AbortSignal
  ) {
    return this.run(async () => {
      const fingerprint = hash(stableJson(input)),
        old = this.existing(id, fingerprint);
      if (old) return old;
      const index = await this.index();
      if (index.error) fail("CANVAS_INDEX_INVALID", index.error);
      const snapshot = await this.snapshot(input.canvasId, index);
      if (snapshot.health !== "healthy" && snapshot.health !== "unindexed")
        fail("CANVAS_PROJECT_INVALID", "请先修复项目后再保存检查点");
      if (
        input.action !== "draft" &&
        snapshot.revision !== input.expectedRevision
      )
        fail("CANVAS_PROJECT_CONFLICT", "项目已变化，请刷新后重新确认");
      const base = await this.project(input.canvasId),
        before = await canvasTree(base);
      if (
        before.files.some(
          (file) => file.startsWith(".git/") && file.endsWith(".lock")
        )
      )
        fail("CANVAS_GIT_LOCKED", "项目正在被其他 Git 操作使用，请稍后重试");
      const changes =
        input.action === "draft"
          ? await this.files.draftForPublication(input)
          : undefined;
      const rows = changes ?? (await canvasGitStatus(base));
      this.begin(id, fingerprint, input.canvasId, snapshot.metadata.name);
      if (!rows.length)
        return this.finish(id, {
          canvasId: input.canvasId,
          name: snapshot.metadata.name,
          kind: input.action,
          indexBefore: index.revision,
          indexAfter: "",
          receipt: {
            canvasId: input.canvasId,
            deleted: false,
            metadata: snapshot.metadata,
          },
        });
      return this.settle(id, async () => {
        const stageRelative = "canvases/staging/" + hash(id),
          stage = applicationPath(this.root, stageRelative);
        await fs.mkdir(path.dirname(stage), { recursive: true });
        await fs.mkdir(stage, { recursive: false });
        await copyCanvasTree(base, stage, signal);
        if ((await canvasTree(base)).revision !== before.revision)
          fail("CANVAS_PROJECT_CONFLICT", "项目已变化，请刷新后重新确认");
        let fileCount: number;
        if (input.action === "draft") {
          for (const change of changes!) {
            signal.throwIfAborted();
            const target = applicationPath(
              stage,
              normalizeCanvasRelativePath(change.path)
            );
            const mode =
              change.before.content === null
                ? undefined
                : (await fs.stat(target)).mode & 0o777;
            await writeAtomic(target, change.after, mode);
          }
          fileCount =
            before.files.filter(
              (file) => file !== ".canvas.json" && !file.startsWith(".git/")
            ).length +
            changes!.filter((change) => change.before.content === null).length;
        } else {
          fileCount = await prepareCanvasCheckpoint(
            stage,
            input.action,
            input.message ?? "",
            signal
          );
        }
        const metadata = {
          ...snapshot.metadata,
          fileCount,
          ...(input.action !== "discard" ? { updatedAt: Date.now() } : {}),
        };
        await writeAtomic(
          applicationPath(stage, ".canvas.json"),
          JSON.stringify(metadata, null, 2)
        );
        const current = await this.index();
        if (current.error) fail("CANVAS_INDEX_INVALID", current.error);
        if (
          (await this.snapshot(input.canvasId, current)).revision !==
          snapshot.revision
        )
          fail("CANVAS_PROJECT_CONFLICT", "项目已变化，请刷新后重新确认");
        const plan: Plan = {
          canvasId: input.canvasId,
          name: metadata.name,
          kind: input.action,
          ...(input.action === "draft"
            ? {
                draft: {
                  canvasId: input.canvasId,
                  draftId: input.draftId,
                  expectedRevision: input.expectedRevision,
                },
              }
            : {}),
          indexBefore: current.revision,
          indexAfter: this.afterIndex(current, input.canvasId, metadata),
          swap: {
            project: "canvases/projects/" + input.canvasId,
            stage: stageRelative,
            backup: "canvases/recycle/" + hash(id) + "/" + input.canvasId,
            before: before.revision,
            after: (await canvasTree(stage)).revision,
          },
          restoreEntry: current.value.projects.find(
            (item) => item.id === input.canvasId
          ),
          receipt: { canvasId: input.canvasId, deleted: false, metadata },
        };
        this.prepared(id, plan);
        return this.publish(id, plan, signal);
      });
    });
  }
  private async recoveryPath(taskId: string): Promise<string | null> {
    const row = this.row(taskId);
    if (!row) return null;
    const plan = row.plan_json ? decode<Plan>(row.plan_json) : undefined;
    const candidates = [
      plan?.swap?.backup,
      plan?.swap?.stage,
      plan?.kind === "delete" ? plan.move?.to : undefined,
      plan?.move?.from?.startsWith("canvases/staging/")
        ? plan.move.from
        : undefined,
      "canvases/staging/" + hash(taskId),
      "canvases/backups/metadata-" + hash(taskId) + ".json",
      "canvases/backups/index-rebuild-" + hash(taskId) + ".json",
    ];
    for (const relative of candidates) {
      if (!relative) continue;
      const filename = applicationPath(this.root, relative);
      if (await present(filename)) return filename;
    }
    return null;
  }
  emptyTrash(operationIds: string[], signal: AbortSignal) {
    return this.run(async () => {
      let removed = 0;
      try {
        for (const id of new Set(operationIds)) {
          signal.throwIfAborted();
          const row = this.row(id);
          if (row?.status !== "deleted") continue;
          const canvasId = row.canvas_id;
          assertCanvasId(canvasId);
          // Derive the destination from the deletion identity; neither the caller nor archived plan paths select it.
          const recycle = applicationPath(this.root, "canvases/recycle");
          const slot = applicationPath(recycle, hash(id));
          for (const dir of [recycle, slot]) {
            const stat = await fs
              .lstat(dir)
              .catch((error: NodeJS.ErrnoException) => {
                if (error.code !== "ENOENT") throw error;
                return null;
              });
            if (stat && (!stat.isDirectory() || stat.isSymbolicLink()))
              fail("CANVAS_RECYCLE_CHANGED", "回收目录已变化，请检查保留文件");
          }
          await fs.rm(applicationPath(slot, canvasId), {
            recursive: true,
            force: true,
          });
          await fs.rmdir(slot).catch((error: NodeJS.ErrnoException) => {
            if (error.code !== "ENOENT" && error.code !== "ENOTEMPTY")
              throw error;
          });
          this.db!.prepare(
            "UPDATE canvas_project_operations SET status='purged' WHERE id=?"
          ).run(id);
          removed++;
        }
      } finally {
        this.notify();
      }
      return removed;
    });
  }
  recoveryLocation(taskId: string) {
    return this.run(() => this.recoveryPath(taskId));
  }
  private async recoveries(): Promise<CanvasProjectRecovery[]> {
    const results: CanvasProjectRecovery[] = [];
    for (const row of this.db!.prepare(
      "SELECT * FROM canvas_project_operations WHERE status IN ('deleted','interrupted','conflict','checkpoint') ORDER BY rowid DESC"
    ).all()) {
      let canRestore = false,
        revision: string | undefined;
      let message = "项目已移入恢复目录";
      if (row.plan_json) {
        const plan = decode<Plan>(row.plan_json);
        if (plan.swap)
          message =
            (
              {
                draft: "接受工作稿前",
                commit: "提交前",
                discard: "丢弃前",
                restore: "恢复前",
              } as Record<string, string>
            )[plan.kind] + "的完整项目已保留，恢复时也会保留当前项目";
        if (plan.swap) {
          try {
            const backup = applicationPath(this.root, plan.swap.backup),
              project = await this.project(plan.canvasId),
              index = await this.index();
            if (
              !index.error &&
              (await present(backup)) &&
              (await canvasTree(backup)).revision === plan.swap.before
            ) {
              const current = (await present(project))
                ? (await canvasTree(project)).revision
                : hash("missing");
              revision = hash(
                plan.swap.before +
                  current +
                  stableJson(
                    indexJson(
                      index.value.projects.find(
                        (item) => item.id === plan.canvasId
                      )
                    )
                  )
              );
              canRestore = true;
            }
          } catch {
            /* Preserve unreadable checkpoint recovery. */
          }
        }
        if (plan.kind === "delete" && plan.move) {
          try {
            if (await this.moveState(plan)) {
              const index = await this.index();
              if (!index.error) {
                revision = hash(
                  (await canvasTree(applicationPath(this.root, plan.move.to)))
                    .revision +
                    stableJson(
                      indexJson(
                        index.value.projects.find(
                          (item) => item.id === plan.canvasId
                        )
                      )
                    )
                );
                canRestore = true;
              }
            }
          } catch {
            /* The recovery remains visible when its files have changed. */
          }
        }
      }
      results.push({
        operationId: String(row.id),
        canvasId: String(row.canvas_id),
        name: String(row.name),
        status: row.status as CanvasProjectRecovery["status"],
        message: String(row.error ?? message),
        canRestore,
        canInspect: !!(await this.recoveryPath(String(row.id)).catch(
          () => null
        )),
        ...(revision ? { revision } : {}),
      });
    }
    return results;
  }
  restore(
    id: string,
    input: { operationId: string; expectedRevision: string },
    signal: AbortSignal
  ) {
    return this.run(async () => {
      const fingerprint = hash(stableJson(input)),
        old = this.existing(id, fingerprint);
      if (old) return old;
      const recovery = (await this.recoveries()).find(
        (item) => item.operationId === input.operationId
      );
      if (!recovery?.canRestore || recovery.revision !== input.expectedRevision)
        fail(
          "CANVAS_RECOVERY_CONFLICT",
          "恢复目录或项目索引已变化，请刷新后重新确认"
        );
      const original = decode<Plan>(this.row(input.operationId)!.plan_json),
        index = await this.index();
      if (index.error) fail("CANVAS_INDEX_INVALID", index.error);
      const target = await this.project(original.canvasId),
        sourceRelative = original.swap?.backup ?? original.move!.to;
      if (!original.swap && (await present(target)))
        fail("CANVAS_PROJECT_PRESENT", "同名项目目录已存在，请先处理后重试");
      const raw = await readCanvasBytes(
        applicationPath(this.root, sourceRelative + "/.canvas.json")
      );
      let metadata: CanvasMetadata | undefined;
      try {
        const value = raw.bytes ? parseCanvasJson(raw.bytes) : null;
        if (validMetadata(value, original.canvasId)) metadata = value;
      } catch {
        /* Preserve raw corrupt metadata. */
      }
      const entry =
        original.restoreEntry ?? (metadata ? toIndex(metadata) : undefined);
      const restoredIndex = JSON.stringify(
        {
          ...index.value,
          lastUpdated: Date.now(),
          projects: [
            ...index.value.projects.filter(
              (item) => item.id !== original.canvasId
            ),
            ...(entry ? [entry] : []),
          ],
        },
        null,
        2
      );
      const plan: Plan = {
        canvasId: original.canvasId,
        name: metadata?.name ?? original.name,
        kind: "restore",
        indexBefore: index.revision,
        indexAfter: restoredIndex,
        receipt: {
          canvasId: original.canvasId,
          deleted: false,
          ...(metadata ? { metadata } : {}),
        },
        restores: input.operationId,
        restoreEntry: index.value.projects.find(
          (item) => item.id === original.canvasId
        ),
      };
      const source = applicationPath(this.root, sourceRelative),
        revision = (await canvasTree(source)).revision;
      if (original.swap && (await present(target)))
        plan.swap = {
          project: original.swap.project,
          stage: sourceRelative,
          backup: "canvases/recycle/" + hash(id) + "/" + original.canvasId,
          before: (await canvasTree(target)).revision,
          after: revision,
        };
      else
        plan.move = {
          from: sourceRelative,
          to: "canvases/projects/" + original.canvasId,
          revision,
        };
      const current = (await this.recoveries()).find(
        (item) => item.operationId === input.operationId
      );
      if (!current?.canRestore || current.revision !== input.expectedRevision)
        fail(
          "CANVAS_RECOVERY_CONFLICT",
          "项目已变化，请刷新恢复记录后重新确认"
        );
      this.begin(id, fingerprint, original.canvasId, plan.name);
      this.prepared(id, plan);
      return this.settle(id, () => this.publish(id, plan, signal));
    });
  }
  rebuild(id: string, expectedRevision: string, signal: AbortSignal) {
    return this.run(async () => {
      const fingerprint = hash(expectedRevision),
        old = this.existing(id, fingerprint);
      if (old) return old;
      const catalog = await this.catalog();
      if (catalog.revision !== expectedRevision)
        fail("CANVAS_PROJECT_CONFLICT", "项目列表已变化，请扫描后重新确认");
      if (catalog.issues.some((issue) => !issue.startsWith("项目索引损坏")))
        fail(
          "CANVAS_PROJECT_UNREADABLE",
          "部分项目无法读取，请先检查后重建索引"
        );
      const index = await this.index();
      this.begin(id, fingerprint, "", "重建项目索引");
      return this.settle(id, async () => {
        await backupCanvasBytes(
          this.root,
          "index-rebuild-" + hash(id) + ".json",
          index.bytes
        );
        const plan: Plan = {
          canvasId: "",
          name: "重建项目索引",
          kind: "rebuild",
          indexBefore: index.revision,
          indexAfter: JSON.stringify(
            {
              ...index.value,
              lastUpdated: Date.now(),
              projects: catalog.projects
                .filter(
                  (item) =>
                    item.health === "healthy" || item.health === "unindexed"
                )
                .map((item) =>
                  toIndex(
                    item.metadata,
                    index.value.projects.find(
                      (entry) => entry.id === item.metadata.id
                    )
                  )
                ),
            },
            null,
            2
          ),
          receipt: { canvasId: "", deleted: false },
        };
        if ((await this.catalog()).revision !== expectedRevision)
          fail("CANVAS_PROJECT_CONFLICT", "项目列表已变化，请扫描后重新确认");
        this.prepared(id, plan);
        return this.publish(id, plan, signal);
      });
    });
  }
  async close() {
    this.closing = true;
    await this.ready?.catch(() => {});
    clearTimeout(this.timer);
    this.watcher?.close();
    this.db?.close();
    this.db = undefined;
  }
}
