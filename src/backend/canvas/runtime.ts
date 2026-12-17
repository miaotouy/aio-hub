// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { RUNTIME_SCHEMA, archivedCanvasDomain } from "./archive-database";
import {
  repositoryDomain,
  type RepositoryDomain,
} from "../repository-archive/domain";
import { prepareCanvasRuntimeRestore } from "./archive";
import fs from "node:fs/promises";
import { createHash } from "node:crypto";
import { applicationPath } from "../../background-runtime/host/application-files";
import { openSessionDatabase, type SessionDatabase } from "../chat/database";
import type { CanvasFiles } from "./files";
import type {
  CanvasPreviewSession,
  CanvasRuntimeError,
  CanvasRuntimeReport,
  CanvasRuntimeSnapshot,
} from "../../shared/canvas/runtime";
import { ToolRuntimeError } from "../tools/types";
const hash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
function fail(message: string): never {
  throw new ToolRuntimeError("CANVAS_RUNTIME_CONFLICT", message);
}
function token(value: string) {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(value)) fail("预览标识无效，请刷新预览");
  return value;
}
export class CanvasRuntime {
  private db?: SessionDatabase;
  private ready?: Promise<void>;
  private queue: Promise<unknown> = Promise.resolve();
  private closing = false;
  private archiveBarrier?: Promise<void>;
  constructor(
    private root: string,
    private files: CanvasFiles,
    private changed?: () => void
  ) {}
  archiveScope<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.queue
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
    this.queue = next;
    return next;
  }
  repositoryDomain(): RepositoryDomain {
    const live = repositoryDomain(
      this.root,
      "canvasRuntime",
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
      prepareCanvasRuntimeRestore
    );
    const dormant = archivedCanvasDomain(
      this.root,
      "canvasRuntime",
      RUNTIME_SCHEMA,
      prepareCanvasRuntimeRestore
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
    while (!this.ready && this.archiveBarrier) await this.archiveBarrier;
    if (this.closing) fail("预览记录服务正在退出，请稍后重试");
    await (this.ready ??= (async () => {
      await fs.mkdir(applicationPath(this.root, "backend"), {
        recursive: true,
      });
      this.db = await openSessionDatabase(
        applicationPath(this.root, "backend/canvas-runtime.sqlite")
      );
      this.db.exec(RUNTIME_SCHEMA);
      this.db.exec("UPDATE canvas_preview_sessions SET active=0");
    })());
  }
  private run<T>(operation: () => Promise<T> | T): Promise<T> {
    if (this.closing)
      return Promise.reject(
        new ToolRuntimeError("CANVAS_STOPPED", "预览记录服务正在退出")
      );
    const next = this.queue.then(async () => {
      await this.initialize();
      return operation();
    });
    this.queue = next.catch(() => {});
    return next;
  }
  private notify() {
    try {
      this.changed?.();
    } catch {
      /* Saved observations outlive their observers. */
    }
  }
  begin(input: {
    id: string;
    owner: string;
    generation: number;
    canvasId: string;
    revision: string;
  }) {
    return this.run(async (): Promise<CanvasPreviewSession> => {
      token(input.id);
      token(input.owner);
      if (!Number.isSafeInteger(input.generation) || input.generation < 1)
        fail("预览代次无效，请刷新预览");
      const previous = this.db!.prepare(
        "SELECT * FROM canvas_preview_sessions WHERE id=?"
      ).get(input.id);
      if (previous) {
        if (
          previous.owner !== input.owner ||
          previous.canvas_id !== input.canvasId ||
          previous.revision !== input.revision ||
          previous.generation !== input.generation ||
          !previous.active
        )
          fail("预览已更新，请刷新预览");
        return {
          id: input.id,
          canvasId: input.canvasId,
          revision: input.revision,
        };
      }
      const latest = this.db!.prepare(
        "SELECT MAX(generation) AS generation FROM canvas_preview_sessions WHERE owner=?"
      ).get(input.owner);
      if (
        latest?.generation != null &&
        Number(latest.generation) >= input.generation
      )
        fail("较新的预览已开始，请等待当前预览");
      if ((await this.files.state(input.canvasId)).revision !== input.revision)
        fail("项目已变化，请刷新预览");
      this.db!.exec("BEGIN IMMEDIATE");
      try {
        this.db!.prepare(
          "UPDATE canvas_preview_sessions SET active=0 WHERE owner=?"
        ).run(input.owner);
        this.db!.prepare(
          "INSERT INTO canvas_preview_sessions VALUES(?,?,?,?,?,1,?)"
        ).run(
          input.id,
          input.owner,
          input.generation,
          input.canvasId,
          input.revision,
          Date.now()
        );
        this.db!.exec(
          "DELETE FROM canvas_preview_sessions WHERE id NOT IN (SELECT id FROM canvas_preview_sessions ORDER BY created_at DESC,rowid DESC LIMIT 512); COMMIT;"
        );
      } catch (error) {
        this.db!.exec("ROLLBACK");
        throw error;
      }
      this.notify();
      return {
        id: input.id,
        canvasId: input.canvasId,
        revision: input.revision,
      };
    });
  }
  report(sessionId: string, eventId: string, value: CanvasRuntimeReport) {
    return this.run(async () => {
      token(sessionId);
      token(eventId);
      const session = this.db!.prepare(
        "SELECT * FROM canvas_preview_sessions WHERE id=?"
      ).get(sessionId);
      if (!session?.active) fail("预览已结束，请刷新预览");
      if (
        (await this.files.state(String(session.canvas_id))).revision !==
        session.revision
      )
        fail("项目已变化，请刷新预览");
      if (
        !value ||
        !["error", "warn", "info"].includes(value.level) ||
        typeof value.message !== "string" ||
        !value.message.trim()
      )
        fail("预览错误格式无效，请刷新预览");
      const line = (v: unknown) =>
        typeof v === "number" && Number.isSafeInteger(v) && v >= 0
          ? v
          : undefined;
      const text = (v: unknown, limit: number) =>
        typeof v === "string" ? v.slice(0, limit) : undefined;
      const payload = {
        level: value.level,
        message: value.message.slice(0, 8000),
        filename: text(value.filename, 8000),
        lineno: line(value.lineno),
        colno: line(value.colno),
        stack: text(value.stack, 16000),
      };
      const fingerprint = hash(payload),
        id = sessionId + ":" + eventId;
      const old = this.db!.prepare(
        "SELECT fingerprint FROM canvas_runtime_events WHERE id=?"
      ).get(id);
      if (old && old.fingerprint !== fingerprint)
        fail("同一次预览错误内容已变化，请刷新预览");
      if (old) return { accepted: true };
      this.db!.exec("BEGIN IMMEDIATE");
      try {
        this.db!.prepare("INSERT INTO canvas_runtime_events VALUES(?,?,?)").run(
          id,
          sessionId,
          fingerprint
        );
        this.db!.prepare(
          "INSERT OR IGNORE INTO canvas_runtime_errors(id,session_id,fingerprint,payload,created_at) VALUES(?,?,?,?,?)"
        ).run(id, sessionId, fingerprint, JSON.stringify(payload), Date.now());
        this.db!.prepare(
          "DELETE FROM canvas_runtime_errors WHERE session_id IN (SELECT id FROM canvas_preview_sessions WHERE canvas_id=?) AND id NOT IN (SELECT e.id FROM canvas_runtime_errors e JOIN canvas_preview_sessions s ON e.session_id=s.id WHERE s.canvas_id=? ORDER BY e.created_at DESC,e.rowid DESC LIMIT 100)"
        ).run(String(session.canvas_id), String(session.canvas_id));
        this.db!.exec(
          "DELETE FROM canvas_runtime_events WHERE rowid NOT IN (SELECT rowid FROM canvas_runtime_events ORDER BY rowid DESC LIMIT 4000); DELETE FROM canvas_runtime_errors WHERE id NOT IN (SELECT id FROM canvas_runtime_errors ORDER BY created_at DESC,rowid DESC LIMIT 2000); COMMIT;"
        );
      } catch (error) {
        this.db!.exec("ROLLBACK");
        throw error;
      }
      this.notify();
      return { accepted: true };
    });
  }
  private async snapshot(
    canvasId: string,
    expected?: string,
    owner?: string
  ): Promise<CanvasRuntimeSnapshot> {
    const revision = (await this.files.state(canvasId, "draft", owner))
      .revision;
    if (expected && revision !== expected)
      fail("项目已变化，请重新读取画布上下文");
    const errors = this.db!.prepare(
      "SELECT e.*,s.canvas_id,s.revision,s.active FROM canvas_runtime_errors e JOIN canvas_preview_sessions s ON e.session_id=s.id WHERE s.canvas_id=? AND e.cleared=0 ORDER BY e.created_at DESC,e.rowid DESC LIMIT 100"
    )
      .all(canvasId)
      // The user can inspect prior sessions. A branch only receives diagnostics for its visible version.
      .filter((row) => owner === undefined || row.revision === revision)
      .map((row): CanvasRuntimeError => ({
        ...JSON.parse(String(row.payload)),
        id: String(row.id),
        canvasId,
        sessionId: String(row.session_id),
        timestamp: Number(row.created_at),
        stale: !row.active || row.revision !== revision,
      }));
    const seen = new Set<string>();
    const unique = errors.filter((error) => {
      const key = hash([
        error.level,
        error.message,
        error.filename,
        error.lineno,
        error.colno,
        error.stack,
        error.stale,
      ]);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    return { errors: unique, revision: hash(unique) };
  }
  read(canvasId: string, expected?: string, owner?: string) {
    return this.run(() => this.snapshot(canvasId, expected, owner));
  }
  clear(canvasId: string, expected: string) {
    return this.run(async () => {
      if ((await this.snapshot(canvasId)).revision !== expected)
        fail("出现了新的预览错误，请查看后重新清空");
      this.db!.prepare(
        "UPDATE canvas_runtime_errors SET cleared=1 WHERE session_id IN (SELECT id FROM canvas_preview_sessions WHERE canvas_id=?)"
      ).run(canvasId);
      this.notify();
      return { cleared: true };
    });
  }
  async close() {
    await this.queue.catch(() => {});
    this.closing = true;
    this.db?.close();
    this.db = undefined;
  }
}
