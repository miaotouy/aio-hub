// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { SessionDatabase } from "./database";
import { getMessageReasoning, getMessageText } from "../../shared/chat/content";
import type { SessionDocument } from "../../shared/runtime/sessions";
import { createModuleLogger } from "../logging";

export const SESSION_SEARCH_SCHEMA =
  "CREATE TABLE IF NOT EXISTS session_search_documents(id TEXT PRIMARY KEY,revision INTEGER NOT NULL,body_json TEXT NOT NULL);";
const logger = createModuleLogger("backend/chat-search-index");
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
  constructor(private database: () => SessionDatabase) {}
  read(id: string): ReturnType<typeof project> | null {
    const db = this.database();
    const row = db
      .prepare(
        "SELECT s.revision,c.revision AS cached_revision,c.body_json FROM sessions s LEFT JOIN session_search_documents c ON c.id=s.id WHERE s.id=? AND s.document_json IS NOT NULL"
      )
      .get(id);
    if (!row) return null;
    if (
      row.revision === row.cached_revision &&
      typeof row.body_json === "string"
    ) {
      try {
        const cached: ReturnType<typeof project> = JSON.parse(row.body_json);
        if (
          cached?.id === id &&
          typeof cached.name === "string" &&
          cached.nodes &&
          typeof cached.nodes === "object" &&
          !Array.isArray(cached.nodes)
        )
          return cached;
      } catch {
        // A damaged derived row can be rebuilt from the accepted session.
      }
    }
    const source = db
      .prepare("SELECT document_json FROM sessions WHERE id=?")
      .get(id)!;
    const document = project(JSON.parse(String(source.document_json)));
    if (this.writable) {
      try {
        // A separate implicit transaction keeps cache failures away from canonical writes.
        db.prepare(
          "INSERT INTO session_search_documents(id,revision,body_json) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,body_json=excluded.body_json"
        ).run(id, row.revision, JSON.stringify(document));
      } catch (error) {
        this.writable = false;
        logger.warn("搜索字段投影暂时无法保存，本次继续读取会话", error);
      }
    }
    return document;
  }
  invalidate(id?: string) {
    const db = this.database();
    if (id === undefined) db.exec("DELETE FROM session_search_documents");
    else db.prepare("DELETE FROM session_search_documents WHERE id=?").run(id);
  }
}
