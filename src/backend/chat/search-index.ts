// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { SessionDatabase } from "./database";
import { getMessageReasoning, getMessageText } from "../../shared/chat/content";
import type { SessionDocument } from "../../shared/runtime/sessions";
import { createModuleLogger } from "../logging";
import { gzipSync, gunzipSync } from "node:zlib";
import { documentFromRow } from "./document";
import type { ChatSearchMatchMode } from "../../shared/runtime/chat-search";

export const SESSION_SEARCH_SCHEMA = `
CREATE TABLE IF NOT EXISTS session_search_documents(id TEXT PRIMARY KEY,revision INTEGER NOT NULL,body_json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS session_search_versions(id TEXT PRIMARY KEY,revision INTEGER NOT NULL);
`;
const logger = createModuleLogger("backend/chat-search-index");
const decode = (body: string) =>
  JSON.parse(
    body.startsWith("gz:")
      ? gunzipSync(Buffer.from(body.slice(3), "base64"), {
          maxOutputLength: 128 * 1024 * 1024,
        }).toString("utf8")
      : body.startsWith("j:")
        ? body.slice(2)
        : body
  );
const encode = (document: unknown) => {
  const json = JSON.stringify(document);
  const compressed = "gz:" + gzipSync(json, { level: 1 }).toString("base64");
  return compressed.length < Buffer.byteLength(json) + 2
    ? compressed
    : "j:" + json;
};
// RegExp /iu also folds long s and Kelvin sign into ASCII. Preserve those matches.
const folded = (value: string) => value.toLowerCase().replace(/ſ/g, "s");
function candidateExpression(
  query: string,
  mode: ChatSearchMatchMode
): string | null {
  const terms = mode === "exact" ? [query] : query.split(/\s+/u);
  const anchors = terms.map((term) => {
    const points = Array.from(folded(term));
    for (let i = 0; i + 2 < points.length; i++) {
      const anchor = points.slice(i, i + 3).join("");
      // Other Unicode case folds keep the existing matcher as a full-scan fallback.
      if (/^[\x20-\x7e\p{Script=Han}]{3}$/u.test(anchor))
        return '"' + anchor.replace(/"/g, '""') + '"';
    }
    return null;
  });
  if (mode === "or" && anchors.some((anchor) => !anchor)) return null;
  const usable = anchors.filter((anchor): anchor is string => !!anchor);
  return usable.length ? usable.join(mode === "or" ? " OR " : " AND ") : null;
}
function project(document: SessionDocument) {
  return {
    id: document.id,
    name: document.name,
    updatedAt: document.updatedAt,
    nodes: Object.fromEntries(
      Object.entries(document.nodes).map(([id, node]) => {
        const reasoningContent = getMessageReasoning(node);
        return [
          id,
          {
            role: node.role,
            content: getMessageText(node),
            ...(reasoningContent ? { metadata: { reasoningContent } } : {}),
          },
        ];
      })
    ),
  };
}
/** One rebuildable projection per saved session; source revisions remain authoritative. */
export class SessionSearchIndex {
  private writable = true;
  private ftsReady?: boolean;
  constructor(private database: () => SessionDatabase) {}
  private ensureFts(): boolean {
    if (this.ftsReady !== undefined) return this.ftsReady;
    try {
      this.database().exec(
        "CREATE VIRTUAL TABLE IF NOT EXISTS session_search_fts USING fts5(text,content='',contentless_delete=1,detail=none,tokenize='trigram case_sensitive 1');"
      );
      return (this.ftsReady = true);
    } catch (error) {
      logger.warn("搜索候选索引暂时不可用，继续逐会话匹配", error);
      return (this.ftsReady = false);
    }
  }
  private indexText(id: string, document: ReturnType<typeof project>) {
    if (!this.ensureFts()) return;
    const db = this.database();
    const row = db
      .prepare("SELECT rowid FROM session_search_documents WHERE id=?")
      .get(id);
    if (
      !row ||
      db
        .prepare("SELECT rowid FROM session_search_fts WHERE rowid=?")
        .get(row.rowid)
    )
      return;
    const text = [
      document.name,
      ...Object.values(document.nodes).flatMap((node) => [
        node.content,
        node.metadata?.reasoningContent ?? "",
      ]),
    ].join("\n");
    try {
      db.prepare("INSERT INTO session_search_fts(rowid,text) VALUES(?,?)").run(
        row.rowid,
        folded(text)
      );
    } catch (error) {
      this.ftsReady = false;
      logger.warn("搜索候选索引暂时无法保存，继续逐会话匹配", error);
    }
  }
  /** Missing/stale projections are always candidates and are built by the normal read path. */
  candidates(query: string, mode: ChatSearchMatchMode): Set<string> | null {
    const expression = candidateExpression(query, mode);
    if (!expression || !this.writable || !this.ensureFts()) return null;
    try {
      return new Set(
        this.database()
          .prepare(
            `SELECT s.id FROM sessions s LEFT JOIN session_headers h ON h.id=s.id LEFT JOIN session_search_documents c ON c.id=s.id LEFT JOIN session_search_versions v ON v.id=s.id WHERE s.document_json IS NOT NULL AND (c.revision IS NULL OR COALESCE(v.revision,c.revision)<>COALESCE(h.revision,s.revision) OR NOT EXISTS(SELECT 1 FROM session_search_fts f WHERE f.rowid=c.rowid) OR c.rowid IN(SELECT rowid FROM session_search_fts WHERE session_search_fts MATCH ?))`
          )
          .all(expression)
          .map((row) => String(row.id))
      );
    } catch (error) {
      this.ftsReady = false;
      logger.warn("搜索候选筛选失败，继续逐会话匹配", error);
      return null;
    }
  }
  read(id: string): ReturnType<typeof project> | null {
    const db = this.database();
    const row = db
      .prepare(
        "SELECT COALESCE(h.revision,s.revision) AS revision,COALESCE(h.index_json,s.index_json) AS index_json,COALESCE(v.revision,c.revision) AS cached_revision,c.body_json FROM sessions s LEFT JOIN session_headers h ON h.id=s.id LEFT JOIN session_search_documents c ON c.id=s.id LEFT JOIN session_search_versions v ON v.id=s.id WHERE s.id=? AND s.document_json IS NOT NULL"
      )
      .get(id);
    if (!row) return null;
    if (
      row.revision === row.cached_revision &&
      typeof row.body_json === "string"
    ) {
      try {
        const cached: ReturnType<typeof project> = decode(row.body_json);
        if (
          cached?.id === id &&
          typeof cached.name === "string" &&
          cached.nodes &&
          typeof cached.nodes === "object" &&
          !Array.isArray(cached.nodes)
        ) {
          const index = JSON.parse(String(row.index_json));
          cached.name = index.name;
          cached.updatedAt = index.updatedAt;
          if (
            !row.body_json.startsWith("gz:") &&
            !row.body_json.startsWith("j:") &&
            this.writable
          ) {
            try {
              db.prepare(
                "UPDATE session_search_documents SET body_json=? WHERE id=?"
              ).run(encode(cached), id);
            } catch {
              /* Derived compression can be retried later. */
            }
          }
          this.indexText(id, cached);
          return cached;
        }
      } catch {
        // A damaged derived row can be rebuilt from the accepted session.
      }
    }
    const source = db
      .prepare(
        "SELECT s.document_json,COALESCE(h.index_json,s.index_json) AS index_json FROM sessions s LEFT JOIN session_headers h ON h.id=s.id WHERE s.id=?"
      )
      .get(id)!;
    const document = project(documentFromRow(source));
    if (this.writable) {
      try {
        // A separate implicit transaction keeps cache failures away from canonical writes.
        db.prepare(
          "INSERT INTO session_search_documents(id,revision,body_json) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,body_json=excluded.body_json"
        ).run(id, row.revision, encode(document));
        db.prepare("DELETE FROM session_search_versions WHERE id=?").run(id);
        if (this.ensureFts())
          db.prepare(
            "DELETE FROM session_search_fts WHERE rowid=(SELECT rowid FROM session_search_documents WHERE id=?)"
          ).run(id);
        this.indexText(id, document);
      } catch (error) {
        this.writable = false;
        logger.warn("搜索字段投影暂时无法保存，本次继续读取会话", error);
      }
    }
    return document;
  }
  invalidate(id?: string) {
    const db = this.database();
    if (this.ensureFts()) {
      if (id === undefined) db.exec("DELETE FROM session_search_fts;");
      else
        db.prepare(
          "DELETE FROM session_search_fts WHERE rowid=(SELECT rowid FROM session_search_documents WHERE id=?)"
        ).run(id);
    }
    if (id === undefined) db.exec("DELETE FROM session_search_documents");
    else db.prepare("DELETE FROM session_search_documents WHERE id=?").run(id);
    if (id === undefined) db.exec("DELETE FROM session_search_versions");
    else db.prepare("DELETE FROM session_search_versions WHERE id=?").run(id);
  }
  advanceMetadata(id: string, revision: number, nameChanged: boolean) {
    const db = this.database();
    // Keep metadata-only revisions off the row that owns the large compressed payload.
    db.prepare(
      "INSERT INTO session_search_versions(id,revision) SELECT c.id,? FROM session_search_documents c LEFT JOIN session_search_versions v ON v.id=c.id WHERE c.id=? AND COALESCE(v.revision,c.revision)=? ON CONFLICT(id) DO UPDATE SET revision=excluded.revision"
    ).run(revision, id, revision - 1);
    if (nameChanged && this.ensureFts())
      db.prepare(
        "DELETE FROM session_search_fts WHERE rowid=(SELECT rowid FROM session_search_documents WHERE id=?)"
      ).run(id);
  }
}
