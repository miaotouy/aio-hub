// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import type { Stats } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import {
  applicationPath,
  relativeApplicationPath,
} from "../../background-runtime/host/application-files";
import {
  canonicalPath,
  FileSecurity,
  withinPath,
} from "../../background-runtime/host/file-security";
import type { SessionDatabase } from "../chat/database";
import {
  FileReplacementJournals,
  type ReplacementRecord,
} from "../file-operator/transfer-journal";
import { publishFile, relocate } from "../file-operator/transfer";
import { ToolRuntimeError } from "../tools/types";
import type { OrphanWorkspaceRecord } from "./retained-orphans";
import type { RetainedInputRecord } from "./input-recovery";
import type { LegacyTransferRecord } from "./legacy-transfers";

const UUID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
export const ROOT = "backend/repository-restores/exports";
export const RETAINED_LIMITS = {
  maxFile: 256 * 1024 ** 2,
  maxTotal: 1024 ** 3,
  maxEntries: 20000,
  maxManifest: 16 * 1024 ** 2,
};
const WORKSPACE_LIMITS = {
  maxFile: 2 * 1024 ** 3,
  maxTotal: 4 * 1024 ** 3,
  maxEntries: 40000,
  maxManifest: 64 * 1024 ** 2,
};
export function limitsFor(record: {
  workspaceSource?: string;
  orphanSource?: string;
  inputSource?: string;
  legacySource?: string;
}) {
  return record.workspaceSource ||
    record.orphanSource ||
    record.inputSource ||
    record.legacySource
    ? WORKSPACE_LIMITS
    : RETAINED_LIMITS;
}
export interface Entry {
  name: string;
  directory: boolean;
  version: string;
  size?: number;
  sha256?: string;
}
export interface ExportRecord {
  legacySource?: string;
  inputSource?: string;
  orphanSource?: string;
  workspaceSource?: string;
  /** Trusted content-only receipt after physical workspaces have been handed off. */
  archive?: Entry[];
  operationId: string;
  siteId: string;
  directory: string;
  destinationPath: string;
  parentIdentity: string;
  acceptedAt: number;
  verifiedAt?: number;
  sources: { backup: Entry[]; stage: Entry[] };
  manifest: string;
}
export interface Site {
  record:
    | ReplacementRecord
    | OrphanWorkspaceRecord
    | RetainedInputRecord
    | LegacyTransferRecord;
  retainedAt: number;
  entries: Record<string, string | number | null>[];
}
function fail(message: string): never {
  throw new ToolRuntimeError("REPOSITORY_RECOVERY_EXPORT_REQUIRED", message);
}
export const identity = (s: Stats) => JSON.stringify([s.dev, s.ino]);
export const version = (s: Stats) =>
  JSON.stringify([s.dev, s.ino, s.size, s.mtimeMs, s.ctimeMs, s.mode]);
export async function stat(filename: string) {
  return fs.lstat(filename).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });
}
export async function direct(filename: string) {
  if (path.relative(filename, await canonicalPath(filename)))
    fail("另存路径包含重定向链接，请选择普通目录并重试");
}
/** Bounded streaming read with both open-handle and path identity checks. */
export async function tree(
  filename: string,
  limits = RETAINED_LIMITS
): Promise<Entry[]> {
  const entries: Entry[] = [];
  let total = 0;
  await direct(filename);
  if (!(await stat(filename))) return entries;
  const visit = async (current: string, name: string): Promise<void> => {
    if (entries.length >= limits.maxEntries)
      fail("保留现场条目过多，请先人工另存并核对");
    await direct(current);
    const before = await fs.lstat(current);
    if (before.isSymbolicLink() || (!before.isFile() && !before.isDirectory()))
      fail("保留现场或副本包含链接或特殊文件，请保留原件并检查该路径");
    const entry: Entry = {
      name,
      directory: before.isDirectory(),
      version: version(before),
    };
    entries.push(entry);
    if (before.isDirectory()) {
      for (const child of (await fs.readdir(current)).sort()) {
        relativeApplicationPath(child);
        await visit(
          path.join(current, child),
          name ? name + "/" + child : child
        );
      }
    } else {
      total += before.size;
      if (before.size > limits.maxFile || total > limits.maxTotal)
        fail("保留现场超过另存容量限制，请先人工另存并核对");
      const handle = await fs.open(current, "r");
      try {
        if (version(before) !== version(await handle.stat()))
          fail("读取期间文件已变化，请保留现场后重试");
        const hash = createHash("sha256"),
          buffer = Buffer.alloc(256 * 1024);
        let offset = 0;
        while (offset < before.size) {
          const { bytesRead } = await handle.read(
            buffer,
            0,
            Math.min(buffer.length, before.size - offset),
            offset
          );
          if (!bytesRead) fail("文件读取尚未完成，请保留现场后重试");
          hash.update(buffer.subarray(0, bytesRead));
          offset += bytesRead;
        }
        if (version(before) !== version(await handle.stat()))
          fail("读取期间文件已变化，请保留现场后重试");
        entry.size = before.size;
        entry.sha256 = hash.digest("hex");
      } finally {
        await handle.close();
      }
    }
    if (version(before) !== version(await fs.lstat(current)))
      fail("读取期间现场已变化，请保留原件后重试");
    await direct(current);
  };
  await visit(filename, "");
  return entries;
}
function content(entries: Entry[]) {
  return JSON.stringify(
    entries
      .map(({ name, directory, size, sha256 }) => ({
        name,
        directory,
        size,
        sha256,
      }))
      .sort((a, b) => a.name.localeCompare(b.name))
  );
}
export function packageEntries(saved: ExportRecord): Entry[] {
  if (saved.archive) return saved.archive;
  return [
    { name: "", directory: true, version: "" },
    ...(["backup", "stage"] as const).flatMap((bucket) =>
      saved.sources[bucket].map((entry) => ({
        ...entry,
        name: bucket + (entry.name ? "/" + entry.name : ""),
      }))
    ),
    {
      name: "recovery.json",
      directory: false,
      version: "",
      size: Buffer.byteLength(saved.manifest),
      sha256: createHash("sha256").update(saved.manifest).digest("hex"),
    },
  ];
}
export async function verify(
  filename: string,
  expected: Entry[],
  limits = RETAINED_LIMITS
) {
  const actual = await tree(filename, limits);
  if (content(actual) !== content(expected))
    fail(`副本内容与已受理记录不同，请保留原现场并检查 ${filename}`);
  return actual;
}

/** Export is deliberately copy-only. Its trusted receipt survives caller timeouts and host restart. */
export async function exportRetainedRecovery(
  root: string,
  db: SessionDatabase,
  site: Site,
  operationId: string,
  directory: string,
  checkLock: () => void,
  workspaceSource?: string
) {
  if (
    !UUID.test(operationId) ||
    typeof directory !== "string" ||
    !directory ||
    directory.includes("\0") ||
    !path.isAbsolute(directory)
  )
    fail("请选择有效的另存目录");
  directory = path.normalize(directory);
  await direct(directory);
  const parent = await stat(directory);
  const realRoot = await canonicalPath(root);
  if (
    !parent?.isDirectory() ||
    parent.isSymbolicLink() ||
    withinPath(directory, realRoot) ||
    withinPath(realRoot, directory)
  )
    fail("请选择应用数据目录以外的独立目录");
  const sourcePaths = {
    backup: site.record.directory,
    stage: site.record.stage,
  };
  const guardSources = async () => {
    checkLock();
    for (const filename of Object.values(sourcePaths)) {
      if (!withinPath(filename, root) || filename === root)
        fail("保留现场路径已变化，请保留记录并检查");
      await applicationPath(
        root,
        path.relative(root, filename).split(path.sep).join("/")
      );
    }
    if ("kind" in site.record && !workspaceSource) {
      if (
        identity(await fs.lstat(site.record.directory)) !==
          site.record.sourceIdentity ||
        identity(await fs.lstat(path.dirname(site.record.directory))) !==
          site.record.parentIdentity ||
        (await stat(site.record.stage))
      )
        fail("遗留工作目录身份已变化，请保留原记录并检查该路径");
    }
  };
  const row = db
    .prepare(
      "SELECT record FROM retained_recovery_exports WHERE operation_id=?"
    )
    .get(operationId);
  let saved: ExportRecord;
  const orphanSource =
    "kind" in site.record && site.record.kind === "orphan-workspace"
      ? site.record.sourceName
      : undefined;
  const inputSource =
    "kind" in site.record && site.record.kind === "import-input"
      ? site.record.sourceName
      : undefined;
  const legacySource =
    "kind" in site.record && site.record.kind === "legacy-transfer"
      ? site.record.sourceName
      : undefined;
  let limits = limitsFor({
    workspaceSource,
    orphanSource,
    inputSource,
    legacySource,
  });
  if (orphanSource && !workspaceSource && !row) {
    const record = site.record as OrphanWorkspaceRecord;
    await guardSources();
    if (
      identity(await fs.lstat(record.directory)) !== record.sourceIdentity ||
      identity(await fs.lstat(path.dirname(record.directory))) !==
        record.parentIdentity ||
      (await stat(record.stage))
    )
      fail("遗留工作目录身份已变化，请保留原记录并检查该路径");
    const { idleOrphanWorkspace } = await import("./retained-orphans");
    await idleOrphanWorkspace(root, record.sourceName);
  }
  const cleanup = db
    .prepare("SELECT record FROM retained_recovery_cleanup WHERE site_id=?")
    .get(site.record.id);
  if (
    workspaceSource &&
    (!cleanup || JSON.parse(String(cleanup.record)).phase !== "complete")
  )
    fail("请先完成原现场移交，再整理历史工作目录");
  if (
    cleanup &&
    !workspaceSource &&
    (!row || !JSON.parse(String(row.record)).verifiedAt)
  )
    fail("该现场已进入最终确认，请继续清理或查看已保存的副本");
  if (row) {
    saved = JSON.parse(String(row.record));
    limits = limitsFor(saved);
    if (!saved.verifiedAt && saved.workspaceSource !== workspaceSource)
      fail("该请求属于历史工作目录整理，请从原整理入口继续");
    if (
      saved.operationId !== operationId ||
      saved.siteId !== site.record.id ||
      saved.directory !== directory ||
      saved.destinationPath !==
        path.join(directory, "AIO-Recovery-" + operationId) ||
      saved.parentIdentity !== identity(parent)
    )
      fail("另存请求与已受理现场或目录不同，请刷新记录后继续");
  } else {
    await guardSources();
    const count = Number(
      db
        .prepare(
          "SELECT COUNT(*) AS count FROM retained_recovery_exports WHERE site_id=? AND json_extract(record,'$.workspaceSource') IS NULL"
        )
        .get(site.record.id)!.count
    );
    if (!workspaceSource && count >= 64)
      fail("该现场的另存记录已达到上限，请保留现有副本并检查原现场");
    const sources = {
      backup: await tree(sourcePaths.backup, limits),
      stage: await tree(sourcePaths.stage, limits),
    };
    const all = [...sources.backup, ...sources.stage];
    if (
      all.length > limits.maxEntries - 2 ||
      all.reduce((n, e) => n + (e.size ?? 0), 0) >
        limits.maxTotal - limits.maxManifest
    )
      fail("保留现场超过另存容量限制，请先人工另存并核对");
    saved = {
      operationId,
      ...(workspaceSource ? { workspaceSource } : {}),
      ...(orphanSource ? { orphanSource } : {}),
      ...(inputSource ? { inputSource } : {}),
      ...(legacySource ? { legacySource } : {}),
      siteId: site.record.id,
      directory,
      destinationPath: path.join(directory, "AIO-Recovery-" + operationId),
      parentIdentity: identity(parent),
      acceptedAt: Date.now(),
      sources,
      manifest: "",
    };
    saved.manifest =
      JSON.stringify(
        {
          format: workspaceSource
            ? "aio-recovery-workspace"
            : legacySource
              ? "aio-recovery-legacy-transfer"
              : inputSource
                ? "aio-recovery-input"
                : orphanSource
                  ? "aio-recovery-orphan"
                  : "aio-recovery-site",
          ...(orphanSource ? { orphanSource } : {}),
          ...(inputSource ? { inputSource } : {}),
          ...(legacySource ? { legacySource } : {}),
          ...(workspaceSource ? { workspaceSource } : {}),
          version: 1,
          operationId,
          siteId: saved.siteId,
          retainedAt: site.retainedAt,
          acceptedAt: saved.acceptedAt,
          targetPath: site.record.target,
          backupPath: site.record.directory,
          stagePath: site.record.stage,
          sources,
          record: site.record,
          entries: site.entries,
        },
        null,
        2
      ) + "\n";
    if (Buffer.byteLength(saved.manifest) > limits.maxManifest)
      fail("现场来源记录过大，请保留原记录并人工另存");
    await guardSources();
    checkLock();
    db.prepare("INSERT INTO retained_recovery_exports VALUES(?,?,?)").run(
      operationId,
      saved.siteId,
      JSON.stringify(saved)
    );
  }
  const workspace = path.join(root, ...ROOT.split("/"), operationId, "bundle");
  const guard = async (paths: string[] = []) => {
    checkLock();
    if (!saved.verifiedAt) {
      await guardSources();
      await applicationPath(root, ROOT + "/" + operationId + "/bundle");
    }
    await direct(directory);
    await direct(saved.destinationPath);
    const now = await fs.lstat(directory);
    if (
      !now.isDirectory() ||
      now.isSymbolicLink() ||
      identity(now) !== saved.parentIdentity
    )
      fail("另存目录身份已变化，请检查目的地后重试");
    for (const filename of paths) await direct(filename);
  };
  const expected = packageEntries(saved);
  await guard();
  // A lost response can be replayed without consulting the mutable original files.
  if (saved.verifiedAt) {
    await verify(saved.destinationPath, expected, limits);
    await guard();
    saved.verifiedAt = Date.now();
    db.prepare(
      "UPDATE retained_recovery_exports SET record=? WHERE operation_id=?"
    ).run(JSON.stringify(saved), operationId);
    return;
  }
  const journals = new FileReplacementJournals(
    root,
    undefined,
    ROOT + "/" + operationId + "/transfers"
  );
  try {
    for (const report of await journals.recover()) {
      if (report.error.code !== "FILE_TRANSFER_RECOVERED") throw report.error;
      await journals.acknowledge(report.id);
    }
    await guard();
    if (await stat(workspace)) {
      if (!(await fs.lstat(workspace)).isDirectory())
        fail("另存工作目录已变化，请保留现场并检查");
      // Known complete members can be reused; unknown data is never overwritten.
      const allowed = new Set([
        "recovery.json",
        ...(["backup", "stage"] as const).filter(
          (bucket) => saved.sources[bucket].length
        ),
      ]);
      if ((await fs.readdir(workspace)).some((name) => !allowed.has(name)))
        fail("另存工作目录包含新增内容，请保留现场并检查");
    } else await fs.mkdir(workspace, { recursive: true, mode: 0o700 });
    await guard();
    const access = {
      guard,
      security: new FileSecurity({
        sandboxMode: "whitelist",
        allowedDirectories: [root, directory],
        blackListRules: [],
        maxFileSize: limits.maxFile,
      }),
    };
    const context = {
      taskId: operationId,
      signal: new AbortController().signal,
      settings: {},
      reportProgress() {},
      async requestApproval() {
        throw new Error("另存操作已由用户确认");
      },
    };
    for (const bucket of ["backup", "stage"] as const) {
      const destination = path.join(workspace, bucket);
      if (await stat(destination))
        await verify(destination, saved.sources[bucket], limits);
      else if (saved.sources[bucket].length) {
        if (
          JSON.stringify(await tree(sourcePaths[bucket], limits)) !==
          JSON.stringify(saved.sources[bucket])
        )
          fail("保留现场在另存受理后有变化，请保留原件并重新选择目录另存");
        await relocate(
          "copy_file",
          sourcePaths[bucket],
          destination,
          false,
          access,
          context,
          journals
        );
        await verify(destination, saved.sources[bucket], limits);
        if (
          JSON.stringify(await tree(sourcePaths[bucket], limits)) !==
          JSON.stringify(saved.sources[bucket])
        )
          fail("复制期间原现场已变化，请保留两处内容并重新另存");
      }
    }
    const manifestPath = path.join(workspace, "recovery.json");
    if (!(await stat(manifestPath)))
      await publishFile(
        "write_file",
        manifestPath,
        Buffer.from(saved.manifest),
        null,
        access,
        context,
        journals
      );
    await verify(workspace, expected, limits);
    await guard();
    if (!(await stat(saved.destinationPath)))
      await relocate(
        "copy_file",
        workspace,
        saved.destinationPath,
        false,
        access,
        context,
        journals
      );
    await verify(saved.destinationPath, expected, limits);
    await guard();
    saved.verifiedAt = Date.now();
    db.prepare(
      "UPDATE retained_recovery_exports SET record=? WHERE operation_id=?"
    ).run(JSON.stringify(saved), operationId);
  } finally {
    await journals.close();
  }
}
