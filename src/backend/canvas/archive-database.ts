// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import { applicationPath } from "../../background-runtime/host/application-files";
import { openSessionDatabase } from "../chat/database";
import { repositoryDomain } from "../repository-archive/domain";
import {
  REPOSITORY_DOMAIN_PATHS,
  type RepositoryDomainKey,
} from "../../shared/runtime/repository-archive";
/** An archive-only connection never reactivates a disabled tool's recovery or watchers. */
export function archivedCanvasDomain(
  root: string,
  key: RepositoryDomainKey,
  schema: string,
  prepare: Parameters<typeof repositoryDomain>[4]
) {
  const open = async () => {
    await fs.mkdir(applicationPath(root, "backend"), { recursive: true });
    const db = await openSessionDatabase(
      applicationPath(root, REPOSITORY_DOMAIN_PATHS[key])
    );
    try {
      db.exec(schema);
      return db;
    } catch (error) {
      db.close();
      throw error;
    }
  };
  return repositoryDomain(
    root,
    key,
    async () => {
      const db = await open();
      return { db, release: () => db.close() };
    },
    async (action) => {
      const db = await open();
      try {
        return await action(db);
      } finally {
        db.close();
      }
    },
    prepare
  );
}
export const FILES_SCHEMA = `CREATE TABLE IF NOT EXISTS canvas_candidates(id TEXT PRIMARY KEY,task_id TEXT NOT NULL,canvas_id TEXT NOT NULL,path TEXT NOT NULL,fingerprint TEXT NOT NULL,status TEXT NOT NULL,before_json TEXT NOT NULL,after_text TEXT NOT NULL,created_at INTEGER NOT NULL,error TEXT,restored_from TEXT);
        CREATE TABLE IF NOT EXISTS canvas_file_operations(id TEXT PRIMARY KEY,fingerprint TEXT NOT NULL,status TEXT NOT NULL,receipt_json TEXT);
        CREATE TABLE IF NOT EXISTS canvas_drafts(
          canvas_id TEXT PRIMARY KEY, id TEXT UNIQUE NOT NULL, owner TEXT NOT NULL,
          run_id TEXT NOT NULL, base_revision TEXT NOT NULL, revision TEXT NOT NULL, status TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS canvas_draft_changes(
          draft_id TEXT NOT NULL REFERENCES canvas_drafts(id) ON DELETE CASCADE,
          path TEXT NOT NULL, before_json TEXT NOT NULL, after_text TEXT NOT NULL,
          PRIMARY KEY(draft_id,path));
        CREATE INDEX IF NOT EXISTS canvas_candidate_project ON canvas_candidates(canvas_id,created_at);`;
export const PROJECTS_SCHEMA = `CREATE TABLE IF NOT EXISTS canvas_project_operations(id TEXT PRIMARY KEY,fingerprint TEXT NOT NULL,status TEXT NOT NULL,canvas_id TEXT NOT NULL,name TEXT NOT NULL,plan_json TEXT,receipt_json TEXT,error TEXT);
        CREATE TABLE IF NOT EXISTS canvas_project_migration(id TEXT PRIMARY KEY);`;
export const RUNTIME_SCHEMA = `CREATE TABLE IF NOT EXISTS canvas_preview_sessions(id TEXT PRIMARY KEY,owner TEXT NOT NULL,generation INTEGER NOT NULL,canvas_id TEXT NOT NULL,revision TEXT NOT NULL,active INTEGER NOT NULL,created_at INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS canvas_runtime_errors(id TEXT PRIMARY KEY,session_id TEXT NOT NULL REFERENCES canvas_preview_sessions(id) ON DELETE CASCADE,fingerprint TEXT NOT NULL,payload TEXT NOT NULL,created_at INTEGER NOT NULL,cleared INTEGER NOT NULL DEFAULT 0);
        CREATE UNIQUE INDEX IF NOT EXISTS canvas_runtime_dedupe ON canvas_runtime_errors(session_id,fingerprint) WHERE cleared=0;
        CREATE TABLE IF NOT EXISTS canvas_runtime_events(id TEXT PRIMARY KEY,session_id TEXT NOT NULL REFERENCES canvas_preview_sessions(id) ON DELETE CASCADE,fingerprint TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS canvas_preview_by_canvas ON canvas_preview_sessions(canvas_id);
`;
