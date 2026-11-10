// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import {
  applicationPath,
  relativeApplicationPath,
} from "../../background-runtime/host/application-files";
import { withinPath } from "../../background-runtime/host/file-security";
import type { SessionDatabase } from "../chat/database";
import type { ReplacementInfo } from "../file-operator/transfer-journal";
import { removeOwnedEntries } from "../file-operator/transfer";
import { ToolRuntimeError } from "../tools/types";
import {
  ROOT,
  RETAINED_LIMITS,
  limitsFor,
  direct,
  identity,
  packageEntries,
  stat,
  tree,
  verify,
  version,
  type Entry,
  type ExportRecord,
  type Site,
} from "./retained-export";

interface Parent {
  path: string;
  identity: string;
}
interface Cleanup {
  operationId: string;
  phase: "sources" | "cache" | "complete";
  startedAt: number;
  completedAt?: number;
  bundlePath: string;
  parents: { backup: Parent; stage: Parent };
  cache: Entry[];
}
const buckets = ["backup", "stage"] as const;
function fail(message: string): never {
  throw new ToolRuntimeError("REPOSITORY_RECOVERY_CLEANUP_REQUIRED", message);
}
function numbers(entry: Entry): number[] {
  const values: unknown = JSON.parse(entry.version);
  if (
    !Array.isArray(values) ||
    values.length !== 6 ||
    !values.every(
      (value) => typeof value === "number" && Number.isFinite(value)
    )
  )
    fail("清理身份记录已损坏，请保留副本及恢复记录并检查");
  return values;
}
function directoryVersion(entry: Entry) {
  const [dev, ino, , , , mode] = numbers(entry);
  return JSON.stringify([dev, ino, mode]);
}
export function entriesMap(entries: Entry[]) {
  if (!Array.isArray(entries) || entries.length > 40000)
    fail("清理条目记录已损坏，请保留恢复记录并检查");
  const map = new Map<string, Entry>();
  for (const entry of entries) {
    if (
      !entry ||
      typeof entry.name !== "string" ||
      typeof entry.directory !== "boolean" ||
      map.has(entry.name)
    )
      fail("清理条目记录已损坏，请保留恢复记录并检查");
    if (entry.name) relativeApplicationPath(entry.name);
    numbers(entry);
    if (
      !entry.directory &&
      (!Number.isSafeInteger(entry.size) ||
        entry.size! < 0 ||
        !/^[a-f0-9]{64}$/.test(entry.sha256 ?? ""))
    )
      fail("清理内容记录已损坏，请保留恢复记录并检查");
    if (
      entry.name &&
      !map.get(
        entry.name.includes("/")
          ? entry.name.slice(0, entry.name.lastIndexOf("/"))
          : ""
      )?.directory
    )
      fail("清理目录记录已损坏，请保留恢复记录并检查");
    map.set(entry.name, entry);
  }
  return map;
}
/** Missing entries are checkpoints already consumed by a prior attempt; new or changed entries remain protected. */
export async function remaining(
  filename: string,
  expected: Entry[],
  limits = RETAINED_LIMITS
) {
  const known = entriesMap(expected),
    actual = await tree(filename, limits);
  for (const entry of actual) {
    const old = known.get(entry.name);
    if (
      !old ||
      old.directory !== entry.directory ||
      (entry.directory
        ? directoryVersion(old) !== directoryVersion(entry)
        : old.version !== entry.version ||
          old.size !== entry.size ||
          old.sha256 !== entry.sha256)
    )
      fail(`现场有新增、替换或修改内容，已保留剩余文件，请检查 ${filename}`);
  }
  const present = new Set(actual.map((entry) => entry.name));
  return expected.filter((entry) => present.has(entry.name));
}
export function owned(filename: string, entries: Entry[]) {
  return new Map(
    entries.map((entry) => {
      const [dev, ino, size, mtimeMs, ctimeMs, mode] = numbers(entry);
      const info: ReplacementInfo = {
        dev,
        ino,
        size,
        mtimeMs,
        ctimeMs,
        mode,
        atimeMs: 0,
        directory: entry.directory,
      };
      return [
        entry.name ? path.join(filename, ...entry.name.split("/")) : filename,
        info,
      ];
    })
  );
}
/** Check the matching rescue file and its ancestor identities immediately before consuming an owned entry. */
export async function stableCopy(
  root: string,
  relative: string,
  snapshot: Map<string, Entry>
) {
  const segments = relative ? relative.split("/") : [];
  for (let length = 0; length <= segments.length; length++) {
    const name = segments.slice(0, length).join("/"),
      expected = snapshot.get(name),
      filename = path.join(root, ...segments.slice(0, length));
    await direct(filename);
    const current = await stat(filename);
    if (
      !expected ||
      !current ||
      current.isSymbolicLink() ||
      current.isDirectory() !== expected.directory ||
      (!current.isDirectory() && !current.isFile())
    )
      fail(`核对过的副本路径已变化，请保留剩余现场并检查 ${root}`);
    if (
      expected.directory
        ? directoryVersion(expected) !==
          directoryVersion({ ...expected, version: version(current) })
        : expected.version !== version(current)
    )
      fail(`核对过的副本内容已变化，请保留剩余现场并检查 ${root}`);
  }
}
async function parent(filename: string): Promise<Parent> {
  const directory = path.dirname(filename);
  await direct(directory);
  const info = await fs.lstat(directory);
  if (!info.isDirectory() || info.isSymbolicLink())
    fail("原现场父目录已变化，请检查路径后重试");
  return { path: directory, identity: identity(info) };
}

/** Durable, explicit ownership transfer. Original import records remain terminal after physical cleanup. */
export async function finishRetainedRecovery(
  root: string,
  db: SessionDatabase,
  site: Site,
  operationId: string,
  checkLock: () => void,
  workspace = false
) {
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(operationId))
    fail("请刷新副本记录后重新确认清理");
  const table = workspace
    ? "retained_recovery_workspace_cleanup"
    : "retained_recovery_cleanup";
  const column = workspace ? "operation_id" : "site_id";
  const key = workspace ? operationId : site.record.id;
  const old = db
    .prepare(
      "SELECT operation_id,record FROM " + table + " WHERE " + column + "=?"
    )
    .get(key);
  let cleanup: Cleanup | undefined = old
    ? JSON.parse(String(old.record))
    : undefined;
  if (
    old &&
    (old.operation_id !== operationId || cleanup!.operationId !== operationId)
  )
    fail("该现场已有另一份副本进入清理，请刷新后继续原确认");
  if (
    cleanup &&
    (typeof cleanup !== "object" ||
      !cleanup.parents ||
      !cleanup.parents.backup ||
      !cleanup.parents.stage ||
      !Array.isArray(cleanup.cache))
  )
    fail("清理阶段记录已损坏，请保留恢复记录并检查");
  // A completed receipt is historical acknowledgement, never authority to delete newly created files.
  if (cleanup?.phase === "complete") return;
  const row = db
    .prepare(
      "SELECT site_id,record FROM retained_recovery_exports WHERE operation_id=?"
    )
    .get(operationId);
  if (!row || row.site_id !== site.record.id)
    fail("请先为该现场另存并核对副本");
  const saved: ExportRecord = JSON.parse(String(row.record));
  if (
    !saved.verifiedAt ||
    saved.siteId !== site.record.id ||
    saved.operationId !== operationId ||
    typeof saved.directory !== "string" ||
    !path.isAbsolute(saved.directory) ||
    saved.destinationPath !==
      path.join(saved.directory, "AIO-Recovery-" + operationId)
  )
    fail("副本尚未完成核对，请先继续另存并核对");
  if (saved.archive) fail("该副本已归档，请刷新完成记录后核对");
  if (!!saved.workspaceSource !== workspace)
    fail("清理请求与现场类型不同，请从原入口继续");
  const limits = limitsFor(saved);
  for (const bucket of buckets) entriesMap(saved.sources[bucket]);
  const sourcePaths = {
    backup: site.record.directory,
    stage: site.record.stage,
  };
  const bundlePath = await applicationPath(
    root,
    ROOT + "/" + operationId + "/bundle"
  );
  const expected = packageEntries(saved);
  const guard = async () => {
    checkLock();
    for (const filename of Object.values(sourcePaths)) {
      if (!withinPath(filename, root) || filename === root)
        fail("原现场路径已变化，请保留记录并检查");
      await applicationPath(
        root,
        path.relative(root, filename).split(path.sep).join("/")
      );
    }
    await applicationPath(root, ROOT + "/" + operationId + "/bundle");
    await direct(saved.directory);
    await direct(saved.destinationPath);
    const outputParent = await fs.lstat(saved.directory);
    if (
      !outputParent.isDirectory() ||
      outputParent.isSymbolicLink() ||
      identity(outputParent) !== saved.parentIdentity
    )
      fail("目的目录身份已变化，请保留原现场和救援副本并检查");
    if (cleanup)
      for (const bucket of buckets) {
        const expectedParent = cleanup.parents[bucket];
        if (expectedParent.path !== path.dirname(sourcePaths[bucket]))
          fail("原现场父目录记录已损坏，请保留恢复记录并检查");
        await direct(expectedParent.path);
        const current = await fs.lstat(expectedParent.path);
        if (
          !current.isDirectory() ||
          current.isSymbolicLink() ||
          identity(current) !== expectedParent.identity
        )
          fail("原现场父目录身份已变化，请保留剩余文件并检查");
      }
  };
  const absent = async () => {
    for (const filename of Object.values(sourcePaths))
      if (await stat(filename))
        fail(`原现场仍有内容，已保留救援副本，请检查 ${filename}`);
  };
  await guard();
  if (!cleanup) {
    const parents = {
      backup: await parent(sourcePaths.backup),
      stage: await parent(sourcePaths.stage),
    };
    await verify(saved.destinationPath, expected, limits);
    const cache = await verify(bundlePath, expected, limits);
    for (const bucket of buckets)
      if (
        JSON.stringify(await tree(sourcePaths[bucket], limits)) !==
        JSON.stringify(saved.sources[bucket])
      )
        fail("原现场在另存后已有变化，请另存新副本后重新确认清理");
    cleanup = {
      operationId,
      phase: "sources",
      startedAt: Date.now(),
      bundlePath,
      parents,
      cache,
    };
    await guard();
    db.prepare(
      workspace
        ? "INSERT INTO retained_recovery_workspace_cleanup VALUES(?,?)"
        : "INSERT INTO retained_recovery_cleanup VALUES(?,?,?)"
    ).run(
      ...(workspace
        ? [operationId, JSON.stringify(cleanup)]
        : [site.record.id, operationId, JSON.stringify(cleanup)])
    );
  }
  if (
    cleanup.bundlePath !== bundlePath ||
    !["sources", "cache"].includes(cleanup.phase)
  )
    fail("清理阶段记录已损坏，请保留恢复记录并检查");
  entriesMap(cleanup.cache);
  const expectedCache = new Map(expected.map((entry) => [entry.name, entry]));
  if (
    cleanup.cache.length !== expected.length ||
    cleanup.cache.some((entry) => {
      const known = expectedCache.get(entry.name);
      return (
        !known ||
        entry.directory !== known.directory ||
        entry.size !== known.size ||
        entry.sha256 !== known.sha256
      );
    })
  )
    fail("工作副本清理记录与可信来源不同，请保留剩余文件和恢复记录并检查");
  const save = () => {
    checkLock();
    db.prepare("UPDATE " + table + " SET record=? WHERE " + column + "=?").run(
      JSON.stringify(cleanup),
      key
    );
  };
  if (cleanup.phase === "sources") {
    // Keep a complete private rescue until every original path has been consumed.
    const destinationSnapshot = entriesMap(
      await verify(saved.destinationPath, expected, limits)
    );
    await verify(bundlePath, expected, limits);
    const cache = await remaining(bundlePath, cleanup.cache, limits);
    if (cache.length !== cleanup.cache.length)
      fail(`应用内救援副本尚未完整，请保留原现场并检查 ${bundlePath}`);
    const cacheSnapshot = entriesMap(cleanup.cache);
    const pending = {
      backup: await remaining(sourcePaths.backup, saved.sources.backup, limits),
      stage: await remaining(sourcePaths.stage, saved.sources.stage, limits),
    };
    await guard();
    for (const bucket of buckets) {
      const complete = await removeOwnedEntries(
        owned(sourcePaths[bucket], pending[bucket]),
        async (paths) => {
          await guard();
          for (const filename of paths ?? []) {
            const name = path
              .relative(sourcePaths[bucket], filename)
              .split(path.sep)
              .join("/");
            const relative = bucket + (name ? "/" + name : "");
            await stableCopy(
              saved.destinationPath,
              relative,
              destinationSnapshot
            );
            await stableCopy(bundlePath, relative, cacheSnapshot);
          }
        }
      );
      if (!complete)
        fail(
          `原现场有新增或修改内容，已保留救援副本，请检查 ${sourcePaths[bucket]}`
        );
    }
    await guard();
    await absent();
    await verify(saved.destinationPath, expected, limits);
    await verify(bundlePath, expected, limits);
    cleanup.phase = "cache";
    save();
  }
  await guard();
  await absent();
  const destinationSnapshot = entriesMap(
    await verify(saved.destinationPath, expected, limits)
  );
  const cache = await remaining(bundlePath, cleanup.cache, limits);
  const complete = await removeOwnedEntries(
    owned(bundlePath, cache),
    async (paths) => {
      await guard();
      await absent();
      for (const filename of paths ?? []) {
        const relative = path
          .relative(bundlePath, filename)
          .split(path.sep)
          .join("/");
        await stableCopy(saved.destinationPath, relative, destinationSnapshot);
      }
    }
  );
  if (!complete || (await stat(bundlePath)))
    fail(`工作副本仍有新增或修改内容，请保留剩余文件并检查 ${bundlePath}`);
  await guard();
  await absent();
  await verify(saved.destinationPath, expected, limits);
  cleanup.phase = "complete";
  cleanup.completedAt = Date.now();
  save();
}
