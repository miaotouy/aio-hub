// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { repositoryDomain } from "../repository-archive/domain";
import { prepareWorldbookRestore } from "./archive";
import fs from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import {
  applicationDomainPath,
  applicationPath,
} from "../../background-runtime/host/application-files";
import { openSessionDatabase, type SessionDatabase } from "../chat/database";
import { assertJson } from "../tools/types";
import { isEntityId } from "../../shared/runtime/entity-id";
import { stableJson } from "../../shared/runtime/json";
import type { JsonValue } from "../../shared/runtime/tools";
import type {
  STWorldbook,
  WorldbookMetadata,
} from "../../shared/worldbook/types";
import type {
  WorldbookSnapshot,
  WorldbooksSnapshot,
  WorldbooksWrite,
  WorldbooksReceipt,
} from "../../shared/runtime/worldbooks";
const DATABASE = "backend/worldbooks.sqlite",
  MAX_FILE = 32 * 1024 * 1024;
const SCHEMA = `
CREATE TABLE IF NOT EXISTS worldbook_state(id INTEGER PRIMARY KEY CHECK(id=1),version INTEGER NOT NULL,revision TEXT NOT NULL,index_json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS worldbooks(id TEXT PRIMARY KEY,ordinal INTEGER NOT NULL,revision TEXT NOT NULL,metadata_json TEXT NOT NULL,content_json TEXT);
CREATE TABLE IF NOT EXISTS worldbook_operations(id TEXT PRIMARY KEY,fingerprint TEXT NOT NULL,receipt_json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS worldbook_imports(id TEXT PRIMARY KEY,fingerprint TEXT NOT NULL,receipt_json TEXT NOT NULL);
`;
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const digest = (value: unknown) =>
  createHash("sha256")
    .update(stableJson(value as JsonValue))
    .digest("hex");
export class WorldbooksError extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message);
  }
}
function fail(code: string, message: string): never {
  throw new WorldbooksError(code, message);
}
function book(value: unknown): STWorldbook {
  assertJson(value);
  if (
    !object(value) ||
    !object(value.entries) ||
    (value.metadata !== undefined && !object(value.metadata))
  )
    fail("WORLDBOOK_INVALID", "世界书需要有效的条目对象，请检查文件");
  for (const [key, entry] of Object.entries(value.entries)) {
    if (
      !object(entry) ||
      !Number.isSafeInteger(entry.uid) ||
      String(entry.uid) !== key ||
      typeof entry.content !== "string" ||
      [entry.key, entry.keysecondary].some(
        (keys) =>
          keys !== undefined &&
          (!Array.isArray(keys) ||
            keys.some((word) => typeof word !== "string"))
      )
    )
      fail("WORLDBOOK_INVALID", "世界书条目标识、内容或关键词无效，请检查文件");
  }
  return value as unknown as STWorldbook;
}
function validate(value: unknown): WorldbooksWrite {
  assertJson(value);
  if (
    !object(value) ||
    !isEntityId(value.operationId) ||
    !Array.isArray(value.changes) ||
    !value.changes.length
  )
    fail("WORLDBOOK_INVALID", "请提供有效的世界书保存操作");
  const ids = new Set<string>();
  for (const change of value.changes) {
    if (
      !object(change) ||
      !isEntityId(change.id) ||
      ids.has(change.id) ||
      !(
        change.expectedRevision === null || isEntityId(change.expectedRevision)
      ) ||
      (change.delete !== undefined && typeof change.delete !== "boolean") ||
      Object.keys(change).some(
        (key) =>
          !["id", "expectedRevision", "metadata", "content", "delete"].includes(
            key
          )
      )
    )
      fail("WORLDBOOK_INVALID", "世界书目标或编辑版本无效，请重新加载");
    ids.add(change.id);
    if (change.delete) {
      if (
        change.expectedRevision === null ||
        change.content !== undefined ||
        change.metadata !== undefined
      )
        fail("WORLDBOOK_INVALID", "删除世界书需要当前版本");
    } else {
      if (change.content !== undefined) book(change.content);
      if (
        change.metadata !== undefined &&
        (!object(change.metadata) ||
          Object.keys(change.metadata).some(
            (key) => !["name", "description", "tags"].includes(key)
          ) ||
          (change.metadata.name !== undefined &&
            (typeof change.metadata.name !== "string" ||
              !change.metadata.name.trim())) ||
          (change.metadata.description !== undefined &&
            typeof change.metadata.description !== "string") ||
          (change.metadata.tags !== undefined &&
            (!Array.isArray(change.metadata.tags) ||
              change.metadata.tags.some((tag) => typeof tag !== "string"))))
      )
        fail("WORLDBOOK_INVALID", "世界书名称、说明或标签无效");
      if (
        change.expectedRevision === null &&
        (!change.content ||
          !object(change.metadata) ||
          typeof change.metadata.name !== "string")
      )
        fail("WORLDBOOK_INVALID", "创建世界书需要名称和完整内容");
      if (change.content === undefined && change.metadata === undefined)
        fail("WORLDBOOK_INVALID", "请提供需要保存的世界书内容");
    }
  }
  return structuredClone(value) as unknown as WorldbooksWrite;
}
/** One transaction owns contents, catalogue metadata, revisions and accepted operation receipts. */
export class WorldbooksRepository {
  private opening?: Promise<SessionDatabase>;
  private db?: SessionDatabase;
  private closing = false;
  private restoring = false;
  private pending = new Set<Promise<unknown>>();
  constructor(
    private root: string,
    private changed?: () => void
  ) {}
  private async raw(relative: string): Promise<Buffer | null> {
    try {
      const target = await applicationDomainPath(this.root, relative);
      const file = await fs.open(target, "r");
      try {
        const info = await file.stat();
        if (!info.isFile() || info.size > MAX_FILE)
          fail("WORLDBOOK_INVALID", "世界书文件过大，请检查：" + relative);
        const bytes = Buffer.alloc(info.size + 1);
        let size = 0;
        while (size < bytes.length) {
          const result = await file.read(
            bytes,
            size,
            bytes.length - size,
            null
          );
          if (!result.bytesRead) break;
          size += result.bytesRead;
        }
        if (size > info.size)
          fail("WORLDBOOK_CONFLICT", "世界书在迁移期间发生变化，请重试");
        await applicationDomainPath(this.root, relative);
        return bytes.subarray(0, size);
      } finally {
        await file.close();
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }
  private json(raw: Buffer, relative: string): Record<string, unknown> {
    try {
      const value: unknown = JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(raw)
      );
      assertJson(value);
      if (object(value)) return value;
    } catch {
      /* Preserve the source and report its location. */
    }
    return fail(
      "WORLDBOOK_INVALID",
      "世界书文件格式无效，原文件已保留，请检查：" + relative
    );
  }
  private async files(module: string) {
    const target = applicationPath(this.root, `${module}/worldbooks`);
    try {
      return (await fs.readdir(target))
        .filter((name) => name.endsWith(".json"))
        .sort();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  }
  private async migrate(db: SessionDatabase) {
    if (db.prepare("SELECT id FROM worldbook_state WHERE id=1").get()) return;
    const current = await this.raw(
      "st-worldbook-manager/worldbooks-index.json"
    );
    const currentFiles = await this.files("st-worldbook-manager");
    const legacy =
      current === null
        ? await this.raw("llm-chat/worldbooks-index.json")
        : null;
    const module =
      current !== null || (legacy === null && currentFiles.length)
        ? "st-worldbook-manager"
        : "llm-chat";
    const rawIndex = module === "st-worldbook-manager" ? current : legacy;
    const source = new Map<string, Buffer>();
    const indexPath = `${module}/worldbooks-index.json`;
    const index =
      rawIndex === null ? { worldbooks: [] } : this.json(rawIndex, indexPath);
    if (rawIndex) source.set(indexPath, rawIndex);
    if (!Array.isArray(index.worldbooks))
      fail("WORLDBOOK_INVALID", "世界书索引需要有效的列表，请检查原文件");
    const items = new Map<string, Record<string, unknown>>();
    for (const value of index.worldbooks) {
      if (!object(value) || !isEntityId(value.id) || items.has(value.id))
        fail("WORLDBOOK_INVALID", "世界书索引包含无效或重复的标识");
      items.set(value.id, value);
    }
    const scanSets = new Map<string, string[]>();
    scanSets.set(
      module,
      module === "st-worldbook-manager"
        ? currentFiles
        : await this.files(module)
    );
    if (module === "llm-chat" && currentFiles.length)
      scanSets.set("st-worldbook-manager", currentFiles);
    const contents = new Map<string, STWorldbook>();
    for (const [location, names] of scanSets)
      for (const name of names) {
        const id = name.slice(0, -5);
        if (!isEntityId(id))
          fail("WORLDBOOK_INVALID", "世界书文件名无效，请检查：" + name);
        const relative = `${location}/worldbooks/${name}`,
          bytes = await this.raw(relative);
        if (!bytes)
          fail("WORLDBOOK_CONFLICT", "世界书在迁移期间已移动，请重试");
        const content = book(this.json(bytes, relative));
        if (contents.has(id) && digest(contents.get(id)) !== digest(content))
          fail(
            "WORLDBOOK_SOURCE_CONFLICT",
            "新旧目录存在标识相同但内容不同的世界书，原文件均已保留，请检查：" +
              id
          );
        source.set(relative, bytes);
        contents.set(id, content);
        if (!items.has(id)) items.set(id, { id });
      }
    for (const [relative, bytes] of source) {
      const target = applicationPath(
        this.root,
        "backend/worldbooks-legacy/" + relative
      );
      await fs.mkdir(path.dirname(target), { recursive: true });
      try {
        await fs.writeFile(target, bytes, { flag: "wx", mode: 0o600 });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        if (
          !(await this.raw("backend/worldbooks-legacy/" + relative))?.equals(
            bytes
          )
        )
          fail(
            "WORLDBOOK_BACKUP_CONFLICT",
            "世界书迁移备份已有不同内容，请检查备份后重试"
          );
      }
      if (!(await this.raw(relative))?.equals(bytes))
        fail("WORLDBOOK_CONFLICT", "世界书在迁移期间发生变化，请重试");
    }
    for (const [location, names] of scanSets)
      if (JSON.stringify(await this.files(location)) !== JSON.stringify(names))
        fail("WORLDBOOK_CONFLICT", "世界书目录在迁移期间发生变化，请重试");
    const latestIndex = await this.raw(indexPath);
    if (
      (rawIndex === null) !== (latestIndex === null) ||
      (rawIndex && !rawIndex.equals(latestIndex!))
    )
      fail("WORLDBOOK_CONFLICT", "世界书索引在迁移期间发生变化，请重试");
    if (
      module === "llm-chat" &&
      (await this.raw("st-worldbook-manager/worldbooks-index.json")) !== null
    )
      fail("WORLDBOOK_CONFLICT", "世界书索引在迁移期间发生变化，请重试");
    db.exec("BEGIN IMMEDIATE");
    try {
      if (!db.prepare("SELECT id FROM worldbook_state WHERE id=1").get()) {
        const now = new Date().toISOString();
        let ordinal = 0;
        for (const [id, legacy] of items) {
          const content = contents.get(id);
          const metadata = {
            ...legacy,
            id,
            name:
              typeof legacy.name === "string" && legacy.name.trim()
                ? legacy.name
                : content?.metadata?.name || `Worldbook ${id.slice(0, 6)}`,
            description: legacy.description ?? content?.metadata?.description,
            entryCount: content
              ? Object.keys(content.entries).length
              : Number(legacy.entryCount) || 0,
            createdAt:
              typeof legacy.createdAt === "string" ? legacy.createdAt : now,
            updatedAt:
              typeof legacy.updatedAt === "string" ? legacy.updatedAt : now,
          };
          db.prepare("INSERT INTO worldbooks VALUES(?,?,?,?,?)").run(
            id,
            ordinal++,
            randomUUID(),
            JSON.stringify(metadata),
            content ? JSON.stringify(content) : null
          );
        }
        db.prepare("INSERT INTO worldbook_state VALUES(1,1,?,?)").run(
          randomUUID(),
          JSON.stringify(index)
        );
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  repositoryDomain() {
    return repositoryDomain(
      this.root,
      "worldbooks",
      () => this.database(),
      async (action) => {
        const db = await this.database();
        this.restoring = true;
        try {
          await Promise.allSettled(this.pending);
          return await action(db);
        } finally {
          this.restoring = false;
          try {
            this.changed?.();
          } catch {
            /* observers do not own restore */
          }
        }
      },
      (db, source, target, merge) =>
        prepareWorldbookRestore(db, source, target, merge, book)
    );
  }
  private database() {
    if (this.restoring)
      return Promise.reject(
        new WorldbooksError("REPOSITORY_RESTORING", "配置正在恢复，请稍后重试")
      );
    if (this.closing)
      return Promise.reject(
        new WorldbooksError("WORLDBOOK_STOPPED", "世界书服务正在退出")
      );
    if (this.opening) return this.opening;
    this.opening = (async () => {
      const target = applicationPath(this.root, DATABASE);

      await fs.mkdir(path.dirname(target), { recursive: true });
      const db = await openSessionDatabase(target);
      try {
        await fs.chmod(target, 0o600);
        db.exec(SCHEMA);
        await this.migrate(db);
        if (
          db.prepare("SELECT version FROM worldbook_state WHERE id=1").get()
            ?.version !== 1
        )
          fail("WORLDBOOK_INVALID", "世界书仓储版本无效，请检查数据");
        return (this.db = db);
      } catch (error) {
        db.close();
        this.opening = undefined;
        throw error;
      }
    })();
    return this.opening;
  }
  private track<T>(task: Promise<T>): Promise<T> {
    this.pending.add(task);
    void task.finally(() => this.pending.delete(task)).catch(() => {});
    return task;
  }
  list(): Promise<WorldbooksSnapshot> {
    return this.track(
      this.database().then((db) => {
        db.exec("BEGIN");
        try {
          const result = {
            revision: String(
              db
                .prepare("SELECT revision FROM worldbook_state WHERE id=1")
                .get()!.revision
            ),
            items: db
              .prepare(
                "SELECT metadata_json,revision FROM worldbooks ORDER BY ordinal"
              )
              .all()
              .map((row) => ({
                ...JSON.parse(String(row.metadata_json)),
                revision: String(row.revision),
              })),
          };
          db.exec("COMMIT");
          return result;
        } catch (error) {
          db.exec("ROLLBACK");
          throw error;
        }
      })
    );
  }
  private snapshot(db: SessionDatabase, id: string): WorldbookSnapshot {
    const row = db.prepare("SELECT * FROM worldbooks WHERE id=?").get(id);
    if (!row) fail("WORLDBOOK_MISSING", "世界书已删除或不存在，请重新加载列表");
    if (row.content_json === null)
      fail(
        "WORLDBOOK_CONTENT_MISSING",
        "世界书原内容文件缺失，请从备份恢复或重新导入"
      );
    return {
      metadata: JSON.parse(String(row.metadata_json)),
      content: JSON.parse(String(row.content_json)),
      revision: String(row.revision),
    };
  }
  read(id: string): Promise<WorldbookSnapshot> {
    if (!isEntityId(id))
      return Promise.reject(
        new WorldbooksError("WORLDBOOK_INVALID", "世界书标识无效")
      );
    return this.track(this.database().then((db) => this.snapshot(db, id)));
  }
  readMany(
    ids: string[],
    signal?: AbortSignal,
    maxBytes?: number
  ): Promise<STWorldbook[]> {
    if (
      maxBytes !== undefined &&
      (!Number.isSafeInteger(maxBytes) || maxBytes < 0)
    )
      return Promise.reject(
        new WorldbooksError("WORLDBOOK_INVALID", "世界书读取容量无效")
      );
    if (ids.some((id) => !isEntityId(id)))
      return Promise.reject(
        new WorldbooksError("WORLDBOOK_INVALID", "世界书标识无效，请检查绑定")
      );
    return this.track(
      this.database().then((db) => {
        signal?.throwIfAborted();
        db.exec("BEGIN");
        try {
          const unique = [...new Set(ids)];
          if (maxBytes !== undefined) {
            // Check UTF-8 storage size within the same snapshot before materializing large documents.
            let bytes = 0;
            const measure = db.prepare(
              "SELECT length(CAST(content_json AS BLOB)) + length(CAST(metadata_json AS BLOB)) AS bytes FROM worldbooks WHERE id=?"
            );
            for (const id of unique) {
              signal?.throwIfAborted();
              bytes += Number(measure.get(id)?.bytes ?? 0);
              if (bytes > maxBytes)
                fail(
                  "WORLDBOOK_TOO_LARGE",
                  "所选世界书超过读取容量，请减少选择后重试"
                );
            }
          }
          const result = unique.map((id) => {
            const value = this.snapshot(db, id);
            return {
              ...value.content,
              metadata: {
                ...value.content.metadata,
                name: value.metadata.name,
                description: value.metadata.description,
              },
            };
          });
          db.exec("COMMIT");
          return result;
        } catch (error) {
          db.exec("ROLLBACK");
          throw error;
        }
      })
    );
  }
  write(value: unknown): Promise<WorldbooksReceipt> {
    let command: WorldbooksWrite;
    try {
      command = validate(value);
    } catch (error) {
      return Promise.reject(
        error instanceof WorldbooksError
          ? error
          : new WorldbooksError(
              "WORLDBOOK_INVALID",
              "世界书保存参数需要有效的 JSON 数据"
            )
      );
    }
    return this.track(
      this.database().then((db) => {
        const fingerprint = digest(command);
        db.exec("BEGIN IMMEDIATE");
        let receipt: WorldbooksReceipt;
        try {
          const prior = db
            .prepare(
              "SELECT fingerprint,receipt_json FROM worldbook_operations WHERE id=?"
            )
            .get(command.operationId);
          if (prior) {
            if (prior.fingerprint !== fingerprint)
              fail(
                "WORLDBOOK_OPERATION_CONFLICT",
                "此保存操作已用于其他内容，请重新加载后保存"
              );
            db.exec("COMMIT");
            return JSON.parse(String(prior.receipt_json));
          }
          const rows = command.changes.map((change) => {
            const row = db
              .prepare(
                "SELECT id,ordinal,revision,metadata_json,content_json IS NOT NULL AS has_content FROM worldbooks WHERE id=?"
              )
              .get(change.id);
            if ((row?.revision ?? null) !== change.expectedRevision)
              fail(
                "WORLDBOOK_CONFLICT",
                "世界书已在其他窗口更新，当前编辑已保留，请重新加载后保存"
              );
            return row;
          });
          receipt = { revision: randomUUID(), results: [] };
          const now = new Date().toISOString();
          let ordinal = Number(
            db
              .prepare(
                "SELECT COALESCE(MAX(ordinal),-1) AS ordinal FROM worldbooks"
              )
              .get()!.ordinal
          );
          command.changes.forEach((change, index) => {
            const row = rows[index];
            if (change.delete) {
              db.prepare("DELETE FROM worldbooks WHERE id=?").run(change.id);
              receipt.results.push({ id: change.id, revision: null });
              return;
            }
            const before = row ? JSON.parse(String(row.metadata_json)) : {};
            if (change.content === undefined && !row?.has_content)
              fail(
                "WORLDBOOK_CONTENT_MISSING",
                "世界书原内容缺失，请重新导入完整内容"
              );
            const metadata: WorldbookMetadata = {
              ...before,
              ...change.metadata,
              id: change.id,
              entryCount: change.content
                ? Object.keys(change.content.entries).length
                : before.entryCount,
              createdAt: before.createdAt ?? now,
              updatedAt: now,
            };
            const revision = randomUUID();
            if (row) {
              if (change.content === undefined)
                db.prepare(
                  "UPDATE worldbooks SET revision=?,metadata_json=? WHERE id=?"
                ).run(revision, JSON.stringify(metadata), change.id);
              else
                db.prepare(
                  "UPDATE worldbooks SET revision=?,metadata_json=?,content_json=? WHERE id=?"
                ).run(
                  revision,
                  JSON.stringify(metadata),
                  JSON.stringify(change.content),
                  change.id
                );
            } else {
              db.prepare("INSERT INTO worldbooks VALUES(?,?,?,?,?)").run(
                change.id,
                ++ordinal,
                revision,
                JSON.stringify(metadata),
                JSON.stringify(change.content)
              );
            }
            receipt.results.push({ id: change.id, revision });
          });
          db.prepare("UPDATE worldbook_state SET revision=? WHERE id=1").run(
            receipt.revision
          );
          db.prepare("INSERT INTO worldbook_operations VALUES(?,?,?)").run(
            command.operationId,
            fingerprint,
            JSON.stringify(receipt)
          );
          db.exec(
            "DELETE FROM worldbook_operations WHERE rowid NOT IN (SELECT rowid FROM worldbook_operations ORDER BY rowid DESC LIMIT 64)"
          );
          db.exec("COMMIT");
        } catch (error) {
          db.exec("ROLLBACK");
          throw error;
        }
        try {
          this.changed?.();
        } catch {
          /* Notifications cannot reject accepted edits. */
        }
        return receipt;
      })
    );
  }

  /** Name/content resolution and catalogue publication share one transaction across windows. */
  importMany(
    operationId: string,
    imports: { name: string; content: STWorldbook }[]
  ): Promise<{ ids: string[]; created: string[] }> {
    if (!isEntityId(operationId) || imports.length > 512)
      return Promise.reject(
        new WorldbooksError("WORLDBOOK_INVALID", "世界书导入参数无效")
      );
    let input: typeof imports;
    try {
      input = JSON.parse(JSON.stringify(imports));
      assertJson(input);
      for (const item of input) {
        if (
          typeof item.name !== "string" ||
          !item.name.trim() ||
          item.name.length > 512
        )
          fail("WORLDBOOK_INVALID", "世界书名称无效");
        book(item.content);
      }
      if (Buffer.byteLength(JSON.stringify(input)) > 32 * 1024 * 1024)
        fail("WORLDBOOK_INVALID", "导入世界书总量需在 32 MiB 以内");
    } catch (error) {
      return Promise.reject(error);
    }
    return this.track(
      this.database().then((db) => {
        const fingerprint = digest(input);
        db.exec("BEGIN IMMEDIATE");
        let changed = false;
        try {
          const prior = db
            .prepare("SELECT * FROM worldbook_imports WHERE id=?")
            .get(operationId);
          if (prior) {
            if (prior.fingerprint !== fingerprint)
              fail(
                "WORLDBOOK_OPERATION_CONFLICT",
                "世界书导入标识已用于其他内容"
              );
            db.exec("COMMIT");
            return JSON.parse(String(prior.receipt_json));
          }
          const rows = db
            .prepare("SELECT id,metadata_json FROM worldbooks ORDER BY ordinal")
            .all()
            .map((row) => ({
              id: String(row.id),
              metadata: JSON.parse(
                String(row.metadata_json)
              ) as WorldbookMetadata,
            }));
          const receipt: { ids: string[]; created: string[] } = {
            ids: [],
            created: [],
          };
          const resolved = new Map<string, string>();
          const contents = new Map<string, string | null>();
          const sameContent = (id: string, expected: string) => {
            if (!contents.has(id)) {
              const row = db
                .prepare("SELECT content_json FROM worldbooks WHERE id=?")
                .get(id);
              contents.set(
                id,
                row?.content_json
                  ? digest(
                      (JSON.parse(String(row.content_json)) as STWorldbook)
                        .entries
                    )
                  : null
              );
            }
            return contents.get(id) === expected;
          };
          let ordinal = Number(
            db
              .prepare(
                "SELECT COALESCE(MAX(ordinal),-1) AS ordinal FROM worldbooks"
              )
              .get()!.ordinal
          );
          for (const item of input) {
            const key = digest([item.name, item.content.entries]);
            const cached = resolved.get(key);
            if (cached) {
              receipt.ids.push(cached);
              continue;
            }
            const contentDigest = digest(item.content.entries);
            const equivalent = rows.find(
              (row) =>
                row.metadata.name === item.name &&
                sameContent(row.id, contentDigest)
            );
            if (equivalent) {
              receipt.ids.push(equivalent.id);
              resolved.set(key, equivalent.id);
              continue;
            }
            const used = new Set(rows.map((row) => row.metadata.name));
            let name = item.name;
            for (let index = 1; used.has(name); index++)
              name = item.name + " (" + index + ")";
            const id = "wb-" + randomUUID(),
              now = new Date().toISOString();
            const metadata: WorldbookMetadata = {
              id,
              name,
              entryCount: Object.keys(item.content.entries).length,
              createdAt: now,
              updatedAt: now,
              ...(item.content.metadata?.description
                ? { description: item.content.metadata.description }
                : {}),
            };
            db.prepare("INSERT INTO worldbooks VALUES(?,?,?,?,?)").run(
              id,
              ++ordinal,
              randomUUID(),
              JSON.stringify(metadata),
              JSON.stringify(item.content)
            );
            rows.push({ id, metadata });
            contents.set(id, contentDigest);
            receipt.ids.push(id);
            receipt.created.push(id);
            resolved.set(key, id);
            changed = true;
          }
          db.prepare("INSERT INTO worldbook_imports VALUES(?,?,?)").run(
            operationId,
            fingerprint,
            JSON.stringify(receipt)
          );
          db.exec(
            "DELETE FROM worldbook_imports WHERE rowid NOT IN (SELECT rowid FROM worldbook_imports ORDER BY rowid DESC LIMIT 64)"
          );
          if (changed)
            db.prepare("UPDATE worldbook_state SET revision=? WHERE id=1").run(
              randomUUID()
            );
          db.exec("COMMIT");
          if (changed) {
            try {
              this.changed?.();
            } catch {
              /* Accepted catalogue edits outlive observers. */
            }
          }
          return receipt;
        } catch (error) {
          db.exec("ROLLBACK");
          throw error;
        }
      })
    );
  }
  async shutdown() {
    this.closing = true;
    await Promise.allSettled(this.pending);
    await this.opening?.catch(() => {});
    this.db?.close();
    this.db = undefined;
  }
}

export { book as validateWorldbookContent };
