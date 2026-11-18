// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.
import {
  normalizeMessageNodeContent,
  visitSessionMessageNodes,
} from "./content";
import { portableSessionPart } from "./content";

import { normalizeVirtualAttachments } from "./virtual-attachments";
import { restoreVcpToolRoles } from "./vcp-message-role";
/**
 * LLM Chat 会话批量导入导出服务
 */

import JSZip from "jszip";
import type { ChatSessionDetail, ChatSessionIndex } from "./session";
import { getEffectiveMessageCount } from "./session-message-count";
import { isEntityId } from "../runtime/entity-id";

export type SessionImportConflictStrategy = "keep" | "overwrite" | "skip";

export const SESSION_BACKUP_MAX_BYTES = 64 * 1024 * 1024;
export const SESSION_BACKUP_MAX_SESSIONS = 4096;
export interface SessionBackupWork {
  signal?: AbortSignal;
  progress?: (value: number) => void;
  maxBytes?: number;
}
export interface SessionExportOptions extends SessionBackupWork {
  exportedBy?: string;
  exportedAt?: string;
}

export interface ExportableChatSession {
  index: ChatSessionIndex;
  detail: ChatSessionDetail;
}

export interface SessionBackupMetadata {
  format: "aiohub-chat-session-backup";
  version: string;
  exportedAt: string;
  sessions: ChatSessionIndex[];
  sessionCount: number;
}

export const SINGLE_SESSION_BACKUP_FORMAT = "aiohub-chat-session" as const;
export const SINGLE_SESSION_BACKUP_VERSION = "2.0.0" as const;
const LEGACY_BACKUP_VERSION = "1.0.0";

export interface SingleSessionBackup {
  format: typeof SINGLE_SESSION_BACKUP_FORMAT;
  version: typeof SINGLE_SESSION_BACKUP_VERSION;
  exportedAt: string;
  exportedBy?: string;
  session: ExportableChatSession;
}

export interface ParsedSessionImport {
  metadata: SessionBackupMetadata | null;
  sessions: ExportableChatSession[];
}

export interface ResolvedSessionImport {
  sessions: ExportableChatSession[];
  importedCount: number;
  skippedCount: number;
  renamedCount: number;
  overwrittenCount: number;
}

type RawSessionFile = Partial<ChatSessionIndex & ChatSessionDetail> & {
  index?: Partial<ChatSessionIndex>;
  detail?: Partial<ChatSessionDetail>;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function createSessionId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return `session-${crypto.randomUUID()}`;
  }
  return `session-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function normalizeSessionFile(
  raw: unknown,
  metadataIndex?: ChatSessionIndex
): ExportableChatSession | null {
  if (!isRecord(raw)) return null;

  const rawSession = raw as RawSessionFile;
  const rawIndex = isRecord(rawSession.index) ? rawSession.index : undefined;
  const rawDetail = isRecord(rawSession.detail) ? rawSession.detail : undefined;
  const flat = rawIndex && rawDetail ? { ...rawIndex, ...rawDetail } : raw;
  const typedFlat = flat as Partial<ChatSessionIndex & ChatSessionDetail>;
  const id = typedFlat.id;
  const nodes = typedFlat.nodes;
  const rootNodeId = typedFlat.rootNodeId;
  const activeLeafId = typedFlat.activeLeafId;

  if (
    typeof id !== "string" ||
    !id.trim() ||
    !isRecord(nodes) ||
    typeof rootNodeId !== "string" ||
    !rootNodeId.trim() ||
    typeof activeLeafId !== "string" ||
    !activeLeafId.trim() ||
    !Object.prototype.hasOwnProperty.call(nodes, rootNodeId) ||
    !Object.prototype.hasOwnProperty.call(nodes, activeLeafId)
  ) {
    return null;
  }

  const now = new Date().toISOString();
  const createdAt =
    typedFlat.createdAt ||
    metadataIndex?.createdAt ||
    typedFlat.updatedAt ||
    now;
  const updatedAt =
    typedFlat.updatedAt || metadataIndex?.updatedAt || createdAt || now;
  const normalizedNodes = nodes as ChatSessionDetail["nodes"];
  restoreVcpToolRoles(normalizedNodes);
  for (const node of Object.values(normalizedNodes)) {
    if (node.virtualAttachments !== undefined)
      node.virtualAttachments = normalizeVirtualAttachments(
        node.virtualAttachments
      );
  }
  const messageCount = getEffectiveMessageCount(normalizedNodes, rootNodeId);

  const index: ChatSessionIndex = {
    id,
    name:
      (typeof typedFlat.name === "string" && typedFlat.name.trim()
        ? typedFlat.name
        : metadataIndex?.name) || "导入会话",
    displayAgentId: typedFlat.displayAgentId ?? metadataIndex?.displayAgentId,
    messageCount,
    createdAt,
    updatedAt,
    isFavorite: typedFlat.isFavorite ?? metadataIndex?.isFavorite,
    favoriteFolderId:
      typedFlat.favoriteFolderId ?? metadataIndex?.favoriteFolderId ?? null,
  };

  const detail: ChatSessionDetail = {
    ...typedFlat,
    ...rawDetail,
    id,
    updatedAt,
    nodes: normalizedNodes,
    rootNodeId,
    activeLeafId,
    parameterOverrides:
      typedFlat.parameterOverrides || rawDetail?.parameterOverrides,
    history: typedFlat.history || rawDetail?.history || [],
    historyIndex: typedFlat.historyIndex ?? rawDetail?.historyIndex ?? -1,
    agentUsage: typedFlat.agentUsage || rawDetail?.agentUsage,
  };

  for (const part of [index, detail])
    for (const key of Object.keys(part)) {
      const object = part as unknown as Record<string, unknown>;
      if (object[key] === undefined) delete object[key];
    }
  visitSessionMessageNodes(detail, normalizeMessageNodeContent);
  return { index, detail };
}

export function exportSessionAsBackupJson(
  session: ExportableChatSession,
  options: SessionExportOptions = {}
): string {
  const backup: SingleSessionBackup = {
    format: SINGLE_SESSION_BACKUP_FORMAT,
    version: SINGLE_SESSION_BACKUP_VERSION,
    exportedAt: options.exportedAt ?? new Date().toISOString(),
    ...(options.exportedBy ? { exportedBy: options.exportedBy } : {}),
    session: {
      index: portableSessionPart(session.index),
      detail: portableSessionPart(session.detail),
    },
  };
  return JSON.stringify(backup, null, 2);
}

function parseSingleSessionJson(text: string): ParsedSessionImport {
  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    throw new Error("单会话导入文件不是有效的 JSON");
  }

  if (!isRecord(raw)) {
    throw new Error("单会话导入文件必须是 JSON 对象");
  }

  if (raw.format === SINGLE_SESSION_BACKUP_FORMAT) {
    if (
      raw.version !== SINGLE_SESSION_BACKUP_VERSION &&
      raw.version !== LEGACY_BACKUP_VERSION
    ) {
      throw new Error(
        `不支持的单会话备份版本：${String(raw.version ?? "未知")}`
      );
    }
    const normalized = normalizeSessionFile(raw.session);
    if (!normalized) {
      throw new Error("单会话备份中的会话结构无效");
    }
    return { metadata: null, sessions: [normalized] };
  }

  const normalized = normalizeSessionFile(raw);
  if (!normalized) {
    throw new Error(
      "JSON 中未找到完整会话。请使用 Raw JSON 或 AIO Hub 备份 JSON，而不是阅读型 JSON。"
    );
  }
  return { metadata: null, sessions: [normalized] };
}

function toStoredSession(session: ExportableChatSession) {
  return {
    ...portableSessionPart(session.index),
    ...portableSessionPart(session.detail),
  };
}

export async function exportSessionsAsZip(
  sessions: ExportableChatSession[],
  options: SessionExportOptions = {}
): Promise<Uint8Array> {
  if (!sessions.length || sessions.length > SESSION_BACKUP_MAX_SESSIONS)
    throw Error("请选择 1 至 4096 个会话导出");
  const zip = new JSZip();
  const metadata: SessionBackupMetadata = {
    format: "aiohub-chat-session-backup",
    version: SINGLE_SESSION_BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    sessions: sessions.map((session) => ({
      ...portableSessionPart(session.index),
      messageCount: getEffectiveMessageCount(
        session.detail.nodes,
        session.detail.rootNodeId
      ),
    })),
    sessionCount: sessions.length,
  };

  const metadataText = JSON.stringify(
    { ...metadata, exportedBy: options.exportedBy },
    null,
    2
  );
  zip.file("metadata.json", metadataText);

  const sessionsDir = zip.folder("sessions")!;
  const ids = new Set<string>(),
    names = new Set<string>();
  let total = new TextEncoder().encode(metadataText).byteLength;
  for (const session of sessions) {
    options.signal?.throwIfAborted();
    if (!isEntityId(session.index.id) || ids.has(session.index.id))
      throw Error("会话标识无效或重复，请重新加载");
    ids.add(session.index.id);
    const body = JSON.stringify(toStoredSession(session), null, 2);
    total += new TextEncoder().encode(body).byteLength;
    if (total > (options.maxBytes ?? SESSION_BACKUP_MAX_BYTES))
      throw Error("会话备份超过 64 MiB，请分批导出");
    let member = session.index.id + ".json",
      suffix = 1;
    while (names.has(member.toLowerCase()))
      member = session.index.id + " (" + ++suffix + ").json";
    names.add(member.toLowerCase());
    sessionsDir.file(member, body);
  }
  const bytes = await zip.generateAsync(
    { type: "uint8array", compression: "DEFLATE" },
    (progress) => {
      options.signal?.throwIfAborted();
      options.progress?.(progress.percent / 100);
    }
  );
  if (bytes.length > (options.maxBytes ?? SESSION_BACKUP_MAX_BYTES))
    throw Error("会话备份超过 64 MiB，请分批导出");
  return bytes;
}

/** Stream each ZIP member through a shared byte budget, including dishonest size headers. */
export async function parseImportFile(
  fileData: ArrayBuffer | Uint8Array,
  work: SessionBackupWork = {}
): Promise<ParsedSessionImport> {
  const bytes =
    fileData instanceof Uint8Array ? fileData : new Uint8Array(fileData);
  const max = work.maxBytes ?? SESSION_BACKUP_MAX_BYTES;
  work.signal?.throwIfAborted();
  if (bytes.length > max) throw Error("会话导入文件超过 64 MiB，请分批导入");
  let first =
    bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  while ([9, 10, 13, 32].includes(bytes[first])) first++;
  if (bytes[first] === 123) {
    const parsed = parseSingleSessionJson(
      new TextDecoder("utf-8", { fatal: true }).decode(bytes)
    );
    return parsed;
  }
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(bytes);
  } catch {
    throw Error("导入文件不是受支持的 ZIP 备份或 JSON 会话");
  }
  const files = Object.values(zip.files);
  if (files.length > SESSION_BACKUP_MAX_SESSIONS * 2 + 2)
    throw Error("会话备份条目过多，请分批导入");
  let remaining = max;
  const decode = (file: JSZip.JSZipObject): Promise<string> =>
    new Promise((resolve, reject) => {
      const chunks: Uint8Array[] = [];
      // JSZip exposes this documented member; its distributed type omits it.
      const stream = (
        file as JSZip.JSZipObject & {
          internalStream(
            type: "uint8array"
          ): JSZip.JSZipStreamHelper<Uint8Array>;
        }
      ).internalStream("uint8array");
      let done = false;
      const stop = (error: unknown) => {
        if (done) return;
        done = true;
        stream.pause();
        work.signal?.removeEventListener("abort", abort);
        reject(error);
      };
      const abort = () => stop(work.signal?.reason ?? Error("导入已取消"));
      work.signal?.addEventListener("abort", abort, { once: true });
      if (work.signal?.aborted) return abort();
      stream
        .on("data", (chunk) => {
          if (done) return;
          remaining -= chunk.length;
          if (remaining < 0)
            return stop(Error("会话备份展开后超过 64 MiB，请分批导入"));
          chunks.push(chunk);
        })
        .on("error", stop)
        .on("end", () => {
          if (done) return;
          done = true;
          work.signal?.removeEventListener("abort", abort);
          try {
            const all = new Uint8Array(
              chunks.reduce((n, c) => n + c.length, 0)
            );
            let at = 0;
            for (const chunk of chunks) {
              all.set(chunk, at);
              at += chunk.length;
            }
            resolve(new TextDecoder("utf-8", { fatal: true }).decode(all));
          } catch (error) {
            reject(error);
          }
        })
        .resume();
    });
  const metadataFile = zip.file("metadata.json");
  const metadata = metadataFile
    ? (JSON.parse(await decode(metadataFile)) as SessionBackupMetadata)
    : null;
  if (
    metadata &&
    (!isRecord(metadata) ||
      metadata.format !== "aiohub-chat-session-backup" ||
      (metadata.version !== SINGLE_SESSION_BACKUP_VERSION &&
        metadata.version !== LEGACY_BACKUP_VERSION) ||
      !Array.isArray(metadata.sessions))
  )
    throw Error("会话备份元数据无效或版本暂未支持");
  const metadataMap = new Map(
    (metadata?.sessions ?? []).map((session) => [session.id, session])
  );
  const sessionFiles = files.filter(
    (file) => !file.dir && /^sessions\/[^/]+\.json$/i.test(file.name)
  );
  if (!sessionFiles.length || sessionFiles.length > SESSION_BACKUP_MAX_SESSIONS)
    throw Error("备份中需要包含 1 至 4096 个完整会话");
  const sessions: ExportableChatSession[] = [],
    ids = new Set<string>();
  for (const [index, file] of sessionFiles.entries()) {
    work.signal?.throwIfAborted();
    const raw = JSON.parse(await decode(file));
    const idFromFile = file.name.slice(9).replace(/\.json$/i, "");
    const normalized = normalizeSessionFile(raw, metadataMap.get(idFromFile));
    if (
      !normalized ||
      !isEntityId(normalized.index.id) ||
      ids.has(normalized.index.id)
    )
      throw Error("备份中的会话无效或标识重复，请检查原文件");
    ids.add(normalized.index.id);
    sessions.push(normalized);
    work.progress?.((index + 1) / sessionFiles.length);
  }
  return { metadata, sessions };
}

export function resolveConflicts(
  imported: ExportableChatSession[],
  strategy: SessionImportConflictStrategy,
  existingIds: Set<string>
): ResolvedSessionImport {
  const usedIds = new Set(existingIds);
  const sessions: ExportableChatSession[] = [];
  let skippedCount = 0;
  let renamedCount = 0;
  let overwrittenCount = 0;

  for (const session of imported) {
    const hasConflict = existingIds.has(session.index.id);

    if (hasConflict && strategy === "skip") {
      skippedCount++;
      continue;
    }

    if (hasConflict && strategy === "keep") {
      let newId = createSessionId();
      while (usedIds.has(newId)) {
        newId = createSessionId();
      }
      usedIds.add(newId);
      sessions.push({
        index: {
          ...session.index,
          id: newId,
          name: `${session.index.name} (导入副本)`,
        },
        detail: {
          ...session.detail,
          id: newId,
        },
      });
      renamedCount++;
      continue;
    }

    if (hasConflict && strategy === "overwrite") {
      overwrittenCount++;
    }

    usedIds.add(session.index.id);
    sessions.push(session);
  }

  return {
    sessions,
    importedCount: sessions.length,
    skippedCount,
    renamedCount,
    overwrittenCount,
  };
}
