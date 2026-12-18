// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { CanvasDrafts, overlayDraft, type CanvasDraftEdit } from "./drafts";
import { canvasTree } from "./project-files";
import { FILES_SCHEMA, archivedCanvasDomain } from "./archive-database";
import {
  repositoryDomain,
  type RepositoryDomain,
} from "../repository-archive/domain";
import { prepareCanvasFileRestore } from "./archive";
import fs from "node:fs/promises";
import { watch, type FSWatcher } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import {
  containedApplicationPath,
  applicationPath,
  writeAtomic,
} from "../../background-runtime/host/application-files";
import { openSessionDatabase, type SessionDatabase } from "../chat/database";
import {
  normalizeCanvasRelativePath,
  assertCanvasId,
} from "../../shared/canvas/paths";
import type {
  CanvasDraftDecision,
  CanvasDraftSummary,
  CanvasCandidate,
  CanvasCandidateStatus,
  CanvasFileSnapshot,
  CanvasFileReceipt,
  CanvasFileState,
} from "../../shared/canvas/files";
import type { CanvasFileNode } from "../../shared/canvas/types";
import type { CanvasMetadata } from "../../shared/canvas/metadata";
import { ToolRuntimeError, ToolRecoveryError } from "../tools/types";
import { createModuleLogger } from "../logging";
const logger = createModuleLogger("backend/canvas/files");
const MAX_FILE = 16 * 1024 * 1024,
  MAX_FILES = 10000;
const hash = (value: string | Uint8Array) =>
  createHash("sha256").update(value).digest("hex");
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const json = <T>(value: unknown): T => JSON.parse(String(value)) as T;
function fail(code: string, message: string): never {
  throw new ToolRuntimeError(code, message);
}
export class CanvasFiles {
  private db?: SessionDatabase;
  private drafts!: CanvasDrafts;
  private ready?: Promise<void>;
  private writes: Promise<unknown> = Promise.resolve();
  private closing = false;
  private archiveBarrier?: Promise<void>;
  private watcher?: FSWatcher;
  private timer?: ReturnType<typeof setTimeout>;
  constructor(
    private root: string,
    private changed?: () => void
  ) {}
  private notify() {
    try {
      this.changed?.();
    } catch {
      /* Projection observers never reject a saved edit. */
    }
  }
  async initialize() {
    while (!this.ready && this.archiveBarrier) await this.archiveBarrier;
    if (this.closing) fail("CANVAS_STOPPED", "画布服务正在退出");
    await (this.ready ??= (async () => {
      await fs.mkdir(applicationPath(this.root, "backend"), {
        recursive: true,
      });
      this.db = await openSessionDatabase(
        applicationPath(this.root, "backend/canvas-files.sqlite")
      );
      this.db.exec(FILES_SCHEMA);
      this.drafts = new CanvasDrafts(
        this.db,
        (id, relative) => this.readFile(id, relative),
        async (id) => (await canvasTree(this.projectPath(id))).revision,
        () => this.notify()
      );
      await this.recoverPrepared();
      this.db
        .prepare(
          "UPDATE canvas_candidates SET status='interrupted',error=? WHERE status='pending'"
        )
        .run("写入审批已中断，候选内容已保留，请重新确认后恢复");
      const projects = applicationPath(this.root, "canvases/projects");
      await fs.mkdir(projects, { recursive: true });
      try {
        this.watcher = watch(
          projects,
          { recursive: true },
          (_type, filename) => {
            const name = String(filename ?? "").replace(/\\/g, "/");
            if (
              name
                .split("/")
                .some((part) =>
                  [".git", ".canvas.json"].includes(part.toLowerCase())
                ) ||
              name.endsWith(".tmp")
            )
              return;
            clearTimeout(this.timer);
            this.timer = setTimeout(() => this.notify(), 100);
          }
        );
        this.watcher.on("error", (error) => {
          logger.warn("画布文件监听已停止，可刷新状态重试", error);
          this.watcher?.close();
          this.watcher = undefined;
          this.notify();
        });
      } catch (error) {
        logger.warn("画布文件监听启动失败，可手动刷新状态", error);
      }
    })());
  }
  archiveScope<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.writes
      .catch(() => {})
      .then(async () => {
        let release!: () => void;
        this.archiveBarrier = new Promise<void>((resolve) => {
          release = resolve;
        });
        try {
          return await operation();
        } finally {
          this.archiveBarrier = undefined;
          release();
        }
      });
    this.writes = next;
    return next;
  }
  repositoryDomain(): RepositoryDomain {
    const live = repositoryDomain(
      this.root,
      "canvasFiles",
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
      prepareCanvasFileRestore
    );
    const dormant = archivedCanvasDomain(
      this.root,
      "canvasFiles",
      FILES_SCHEMA,
      prepareCanvasFileRestore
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
  exclusive<T>(operation: () => Promise<T>): Promise<T> {
    return this.serial(operation);
  }
  private async serial<T>(operation: () => Promise<T>): Promise<T> {
    await this.initialize();
    if (this.closing) fail("CANVAS_STOPPED", "画布服务正在退出");
    const next = this.writes.catch(() => {}).then(operation);
    this.writes = next;
    return next;
  }
  private projectPath(id: string) {
    try {
      assertCanvasId(id);
    } catch {
      fail("CANVAS_INVALID", "画布标识无效，请重新选择项目");
    }
    return applicationPath(this.root, `canvases/projects/${id}`);
  }
  private filePath(id: string, relative: string) {
    try {
      assertCanvasId(id);
      relative = normalizeCanvasRelativePath(relative);
    } catch {
      fail(
        "CANVAS_PATH_INVALID",
        "文件路径越出画布或使用了保留名称，请重新选择文件"
      );
    }
    return containedApplicationPath(
      applicationPath(this.root, `canvases/projects/${id}`),
      relative
    );
  }
  private async boundedRead(filename: string, max = MAX_FILE) {
    const handle = await fs.open(filename, "r");
    try {
      const stat = await handle.stat({ bigint: true });
      if (!stat.isFile() || stat.size > BigInt(max))
        fail("CANVAS_FILE_INVALID", "文件过大或类型不支持，请选择文本文件");
      const bytes = Buffer.alloc(Number(stat.size) + 1);
      let size = 0;
      while (size < bytes.length) {
        const read = await handle.read(bytes, size, bytes.length - size, null);
        if (!read.bytesRead) break;
        size += read.bytesRead;
      }
      const after = await handle.stat({ bigint: true });
      if (
        size !== Number(stat.size) ||
        stat.mtimeNs !== after.mtimeNs ||
        stat.ctimeNs !== after.ctimeNs
      )
        fail("CANVAS_FILE_CONFLICT", "文件在读取期间发生变化，请重新加载");
      const raw = bytes.subarray(0, size);
      let content: string;
      try {
        content = new TextDecoder("utf-8", {
          fatal: true,
          ignoreBOM: true,
        }).decode(raw);
      } catch {
        fail(
          "CANVAS_ENCODING_INVALID",
          "文件需要 UTF-8 编码，请用外部编辑器转换后重新加载"
        );
      }
      return {
        content,
        revision: hash(
          JSON.stringify([
            hash(raw),
            String(stat.ino),
            String(stat.dev),
            String(stat.mtimeNs),
            String(stat.ctimeNs),
          ])
        ),
        mode: Number(stat.mode) & 0o777,
      };
    } finally {
      await handle.close();
    }
  }
  private async metadata(id: string): Promise<CanvasMetadata> {
    await this.projectPath(id);
    const target = applicationPath(
      this.root,
      `canvases/projects/${id}/.canvas.json`
    );
    let value: unknown;
    try {
      value = JSON.parse(
        (await this.boundedRead(target, 1024 * 1024)).content.replace(
          /^\uFEFF/,
          ""
        )
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT")
        fail("CANVAS_MISSING", "画布项目或元数据已丢失，请在工作台检查项目");
      throw error;
    }
    if (
      !object(value) ||
      value.id !== id ||
      typeof value.name !== "string" ||
      typeof value.entryFile !== "string"
    )
      fail(
        "CANVAS_METADATA_INVALID",
        "画布元数据损坏，原文件已保留，请修复项目后重试"
      );
    return value as unknown as CanvasMetadata;
  }
  private async readFile(
    id: string,
    relative: string
  ): Promise<CanvasFileSnapshot> {
    await this.metadata(id);
    relative = normalizeCanvasRelativePath(relative);
    const target = await this.filePath(id, relative);
    let value;
    try {
      value = await this.boundedRead(target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    await this.filePath(id, relative);
    return {
      canvasId: id,
      path: relative,
      content: value?.content ?? null,
      revision: value?.revision ?? hash("missing"),
    };
  }
  read(id: string, relative: string) {
    return this.serial(() => this.readFile(id, relative));
  }
  readForAgent(id: string, relative: string, owner: string, project = false) {
    return this.serial(() => this.drafts.read(id, relative, owner, project));
  }
  readDraft(id: string, draftId: string) {
    return this.serial(
      async () => (await this.drafts.current(id, undefined, draftId))!
    );
  }
  editDraft(
    input: CanvasDraftEdit,
    transform: (content: string | null) => string,
    signal: AbortSignal
  ) {
    return this.serial(async () => {
      await this.recoverPrepared();
      if (this.candidates(input.canvasId).length)
        fail("CANVAS_APPROVAL_PENDING", "请先处理正在审批的画布改动");
      return this.drafts.edit(input, transform, signal);
    });
  }
  finishDrafts(owner: string, runId: string): Promise<CanvasDraftSummary[]> {
    return this.serial(() => this.drafts.finish(owner, runId));
  }
  discardDraft(input: CanvasDraftDecision) {
    return this.serial(async () => this.drafts.discard(input));
  }
  /** CanvasProjects already holds exclusive() throughout preparation and publication. */
  draftForPublication(input: CanvasDraftDecision) {
    return this.drafts.publication(input);
  }
  confirmPublication(input: CanvasDraftDecision) {
    this.drafts.close(input);
  }
  private candidates(id: string): CanvasCandidate[] {
    return this.db!.prepare(
      "SELECT * FROM canvas_candidates WHERE canvas_id=? AND status='pending' ORDER BY created_at,id"
    )
      .all(id)
      .map((row) => this.fromRow(row));
  }
  private fromRow(row: Record<string, unknown>): CanvasCandidate {
    return {
      id: String(row.id),
      taskId: String(row.task_id),
      canvasId: String(row.canvas_id),
      path: String(row.path),
      before: json<CanvasFileSnapshot>(row.before_json),
      after: String(row.after_text),
      createdAt: Number(row.created_at),
      status: row.status as CanvasCandidateStatus,
      ...(row.error ? { error: String(row.error) } : {}),
    };
  }
  private getCandidate(id: string): CanvasCandidate {
    const row = this.db!.prepare(
      "SELECT * FROM canvas_candidates WHERE id=?"
    ).get(id);
    if (!row)
      fail("CANVAS_CANDIDATE_MISSING", "候选改动已丢失，请重新发起编辑");
    return this.fromRow(row);
  }
  candidate(id: string) {
    return this.serial(async () => structuredClone(this.getCandidate(id)));
  }
  async prepare(
    input: {
      id: string;
      taskId: string;
      canvasId: string;
      path: string;
      expectedRevision?: string;
      restoredFrom?: string;
      stepApproval?: boolean;
      fingerprint: string;
    },
    transform: (content: string | null) => string
  ) {
    return this.serial(async () => {
      await this.recoverPrepared();
      const prior = this.db!.prepare(
        "SELECT fingerprint FROM canvas_candidates WHERE id=?"
      ).get(input.id);
      if (prior) {
        if (prior.fingerprint !== input.fingerprint)
          fail(
            "CANVAS_OPERATION_CONFLICT",
            "该编辑操作已用于其他内容，请重新加载后重试"
          );
        return this.getCandidate(input.id);
      }
      if (input.stepApproval) this.drafts.assertNoDraft(input.canvasId);
      const before = await this.readFile(input.canvasId, input.path);
      if (
        input.expectedRevision !== undefined &&
        input.expectedRevision !== before.revision
      )
        fail(
          "CANVAS_FILE_CONFLICT",
          "文件已有其他修改，当前编辑已保留，请重新加载并确认差异"
        );
      const after = transform(before.content);
      if (typeof after !== "string" || Buffer.byteLength(after) > MAX_FILE)
        fail("CANVAS_FILE_TOO_LARGE", "候选文件过大，请分拆后保存");
      this.db!.prepare(
        "INSERT INTO canvas_candidates VALUES(?,?,?,?,?,?,?,?,?,NULL,?)"
      ).run(
        input.id,
        input.taskId,
        input.canvasId,
        before.path,
        input.fingerprint,
        "pending",
        JSON.stringify(before),
        after,
        Date.now(),
        input.restoredFrom ?? null
      );
      this.notify();
      return this.getCandidate(input.id);
    });
  }
  settle(id: string, status: CanvasCandidateStatus, error?: string) {
    return this.serial(async () => {
      this.db!.prepare(
        "UPDATE canvas_candidates SET status=?,error=? WHERE id=? AND status='pending'"
      ).run(status, error ?? null, id);
      this.notify();
    });
  }
  apply(id: string, signal: AbortSignal): Promise<CanvasFileReceipt> {
    return this.serial(async () => {
      const candidate = this.getCandidate(id);
      const prior = this.db!.prepare(
        "SELECT status,receipt_json FROM canvas_file_operations WHERE id=?"
      ).get(id);
      if (prior?.status === "applied")
        return json<CanvasFileReceipt>(prior.receipt_json);
      if (candidate.status !== "pending")
        fail(
          "CANVAS_CANDIDATE_CLOSED",
          "此候选已结束，请检查恢复列表或重新发起编辑"
        );
      signal.throwIfAborted();
      const current = await this.readFile(candidate.canvasId, candidate.path);
      if (current.revision !== candidate.before.revision) {
        this.db!.prepare(
          "UPDATE canvas_candidates SET status='conflict',error=? WHERE id=?"
        ).run("审批期间文件已变化，请重新确认差异", id);
        this.notify();
        fail(
          "CANVAS_FILE_CONFLICT",
          "审批期间文件已变化，候选改动已保留，请重新确认差异"
        );
      }
      const record = this.db!.prepare(
        "SELECT fingerprint FROM canvas_candidates WHERE id=?"
      ).get(id)!;
      this.db!.prepare(
        "INSERT INTO canvas_file_operations VALUES(?,?,'prepared',NULL)"
      ).run(id, String(record.fingerprint));
      let published = false;
      try {
        signal.throwIfAborted();
        const target = await this.filePath(candidate.canvasId, candidate.path);
        await fs.mkdir(path.dirname(target), { recursive: true });
        await this.filePath(candidate.canvasId, candidate.path);
        // Keep the compare immediately before the one physical publication.
        if (
          (await this.readFile(candidate.canvasId, candidate.path)).revision !==
          candidate.before.revision
        )
          fail("CANVAS_FILE_CONFLICT", "文件已有其他修改，请重新确认差异");
        signal.throwIfAborted();
        published = true;
        const mode =
          current.content === null
            ? 0o600
            : (await this.boundedRead(target)).mode;
        await writeAtomic(target, candidate.after, mode);
        await this.filePath(candidate.canvasId, candidate.path);
        const saved = await this.readFile(candidate.canvasId, candidate.path);
        if (saved.content !== candidate.after)
          fail("CANVAS_FILE_CONFLICT", "保存后文件又被修改，请重新加载检查");
        const receipt = this.receipt(id, saved);
        this.accept(id, receipt);
        this.notify();
        return receipt;
      } catch (error) {
        // A failed rename/confirmation may already have published the file. Keep
        // the journal prepared once publication was attempted; recovery classifies it.
        if (!published) {
          this.db!.prepare(
            "UPDATE canvas_file_operations SET status='interrupted' WHERE id=?"
          ).run(id);
          this.db!.prepare(
            "UPDATE canvas_candidates SET status=?,error=? WHERE id=?"
          ).run(
            signal.aborted ? "cancelled" : "conflict",
            error instanceof Error ? error.message : "写入失败，候选内容已保留",
            id
          );
          this.notify();
          throw error;
        }
        this.notify();
        throw new ToolRecoveryError(
          "CANVAS_RECOVERY_REQUIRED",
          "文件写入后的确认未完成，候选与原内容已保留，请在画布中检查恢复状态"
        );
      }
    });
  }
  private receipt(id: string, file: CanvasFileSnapshot): CanvasFileReceipt {
    return {
      candidateId: id,
      file: {
        canvasId: file.canvasId,
        path: file.path,
        revision: file.revision,
      },
    };
  }
  private accept(id: string, receipt: CanvasFileReceipt) {
    this.db!.exec("BEGIN IMMEDIATE");
    try {
      this.db!.prepare(
        "UPDATE canvas_file_operations SET status='applied',receipt_json=? WHERE id=?"
      ).run(JSON.stringify(receipt), id);
      this.db!.prepare(
        "UPDATE canvas_candidates SET status='applied',error=NULL WHERE id=?"
      ).run(id);
      const source = this.db!.prepare(
        "SELECT restored_from FROM canvas_candidates WHERE id=?"
      ).get(id)?.restored_from;
      if (source)
        this.db!.prepare(
          "UPDATE canvas_candidates SET status='restored',error=NULL WHERE id=?"
        ).run(String(source));
      this.db!.exec("COMMIT");
    } catch (error) {
      this.db!.exec("ROLLBACK");
      throw error;
    }
  }
  /** A restart classifies physical publication; it never replays an unconfirmed write. */
  private async recoverPrepared() {
    for (const row of this.db!.prepare(
      "SELECT id FROM canvas_file_operations WHERE status='prepared'"
    ).all()) {
      const id = String(row.id),
        candidate = this.getCandidate(id);
      let current: CanvasFileSnapshot;
      try {
        current = await this.readFile(candidate.canvasId, candidate.path);
      } catch (error) {
        this.db!.prepare(
          "UPDATE canvas_candidates SET status='conflict',error=? WHERE id=?"
        ).run(
          error instanceof Error ? error.message : "文件读取失败，请检查项目",
          id
        );
        continue;
      }
      if (
        current.content === candidate.after &&
        current.revision !== candidate.before.revision
      )
        this.accept(id, this.receipt(id, current));
      else {
        const unchanged = current.revision === candidate.before.revision;
        this.db!.exec("BEGIN IMMEDIATE");
        try {
          this.db!.prepare(
            "UPDATE canvas_file_operations SET status='interrupted' WHERE id=?"
          ).run(id);
          this.db!.prepare(
            "UPDATE canvas_candidates SET status=?,error=? WHERE id=?"
          ).run(
            unchanged ? "interrupted" : "conflict",
            unchanged
              ? "写入已中断，候选内容已保留"
              : "文件存在其他修改，请对照候选内容恢复",
            id
          );
          this.db!.exec("COMMIT");
        } catch (error) {
          this.db!.exec("ROLLBACK");
          throw error;
        }
      }
    }
  }
  previewState(id: string, owner: string) {
    return this.state(id, "draft", owner || "");
  }
  state(
    id: string,
    source: "draft" | "project" = "draft",
    owner?: string
  ): Promise<CanvasFileState> {
    return this.serial(async () => {
      await this.recoverPrepared();
      const draft =
        source === "draft" ? await this.drafts.current(id, owner) : undefined;
      const metadata = await this.metadata(id),
        base = await this.projectPath(id);
      let count = 0;
      const versions: unknown[] = [];
      const walk = async (
        dir: string,
        prefix = "",
        depth = 0
      ): Promise<CanvasFileNode[]> => {
        if (depth > 40)
          fail("CANVAS_TREE_TOO_DEEP", "项目目录层级过深，请缩小目录结构");
        const result: CanvasFileNode[] = [];
        for (const entry of (
          await fs.readdir(dir, { withFileTypes: true })
        ).sort((a, b) => a.name.localeCompare(b.name))) {
          if (
            entry.name === ".git" ||
            entry.name === ".canvas.json" ||
            entry.name.endsWith(".tmp")
          )
            continue;
          if (++count > MAX_FILES)
            fail("CANVAS_TREE_TOO_LARGE", "项目文件过多，请拆分项目后重试");
          const relative = prefix + entry.name;
          const target = await this.filePath(id, relative),
            stat = await fs.lstat(target, { bigint: true });
          versions.push([
            relative,
            String(stat.ino),
            String(stat.dev),
            String(stat.size),
            String(stat.mtimeNs),
            String(stat.ctimeNs),
          ]);
          if (stat.isSymbolicLink() || (!stat.isFile() && !stat.isDirectory()))
            fail("CANVAS_PATH_INVALID", "项目包含链接或特殊文件，请移除后重试");
          result.push({
            name: entry.name,
            path: relative,
            isDirectory: stat.isDirectory(),
            size: Number(stat.size),
            status: "clean",
            ...(stat.isDirectory()
              ? { children: await walk(target, relative + "/", depth + 1) }
              : {}),
          });
        }
        return result;
      };
      const files = await walk(base),
        candidates = source === "project" || draft ? [] : this.candidates(id);
      const summaries = this.db!.prepare(
        "SELECT id,task_id,canvas_id,path,created_at,status,error FROM canvas_candidates WHERE canvas_id=? AND status NOT IN ('applied','restored') ORDER BY created_at DESC,id DESC"
      )
        .all(id)
        .map((row) => ({
          id: String(row.id),
          taskId: String(row.task_id),
          canvasId: String(row.canvas_id),
          path: String(row.path),
          createdAt: Number(row.created_at),
          status: row.status as CanvasCandidateStatus,
          ...(row.error ? { error: String(row.error) } : {}),
        }));
      const preview: Record<string, string> = Object.create(null);
      for (const candidate of candidates.filter(
        (item) => item.status === "pending"
      )) {
        if (
          (await this.readFile(id, candidate.path)).revision ===
          candidate.before.revision
        )
          preview[candidate.path] = candidate.after;
      }
      const summary = draft && overlayDraft(files, preview, draft);
      return {
        ...(summary
          ? {
              draft: summary,
              projectRevision: hash(JSON.stringify([metadata, versions])),
            }
          : {}),
        revision: hash(
          JSON.stringify([
            metadata,
            versions,
            preview,
            summaries,
            summary?.revision,
          ])
        ),
        metadata,
        files,
        candidates: summaries,
        preview,
      };
    });
  }
  async close() {
    this.closing = true;
    clearTimeout(this.timer);
    this.watcher?.close();
    await this.ready?.catch(() => {});
    this.watcher?.close();
    await this.writes.catch(() => {});
    this.db?.close();
    this.db = undefined;
  }
}
