// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import type { SessionDatabase } from "../chat/database";
import type {
  CanvasDraft,
  CanvasDraftChange,
  CanvasDraftDecision,
  CanvasDraftSummary,
  CanvasFileSnapshot,
} from "../../shared/canvas/files";
import type { CanvasFileNode } from "../../shared/canvas/types";
import { normalizeCanvasRelativePath } from "../../shared/canvas/paths";
import { canvasFailure as fail, canvasHash as hash } from "./project-files";

export interface CanvasDraftEdit {
  canvasId: string;
  path: string;
  owner: string;
  runId: string;
  expectedRevision?: string;
  rebaseRevision?: string;
}

function snapshot(id: string, change: CanvasDraftChange): CanvasFileSnapshot {
  return {
    canvasId: change.before.canvasId,
    path: change.path,
    content: change.after,
    revision: hash(
      JSON.stringify([
        id,
        change.path,
        change.before.revision,
        hash(change.after),
      ])
    ),
  };
}
function stale(): never {
  fail("CANVAS_DRAFT_STALE", "工作稿已更新或结束，请刷新后查看最新改动");
}
function decode(row: Record<string, unknown>): CanvasDraftChange {
  return {
    path: String(row.path),
    before: JSON.parse(String(row.before_json)),
    after: String(row.after_text),
  };
}

/** All calls run inside the shared CanvasFiles queue, including project swaps. */
export class CanvasDrafts {
  constructor(
    private db: SessionDatabase,
    private projectFile: (
      canvasId: string,
      path: string
    ) => Promise<CanvasFileSnapshot>,
    private projectRevision: (canvasId: string) => Promise<string>,
    private notify: () => void
  ) {}
  private header(canvasId: string, owner?: string) {
    const row = this.db
      .prepare("SELECT * FROM canvas_drafts WHERE canvas_id=?")
      .get(canvasId);
    if (!row) return;
    if (owner !== undefined && owner !== row.owner)
      fail(
        "CANVAS_DRAFT_BUSY",
        "其他对话分支正在修改此画布，请先在画布中处理已有工作稿"
      );
    return {
      canvasId,
      id: String(row.id),
      revision: String(row.revision),
      status: row.status as CanvasDraftSummary["status"],
    };
  }
  assertNoDraft(canvasId: string) {
    if (this.header(canvasId))
      fail("CANVAS_DRAFT_BUSY", "请先处理当前工作稿，再逐次审批画布改动");
  }
  private change(id: string, path: string) {
    const row = this.db
      .prepare("SELECT * FROM canvas_draft_changes WHERE draft_id=? AND path=?")
      .get(id, path);
    return row && decode(row);
  }
  async read(
    canvasId: string,
    relative: string,
    owner: string,
    project: boolean
  ) {
    const header = this.header(canvasId, owner);
    const path = normalizeCanvasRelativePath(relative);
    if (header && !project) {
      const change = this.change(header.id, path);
      if (change) return snapshot(header.id, change);
    }
    return this.projectFile(canvasId, path);
  }
  async current(
    canvasId: string,
    owner?: string,
    draftId?: string
  ): Promise<CanvasDraft | undefined> {
    const header = this.header(canvasId, owner);
    if (draftId !== undefined && header?.id !== draftId) stale();
    if (!header) return;
    const changes = this.db
      .prepare(
        "SELECT * FROM canvas_draft_changes WHERE draft_id=? ORDER BY path"
      )
      .all(header.id)
      .map(decode);
    const conflicts: string[] = [];
    for (const change of changes) {
      // A directory, binary replacement, or an occupied parent also blocks publication.
      const current = await this.projectFile(canvasId, change.path).catch(
        () => null
      );
      if (current?.revision !== change.before.revision)
        conflicts.push(change.path);
    }
    return {
      ...header,
      paths: changes.map((change) => change.path),
      conflicts,
      changes,
    };
  }
  async edit(
    input: CanvasDraftEdit,
    transform: (content: string | null) => string,
    signal: AbortSignal
  ) {
    const { canvasId, owner, runId, expectedRevision, rebaseRevision } = input;
    if (!owner.trim() || !runId.trim())
      fail("CANVAS_DRAFT_OWNER_REQUIRED", "请从当前对话重新发起画布编辑");
    const path = normalizeCanvasRelativePath(input.path);
    const header = this.header(canvasId, owner);
    const id = header?.id ?? randomUUID();
    const old = header && this.change(id, path);
    const disk = await this.projectFile(canvasId, path);
    const visible = old ? snapshot(id, old) : disk;
    if (expectedRevision !== undefined && expectedRevision !== visible.revision)
      fail("CANVAS_FILE_CONFLICT", "文件已变化，请重新读取工作稿后再编辑");
    if (
      !expectedRevision &&
      ((!old && disk.content !== null) || rebaseRevision !== undefined)
    )
      fail(
        "CANVAS_REVISION_REQUIRED",
        `缺少 expectedRevision。先用 read_canvas_file 读取文件，将返回的 revision 补入原请求的顶层参数：${JSON.stringify({ path, expectedRevision: "<revision>" })}。若无法取得版本，请停止并说明原因。`
      );
    if (
      rebaseRevision !== undefined &&
      (!old || rebaseRevision !== disk.revision)
    )
      fail(
        "CANVAS_FILE_CONFLICT",
        "原件已变化，请用 source=project 重新读取项目版本"
      );
    if (
      old &&
      old.before.revision !== disk.revision &&
      rebaseRevision === undefined
    )
      fail(
        "CANVAS_FILE_CONFLICT",
        "项目原件已变化。请对照工作稿和 source=project 原件，传入工作稿 expectedRevision 和原件 rebaseRevision，在最新原件上重新应用改动"
      );
    if (!old && header) {
      const key = path.toLowerCase();
      const paths = this.db
        .prepare("SELECT path FROM canvas_draft_changes WHERE draft_id=?")
        .all(id);
      for (const row of paths) {
        const other = String(row.path).toLowerCase();
        if (
          key === other ||
          key.startsWith(other + "/") ||
          other.startsWith(key + "/")
        )
          fail(
            "CANVAS_PATH_INVALID",
            "文件名与工作稿中的其他路径冲突，请换用其他名称"
          );
      }
    }
    const before = old && rebaseRevision === undefined ? old.before : disk;
    const after = transform(
      rebaseRevision === undefined ? visible.content : disk.content
    );
    if (Buffer.byteLength(after) > 16 * 1024 * 1024)
      fail("CANVAS_FILE_TOO_LARGE", "工作稿文件过大，请分拆后保存");
    const changed = after !== before.content;
    const file = changed ? snapshot(id, { path, before, after }) : disk;
    const revision = hash(randomUUID());
    const base =
      !header && changed ? await this.projectRevision(canvasId) : null;
    signal.throwIfAborted();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      if (base)
        this.db
          .prepare("INSERT INTO canvas_drafts VALUES(?,?,?,?,?,?,'editing')")
          .run(canvasId, id, owner, runId, base, revision);
      if (changed) {
        this.db
          .prepare(
            `INSERT INTO canvas_draft_changes VALUES(?,?,?,?)
          ON CONFLICT(draft_id,path) DO UPDATE SET before_json=excluded.before_json, after_text=excluded.after_text`
          )
          .run(id, path, JSON.stringify(before), after);
      } else {
        this.db
          .prepare(
            "DELETE FROM canvas_draft_changes WHERE draft_id=? AND path=?"
          )
          .run(id, path);
        this.db
          .prepare(
            "DELETE FROM canvas_drafts WHERE id=? AND NOT EXISTS (SELECT 1 FROM canvas_draft_changes WHERE draft_id=?)"
          )
          .run(id, id);
      }
      if (header && (old || changed))
        this.db
          .prepare(
            "UPDATE canvas_drafts SET revision=?,run_id=?,status='editing' WHERE id=?"
          )
          .run(revision, runId, id);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    this.notify();
    const active = this.header(canvasId);
    return {
      message: active
        ? "已更新工作稿。回复后自动显示画布审查卡，直接说明改动即可。"
        : "当前批次没有净改动",
      draftId: active?.id,
      file: { canvasId, path, revision: file.revision },
    };
  }
  async finish(owner: string, runId: string) {
    const summaries: CanvasDraftSummary[] = [];
    const rows = this.db
      .prepare(
        "SELECT canvas_id FROM canvas_drafts WHERE owner=? AND run_id=? AND status='editing'"
      )
      .all(owner, runId);
    for (const row of rows) {
      const draft = await this.current(String(row.canvas_id), owner);
      if (!draft) continue;
      const { changes: _, ...summary } = draft;
      this.db
        .prepare("UPDATE canvas_drafts SET status='ready' WHERE id=?")
        .run(draft.id);
      summaries.push({ ...summary, status: "ready" });
    }
    if (summaries.length) this.notify();
    return summaries;
  }
  private check(input: CanvasDraftDecision) {
    const draft = this.header(input.canvasId);
    if (
      !draft ||
      draft.id !== input.draftId ||
      draft.revision !== input.expectedRevision
    )
      stale();
    return draft;
  }
  async publication(input: CanvasDraftDecision) {
    if (this.check(input).status !== "ready")
      fail("CANVAS_DRAFT_EDITING", "请等待本轮编辑完成后再接受");
    const draft = await this.current(input.canvasId, undefined, input.draftId);
    if (!draft?.changes.length) stale();
    if (draft.conflicts.length)
      fail(
        "CANVAS_DRAFT_CONFLICT",
        "项目原件有变化，请先合并这些文件：" + draft.conflicts.join("、")
      );
    return draft.changes;
  }
  discard(input: CanvasDraftDecision) {
    this.check(input);
    this.close(input);
    return {
      canvasId: input.canvasId,
      draftId: input.draftId,
      discarded: true,
    };
  }
  close(input: CanvasDraftDecision) {
    this.db
      .prepare(
        "DELETE FROM canvas_drafts WHERE canvas_id=? AND id=? AND revision=?"
      )
      .run(input.canvasId, input.draftId, input.expectedRevision);
    this.notify();
  }
}

export function overlayDraft(
  files: CanvasFileNode[],
  preview: Record<string, string>,
  draft: CanvasDraft
): CanvasDraftSummary {
  const { changes, ...summary } = draft;
  for (const { path, after, before } of changes) {
    preview[path] = after;
    let nodes = files,
      prefix = "";
    for (const name of path.split("/")) {
      prefix += (prefix ? "/" : "") + name;
      let node = nodes.find((item) => item.name === name);
      const directory = prefix !== path;
      if (!node) {
        node = { name, path: prefix, isDirectory: directory, status: "new" };
        nodes.push(node);
      }
      node.isDirectory = directory;
      if (directory) nodes = node.children ??= [];
      else {
        delete node.children;
        node.status = before.content === null ? "new" : "modified";
        node.size = Buffer.byteLength(after);
      }
    }
  }
  return summary;
}
