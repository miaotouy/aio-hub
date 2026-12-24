// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import {
  assertFileReplacementSupported,
  captureFileMetadata,
  type FileMetadataSnapshot,
} from "./metadata";
import type { Stats } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import {
  FileSecurity,
  canonicalPath,
  withinPath,
} from "../../background-runtime/host/file-security";
import {
  ToolRuntimeError,
  ToolRecoveryError,
  type ToolCallContext,
} from "../tools/types";

import type {
  FileReplacementJournals,
  ReplacementOperation,
  ReplacementInfo,
  ReplacementEntries,
  ReplacementBucket,
} from "./transfer-journal";

import { relativeApplicationPath } from "../../background-runtime/host/application-files";

import {
  planTransferParents,
  createTransferParents,
  inspectTransferParents,
  removeTransferParents,
} from "./transfer-parents";

interface PathAccess {
  guard(paths?: string[]): Promise<void>;
}
interface TransferAccess extends PathAccess {
  security: FileSecurity;
  paths?: ReadonlyMap<string, string>;
}
type Info = Pick<
  Stats,
  | "dev"
  | "ino"
  | "size"
  | "mtimeMs"
  | "ctimeMs"
  | "atimeMs"
  | "mode"
  | "isDirectory"
>;
interface Entry {
  info: Info;
  directory: boolean;
}
type Snapshot = Map<string, Entry>;
function savedInfo(info: Info): ReplacementInfo {
  return {
    dev: info.dev,
    ino: info.ino,
    size: info.size,
    mtimeMs: info.mtimeMs,
    ctimeMs: info.ctimeMs,
    atimeMs: info.atimeMs,
    mode: info.mode,
    directory: info.isDirectory(),
  };
}
function savedSnapshot(entries: Map<string, ReplacementInfo>): Snapshot {
  return new Map(
    [...entries].map(([filename, info]) => [
      filename,
      {
        directory: info.directory,
        info: {
          ...info,
          isDirectory: () => info.directory,
        },
      },
    ])
  );
}
function checkpoint(
  operation: ReplacementOperation | undefined,
  bucket: ReplacementBucket,
  snapshot: Snapshot
) {
  operation?.snapshot(
    bucket,
    [...snapshot].map(([filename, entry]) => [filename, savedInfo(entry.info)])
  );
}
type PublishCheckpoint = (
  published: Snapshot,
  staged: Snapshot,
  filename: string,
  source: string
) => void;
function publicationCheckpoint(
  operation: ReplacementOperation | undefined,
  bucket: "published" | "rollback",
  sourceBucket: "staged" | "previous"
): PublishCheckpoint | undefined {
  if (!operation) return;
  return (published, staged, filename, source) => {
    const entry = published.get(filename);
    if (entry) operation.remember(bucket, filename, savedInfo(entry.info));
    const remaining = staged.get(source);
    if (remaining)
      operation.remember(sourceBucket, source, savedInfo(remaining.info));
    else operation.forget(sourceBucket, source);
  };
}
const version = (info: Info) =>
  JSON.stringify([info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs]);
const identity = (info: Info) =>
  JSON.stringify([info.dev, info.ino, info.isDirectory()]);
async function stat(filename: string) {
  return fs.lstat(filename).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
}
function changed(message = "文件在操作期间发生变化，请重试"): never {
  throw new ToolRuntimeError("FILE_CHANGED", message);
}
function sameFile(a: Info, b: Info) {
  return (
    identity(a) === identity(b) && a.size === b.size && a.mtimeMs === b.mtimeMs
  );
}
/** Close the writer before trusting server timestamps; callers still verify bytes and metadata. */
async function reopenCompletedFile(
  filename: string,
  writer: Awaited<ReturnType<typeof fs.open>>,
  expected: Stats,
  readOnly = false
) {
  await writer.sync();
  await writer.close();
  const reader = await fs.open(
    filename,
    process.platform === "win32" && !readOnly ? "r+" : "r"
  );
  try {
    const actual = await reader.stat();
    if (
      identity(actual) !== identity(expected) ||
      actual.size !== expected.size ||
      actual.mode !== expected.mode ||
      actual.uid !== expected.uid ||
      actual.gid !== expected.gid
    )
      changed("写入完成后的文件已被替换或修改");
    return reader;
  } catch (error) {
    await reader.close();
    throw error;
  }
}
async function preserveMetadata(
  metadata: FileMetadataSnapshot,
  filename: string,
  expected: Info,
  access: PathAccess
) {
  await access.guard([filename]);
  if (version(await fs.lstat(filename)) !== version(expected))
    changed("元数据目标在应用前发生变化");
  await metadata.apply(filename);
  await access.guard([filename]);
  const actual = await fs.lstat(filename);
  if (!sameFile(expected, actual)) changed("元数据目标在应用期间被替换或修改");
  return actual;
}
async function remember(filename: string, snapshot: Snapshot) {
  const info = await fs.lstat(filename);
  snapshot.set(filename, { info, directory: info.isDirectory() });
  return info;
}
async function verify(
  snapshot: Snapshot,
  access: PathAccess,
  published = false
) {
  for (const [filename, entry] of snapshot) {
    await access.guard([filename]);
    const current = await stat(filename);
    if (
      !current ||
      (published && entry.directory
        ? identity(current) !== identity(entry.info)
        : version(current) !== version(entry.info))
    )
      changed();
  }
}
/** Remove only entries still owned by this snapshot. New children survive; directories are removed only when empty. */
async function removeOwned(
  snapshot: Snapshot,
  guard?: TransferAccess["guard"]
) {
  let complete = true;
  for (const [filename, entry] of [...snapshot].reverse()) {
    if (guard) await guard([filename]);
    // Replacing a parent at the same pathname must not redirect cleanup into a different tree.
    let parentsIntact = true;
    for (let parent = path.dirname(filename); ; parent = path.dirname(parent)) {
      const original = snapshot.get(parent);
      if (original?.directory) {
        const current = await stat(parent);
        if (!current || identity(current) !== identity(original.info)) {
          parentsIntact = false;
          break;
        }
      }
      if (path.dirname(parent) === parent) break;
    }
    if (!parentsIntact || (await canonicalPath(filename)) !== filename) {
      complete = false;
      continue;
    }
    const current = await stat(filename);
    if (!current) continue;
    if (
      entry.directory
        ? identity(current) !== identity(entry.info)
        : version(current) !== version(entry.info)
    ) {
      complete = false;
      continue;
    }
    try {
      if (entry.directory) await fs.rmdir(filename);
      else await fs.unlink(filename);
    } catch (error) {
      if (
        !["ENOENT", "ENOTEMPTY", "EEXIST"].includes(
          (error as NodeJS.ErrnoException).code ?? ""
        )
      )
        throw error;
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") complete = false;
    }
  }
  return complete;
}
/** Repository finalization supplies a durable, preverified ownership snapshot. */
export function removeOwnedEntries(
  entries: Map<string, ReplacementInfo>,
  guard: TransferAccess["guard"]
) {
  return removeOwned(savedSnapshot(entries), guard);
}
interface DirectoryCopyLayout {
  excluded: ReadonlySet<string>;
  flatten: ReadonlySet<string>;
}
async function copyTree(
  source: string,
  destination: string,
  access: TransferAccess,
  context: ToolCallContext,
  original: Snapshot,
  staged: Snapshot,
  operation?: ReplacementOperation,
  layout?: DirectoryCopyLayout
) {
  await access.guard([source, destination]);
  const info = await fs.lstat(source);
  if (info.isSymbolicLink())
    throw new ToolRuntimeError(
      "FILE_LINK_UNSUPPORTED",
      "目录包含符号链接，请单独处理该链接"
    );
  // A collapsed directory still participates in source verification. Its parent
  // owns the staged directory and settles its metadata after all children.
  const flatten = layout?.flatten.has(source);
  if (flatten && !info.isDirectory()) changed();
  const metadata = await captureFileMetadata(source);
  try {
    if (version(await fs.lstat(source)) !== version(info)) changed();
    original.set(source, { info, directory: info.isDirectory() });
    if (info.isDirectory()) {
      if (!flatten) {
        await fs.mkdir(destination);
        const created = await remember(destination, staged);
        operation?.remember("staged", destination, savedInfo(created));
      }
      for (const name of (await fs.readdir(source)).sort()) {
        context.signal.throwIfAborted();
        const child = path.join(source, name);
        if (
          layout?.excluded.has(
            process.platform === "win32" ? child.toLowerCase() : child
          )
        )
          continue;
        await copyTree(
          child,
          layout?.flatten.has(child)
            ? destination
            : path.join(destination, name),
          access,
          context,
          original,
          staged,
          operation,
          layout
        );
      }
      if (flatten) return;
    } else if (info.isFile()) {
      access.security.ensureSize(info.size);
      await fs.copyFile(source, destination, fs.constants.COPYFILE_EXCL);
      // CopyFile can inherit a read-only source bit. The new staged file is ours; restore the captured bit after metadata writes.
      if (process.platform === "win32" && (info.mode & 0o200) === 0)
        await fs.chmod(destination, 0o600);
      const created = await remember(destination, staged);
      operation?.remember("staged", destination, savedInfo(created));
      // Reopening and syncing settles a network provider's client-side copy timestamps
      // before they become the metadata/concurrent-edit baseline.
      const copy = await fs.open(
        destination,
        process.platform === "win32" ? "r+" : "r"
      );
      try {
        await copy.sync();
      } finally {
        await copy.close();
      }
    } else
      throw new ToolRuntimeError(
        "INVALID_FILE",
        "目录中包含特殊文件，请单独处理"
      );
    await access.guard([source, destination]);
    const beforeMetadata = await fs.lstat(destination);
    if (identity(beforeMetadata) !== identity(staged.get(destination)!.info))
      changed();
    await preserveMetadata(metadata, destination, beforeMetadata, access);
    await fs.utimes(destination, info.atime, info.mtime);
    const complete = await remember(destination, staged);
    operation?.remember("staged", destination, savedInfo(complete));
    if (version(await fs.lstat(source)) !== version(info))
      changed("源文件或目录在复制期间发生变化，请重试");
    await access.guard([source, destination]);
  } finally {
    metadata.dispose();
  }
}
const linkUnavailable = (error: unknown) =>
  ["ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EXDEV", "EPERM"].includes(
    (error as NodeJS.ErrnoException).code ?? ""
  );
/** A separate handle claims the destination exclusively on filesystems without hardlinks.
 * Until the complete copy has been checked, only its empty-file identity is owned by cleanup.
 * An interrupted or externally modified partial file is retained with its recovery paths.
 */
async function copyExclusive(
  source: string,
  target: string,
  info: Info,
  access: PathAccess,
  published: Snapshot,
  staged: Snapshot,
  onPublished?: PublishCheckpoint
): Promise<Info> {
  await access.guard([source, target]);
  const input = await fs.open(source, "r");
  let metadata: FileMetadataSnapshot | undefined;
  try {
    if (version(await input.stat()) !== version(info))
      changed("待发布文件已变化");
    metadata = await captureFileMetadata(source);
    if (version(await input.stat()) !== version(info)) changed();
    let output = await fs.open(target, "wx+", 0o600);
    try {
      let expected = await output.stat();
      if (!expected.isFile() || expected.size !== 0)
        changed("独占发布文件已变化");
      published.set(target, { info: expected, directory: false });
      onPublished?.(published, staged, target, source);
      const bytes = Buffer.alloc(256 * 1024),
        hash = createHash("sha256");
      let position = 0;
      while (position < info.size) {
        await access.guard([source, target]);
        const { bytesRead } = await input.read(
          bytes,
          0,
          Math.min(bytes.length, info.size - position),
          position
        );
        if (!bytesRead) changed("待发布文件在复制期间变化");
        hash.update(bytes.subarray(0, bytesRead));
        let written = 0;
        while (written < bytesRead) {
          if (version(await output.stat()) !== version(expected))
            changed("复制中的目标已被其他程序修改");
          const { bytesWritten } = await output.write(
            bytes,
            written,
            bytesRead - written,
            position + written
          );
          if (!bytesWritten)
            throw new ToolRuntimeError(
              "FILE_COPY_FAILED",
              "文件写入未完成，请检查剩余空间后重试"
            );
          written += bytesWritten;
          expected = await output.stat();
          if (expected.size !== position + written)
            changed("复制中的目标大小已变化");
        }
        position += bytesRead;
      }
      if (version(await output.stat()) !== version(expected))
        changed("复制中的目标已被其他程序修改");
      await access.guard([source, target]);
      output = await reopenCompletedFile(target, output, expected);
      expected = await output.stat();
      await preserveMetadata(metadata, target, expected, access);
      await output.utimes(info.atimeMs / 1000, info.mtimeMs / 1000);
      output = await reopenCompletedFile(
        target,
        output,
        await output.stat(),
        true
      );
      expected = await output.stat();
      if (expected.size !== info.size) changed("发布副本大小已变化");
      const actual = createHash("sha256");
      position = 0;
      while (position < info.size) {
        await access.guard([source, target]);
        const { bytesRead } = await output.read(
          bytes,
          0,
          Math.min(bytes.length, info.size - position),
          position
        );
        if (!bytesRead) changed("发布副本校验未完成");
        actual.update(bytes.subarray(0, bytesRead));
        position += bytesRead;
      }
      if (
        actual.digest("hex") !== hash.digest("hex") ||
        version(await output.stat()) !== version(expected)
      )
        changed("发布副本已被其他程序修改");
      if (
        version(await input.stat()) !== version(info) ||
        version(await fs.lstat(source)) !== version(info)
      )
        changed("待发布文件在复制期间变化");
      await access.guard([source, target]);
      if (version(await fs.lstat(target)) !== version(expected))
        changed("发布路径已被其他程序替换");
      return expected;
    } finally {
      await output.close();
    }
  } finally {
    metadata?.dispose();
    await input.close();
  }
}
/** CIFS can refresh leased inode times when creating hardlink aliases; use the verified copy path. */
async function requiresExclusiveCopy(filename: string) {
  if (process.platform !== "linux") return false;
  const type = (await fs.statfs(filename)).type >>> 0;
  return type === 0xff534d42 || type === 0xfe534d42;
}
/** mkdir, hardlink or exclusive handle creation claims each destination, including descendants. */
async function publishTree(
  stage: string,
  target: string,
  access: PathAccess,
  published: Snapshot,
  staged: Snapshot,
  consume = true,
  onPublished?: PublishCheckpoint
) {
  await access.guard([stage, target]);
  const info = await fs.lstat(stage);
  const expected = staged.get(stage);
  if (
    !expected ||
    (expected.directory
      ? identity(info) !== identity(expected.info)
      : !sameFile(info, expected.info))
  )
    changed("暂存内容有新增或修改，请检查保留现场");
  if (info.isDirectory()) {
    const metadata = await captureFileMetadata(stage);
    try {
      // The private stage must allow child removal even when the source directory is read-only.
      // Capture first so the published directory still receives the original mode and ACL.
      if (
        consume &&
        process.platform !== "win32" &&
        (info.mode & 0o700) !== 0o700
      ) {
        await fs.chmod(stage, (info.mode & 0o7777) | 0o700);
        await remember(stage, staged);
      }
      await fs.mkdir(target, { mode: 0o700 });
      await remember(target, published);
      onPublished?.(published, staged, target, stage);
      for (const name of (await fs.readdir(stage)).sort())
        await publishTree(
          path.join(stage, name),
          path.join(target, name),
          access,
          published,
          staged,
          consume,
          onPublished
        );
      await access.guard([stage, target]);
      const beforeMetadata = await fs.lstat(target);
      if (identity(beforeMetadata) !== identity(published.get(target)!.info))
        changed();
      await preserveMetadata(metadata, target, beforeMetadata, access);
      await fs.utimes(target, info.atime, info.mtime);
      await remember(target, published);
      onPublished?.(published, staged, target, stage);
    } finally {
      metadata.dispose();
    }
  } else {
    if (!info.isFile())
      throw new ToolRuntimeError(
        "FILE_LINK_UNSUPPORTED",
        "目录包含链接或特殊文件，请单独处理"
      );
    let copied: Info | undefined,
      linked = false;
    if (!(await requiresExclusiveCopy(stage))) {
      try {
        await fs.link(stage, target);
        linked = true;
      } catch (error) {
        if (!linkUnavailable(error)) throw error;
      }
    }
    if (!linked) {
      copied = await copyExclusive(
        stage,
        target,
        info,
        access,
        published,
        staged,
        onPublished
      );
    }
    const stagedInfo = await fs.lstat(stage);
    if (
      copied
        ? version(info) !== version(stagedInfo)
        : !sameFile(info, stagedInfo)
    )
      changed();
    staged.set(stage, { info: stagedInfo, directory: false });
    const targetInfo = await fs.lstat(target);
    if (
      copied
        ? version(copied) !== version(targetInfo)
        : !sameFile(info, targetInfo)
    )
      changed();
    published.set(target, { info: targetInfo, directory: false });
    if (consume) {
      await fs.unlink(stage);
      staged.delete(stage);
    }
    const latest = await fs.lstat(target);
    if (
      copied
        ? version(targetInfo) !== version(latest)
        : !sameFile(targetInfo, latest)
    )
      changed();
    published.set(target, { info: latest, directory: false });
    onPublished?.(published, staged, target, stage);
  }
}

/** Capture the complete old target before displacing it; descendant rules apply to every entry. */
async function captureTree(
  filename: string,
  access: PathAccess,
  snapshot: Snapshot
) {
  await access.guard([filename]);
  const info = await remember(filename, snapshot);
  if (!info.isDirectory() && !info.isFile())
    throw new ToolRuntimeError(
      "FILE_LINK_UNSUPPORTED",
      "目录包含链接或特殊文件，请单独处理"
    );
  if (info.isDirectory())
    for (const name of (await fs.readdir(filename)).sort())
      await captureTree(path.join(filename, name), access, snapshot);
  if (version(await fs.lstat(filename)) !== version(info)) changed();
}

/** Same-volume holding area. Its original tree remains recoverable until the new target is verified. */
class HeldTarget {
  readonly backup: string;
  readonly container: Snapshot = new Map();
  entries: Snapshot = new Map();
  moved = false;
  constructor(
    readonly target: string,
    readonly directory: string,
    private readonly parentInfo: Info
  ) {
    this.backup = path.join(directory, "previous");
  }
  static async create(
    target: string,
    access: TransferAccess,
    directory?: string
  ) {
    const parent = path.dirname(target);
    await access.guard([parent]);
    const parentInfo = await fs.lstat(parent);
    const holding =
      directory ??
      path.join(
        parent,
        "." +
          path.basename(target) +
          ".aio-" +
          crypto.randomUUID() +
          ".previous"
      );
    await access.guard([holding]);
    await fs.mkdir(holding, { mode: 0o700 });
    const held = new HeldTarget(target, holding, parentInfo);
    await remember(holding, held.container);
    return held;
  }
  /** Compensation ignores cancellation but stays inside the original physical parent and holding area. */
  private recoveryAccess: PathAccess = {
    guard: async (paths = []) => {
      const parent = path.dirname(this.target),
        current = await stat(parent);
      if (!current || identity(current) !== identity(this.parentInfo))
        changed("目标父目录已变化");
      const container = await stat(this.directory);
      if (
        !container ||
        identity(container) !==
          identity(this.container.get(this.directory)!.info)
      )
        changed("旧目标保护区已变化");
      for (const filename of [parent, this.directory, ...paths])
        if ((await canonicalPath(filename)) !== filename)
          changed("恢复路径已变化");
    },
  };
  async displace(snapshot: Snapshot, access: TransferAccess) {
    await verify(snapshot, access);
    await access.guard([this.target, this.directory, this.backup]);
    await this.recoveryAccess.guard();
    await fs.rename(this.target, this.backup);
    this.moved = true;
    for (const [filename, entry] of snapshot)
      this.entries.set(
        path.join(this.backup, path.relative(this.target, filename)),
        entry
      );
    // Renaming changes only the root ctime; keep all descendant versions exact.
    const before = this.entries.get(this.backup)!,
      after = await fs.lstat(this.backup);
    if (!sameFile(before.info, after)) changed("旧目标在交接期间变化");
    this.entries.set(this.backup, {
      info: after,
      directory: after.isDirectory(),
    });
    await verify(this.entries, this.recoveryAccess);
  }
  async discard(snapshot = this.entries) {
    await this.recoveryAccess.guard();
    await verify(snapshot, this.recoveryAccess);
    if (!(await removeOwned(snapshot))) changed("旧目标保护区有新增或修改内容");
    if (!(await removeOwned(this.container)))
      changed("旧目标保护区仍有其他内容");
    this.moved = false;
  }
  async restore(operation?: ReplacementOperation) {
    await this.recoveryAccess.guard([this.backup, this.target]);
    if (await stat(this.target))
      changed("目标路径已有其他内容，旧目标已保留在保护区");
    const root = await stat(this.backup),
      expected = this.entries.get(this.backup);
    if (!root || !expected || identity(root) !== identity(expected.info))
      changed("旧目标保护区已变化");
    const original: Snapshot = new Map(),
      restored: Snapshot = new Map();
    // Include edits made through already-open handles while the target was displaced.
    await captureTree(this.backup, this.recoveryAccess, original);
    await verify(original, this.recoveryAccess);
    checkpoint(operation, "previous", original);
    operation?.phase("restoring");
    try {
      // Exclusive publication also protects a target created concurrently with rollback.
      // Keep the backup content until the complete restored tree has been checked.
      await publishTree(
        this.backup,
        this.target,
        this.recoveryAccess,
        restored,
        original,
        false,
        publicationCheckpoint(operation, "rollback", "previous")
      );
      await verify(restored, this.recoveryAccess, true);
      operation?.phase("restored");
    } catch (error) {
      await removeOwned(restored);
      throw error;
    }
    await this.discard(original);
  }
  async removeEmptyContainer() {
    if (!(await removeOwned(this.container)))
      changed("旧目标保护区仍有其他内容");
  }
  retained(error: unknown, recoveryError?: unknown) {
    return new ToolRecoveryError(
      "FILE_REPLACE_BACKUP_RETAINED",
      "替换前的内容已保留在 " + this.directory + "，请检查目标与保护区后再处理",
      {
        targetPath: this.target,
        backupPath: this.directory,
        reason: error instanceof Error ? error.message : String(error),
        ...(recoveryError === undefined
          ? {}
          : {
              recoveryError:
                recoveryError instanceof Error
                  ? recoveryError.message
                  : String(recoveryError),
            }),
      }
    );
  }
}

/** Keep partial or externally modified staged content for review until the full body is synced and verified. */
/** Application-owned generated bytes are staged once; user targets are checked at publication. */
async function stageContent(
  filename: string,
  content: Uint8Array,
  mode: number,
  access: PathAccess,
  staged: Snapshot,
  operation: ReplacementOperation | undefined,
  signal: AbortSignal,
  metadata?: FileMetadataSnapshot
) {
  let handle;
  try {
    await access.guard([filename]);
    handle = await fs.open(filename, "wx+", 0o600);
  } catch (error) {
    metadata?.dispose();
    throw error;
  }
  try {
    let expected = await handle.stat();
    staged.set(filename, { info: expected, directory: false });
    operation?.remember("staged", filename, savedInfo(expected));
    let position = 0;
    try {
      while (position < content.byteLength) {
        signal.throwIfAborted();
        const { bytesWritten } = await handle.write(
          content,
          position,
          Math.min(256 * 1024, content.byteLength - position),
          position
        );
        if (!bytesWritten)
          throw new ToolRuntimeError(
            "FILE_WRITE_FAILED",
            "文件写入未完成，请检查剩余空间后重试"
          );
        position += bytesWritten;
      }
    } finally {
      // Partial generated bytes are disposable too. Retain the opened file's identity for cleanup.
      expected = await handle.stat();
      staged.set(filename, { info: expected, directory: false });
      operation?.remember("staged", filename, savedInfo(expected));
    }
    signal.throwIfAborted();
    if (expected.size !== content.byteLength) changed("暂存文件大小已变化");
    handle = await reopenCompletedFile(filename, handle, expected);
    expected = await handle.stat();
    if (!metadata && process.platform !== "win32") {
      try {
        await handle.chmod(mode & 0o777);
      } catch (error) {
        if (
          !["ENOTSUP", "EOPNOTSUPP", "ENOSYS"].includes(
            (error as NodeJS.ErrnoException).code ?? ""
          )
        )
          throw error;
      }
    }
    await access.guard([filename]);
    if (metadata) await preserveMetadata(metadata, filename, expected, access);
    handle = await reopenCompletedFile(
      filename,
      handle,
      await handle.stat(),
      true
    );
    expected = await handle.stat();
    await access.guard([filename]);
    if (version(await fs.lstat(filename)) !== version(expected))
      changed("暂存文件路径已变化");
    staged.set(filename, { info: expected, directory: false });
    operation?.remember("staged", filename, savedInfo(expected));
  } finally {
    metadata?.dispose();
    await handle.close();
  }
}

type FileWrite =
  | {
      content: Uint8Array;
      expected?: string | null;
    }
  | {
      entries: ReadonlyMap<string, Uint8Array>;
      expected: null;
    };
/** Publish a new directory with the existing staging, rollback and crash-recovery journal. */
export async function publishDirectory(
  filename: string,
  entries: ReadonlyMap<string, Uint8Array>,
  access: TransferAccess,
  context: ToolCallContext,
  journals: FileReplacementJournals
) {
  if (!entries.size || entries.size > 4096)
    throw new ToolRuntimeError(
      "INVALID_DIRECTORY",
      "导出文件数量需在 1 至 4096 之间"
    );
  const names = new Set<string>();
  for (const [name, bytes] of entries) {
    relativeApplicationPath(name);
    const key = name.normalize("NFC").toLowerCase();
    if (names.has(key))
      throw new ToolRuntimeError("FILE_PATH_CONFLICT", "导出文件名重复");
    names.add(key);
    access.security.ensureSize(bytes.byteLength);
  }
  for (const name of names) {
    let parent = path.posix.dirname(name);
    while (parent !== ".") {
      if (names.has(parent))
        throw new ToolRuntimeError("FILE_PATH_CONFLICT", "导出文件与目录重名");
      parent = path.posix.dirname(parent);
    }
  }
  const snapshot = new Map(entries);
  await access.guard([filename]);
  const target = await canonicalPath(filename);
  await runTransfer(
    "write_file",
    target,
    target,
    false,
    access,
    context,
    journals,
    { entries: snapshot, expected: null }
  );
  return target;
}
async function stageDirectory(
  filename: string,
  entries: ReadonlyMap<string, Uint8Array>,
  access: TransferAccess,
  context: ToolCallContext,
  staged: Snapshot,
  operation: ReplacementOperation
) {
  const checked: TransferAccess = {
    ...access,
    async guard(paths = []) {
      await access.guard(paths);
      for (const child of paths) {
        let parent = path.dirname(child);
        while (withinPath(parent, filename)) {
          const saved = staged.get(parent);
          if (saved?.directory) {
            const current = await fs.lstat(parent);
            if (
              !current.isDirectory() ||
              current.isSymbolicLink() ||
              identity(current) !== identity(saved.info)
            )
              changed("暂存目录身份已变化");
          }
          if (parent === filename) break;
          parent = path.dirname(parent);
        }
      }
    },
  };
  const directory = async (name: string) => {
    await checked.guard([name]);
    if (staged.has(name)) return;
    await fs.mkdir(name, { mode: 0o700 });
    const info = await fs.lstat(name);
    if (!info.isDirectory() || info.isSymbolicLink()) changed("暂存目录已变化");
    staged.set(name, { info, directory: true });
    operation.remember("staged", name, savedInfo(info));
  };
  await directory(filename);
  for (const [relative, content] of entries) {
    context.signal.throwIfAborted();
    const parts = relative.split("/");
    let parent = filename;
    for (const part of parts.slice(0, -1)) {
      parent = path.join(parent, part);
      await directory(parent);
    }
    await stageContent(
      path.join(filename, ...parts),
      content,
      0o600,
      checked,
      staged,
      operation,
      context.signal
    );
  }
}

/** Single-file edits publish a completed sibling directly, without displacing the old target or journaling it. */
export async function publishFile(
  filename: string,
  content: Uint8Array,
  expected: string | null,
  access: TransferAccess,
  context: ToolCallContext,
  journals: FileReplacementJournals
) {
  access.security.ensureSize(content.byteLength);
  await access.guard([filename]);
  const target = access.paths?.get(filename) ?? (await canonicalPath(filename));
  await journals.assertAvailable([target], context.taskId);
  const existing = await stat(target);
  if ((existing ? version(existing) : null) !== expected)
    changed("文件已被其他程序修改，请重新读取后重试");
  if (existing && !existing.isFile())
    throw new ToolRuntimeError("INVALID_FILE", "请选择普通文件");
  const parents = await planTransferParents(target, access);
  await assertFileReplacementSupported(
    existing ? target : (parents?.anchorPath ?? path.dirname(target))
  );
  const stage = path.join(
    path.dirname(target),
    `.${path.basename(target)}.aio-${crypto.randomUUID()}.tmp`
  );
  const createdParents = new Map<string, ReplacementInfo>();
  const staged: Snapshot = new Map(),
    published: Snapshot = new Map();
  let committed = false,
    failure: unknown;
  try {
    if (parents)
      await createTransferParents(parents, createdParents, undefined, access);
    await stageContent(
      stage,
      content,
      existing?.mode ?? 0o600,
      access,
      staged,
      undefined,
      context.signal,
      existing ? await captureFileMetadata(target) : undefined
    );
    // A Windows reader can briefly deny replacement. Revalidate both files
    // after waiting; never remove the destination to work around a sharing lock.
    for (let attempt = 0; ; attempt++) {
      if (attempt) await verify(staged, access);
      await access.guard([filename, target, stage]);
      if (parents) await inspectTransferParents(parents, createdParents);
      const current = await stat(target);
      if ((current ? version(current) : null) !== expected)
        changed("文件已被其他程序修改，请重新读取后重试");
      context.signal.throwIfAborted();
      if (!existing) {
        // Exclusive creation keeps a newly appeared user file intact.
        await publishTree(stage, target, access, published, staged);
        break;
      }
      try {
        await fs.rename(stage, target);
        staged.clear();
        break;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (
          process.platform !== "win32" ||
          attempt >= 2 ||
          (code !== "EPERM" && code !== "EBUSY")
        )
          throw error;
        await delay(attempt ? 120 : 40, undefined, { signal: context.signal });
      }
    }
    committed = true;
  } catch (error) {
    failure = error;
  }
  let cleaned = true;
  try {
    if (parents) await inspectTransferParents(parents, createdParents);
    if (!committed) cleaned = await removeOwned(published);
    cleaned = (await removeOwned(staged)) && cleaned;
    if (parents && !committed && cleaned)
      cleaned = await removeTransferParents(parents, createdParents);
  } catch (error) {
    cleaned = false;
    failure ??= error;
  }
  if (!cleaned)
    throw new ToolRecoveryError(
      "FILE_WRITE_CLEANUP_REQUIRED",
      "文件暂存仍被占用或路径已变化，请检查保留路径",
      {
        targetPath: target,
        stagePath: stage,
        ...(parents ? { parentPaths: parents.paths } : {}),
        ...(failure === undefined
          ? {}
          : {
              reason:
                failure instanceof Error ? failure.message : String(failure),
            }),
      }
    );
  if (failure !== undefined) throw failure;
  return target;
}
/** Publish a file while retaining rollback state; the repository journal owns final settlement. */
export async function prepareFile(
  filename: string,
  content: Uint8Array,
  expected: string | null,
  access: TransferAccess,
  context: ToolCallContext,
  journals: FileReplacementJournals
): Promise<string> {
  if (!journals.acceptsPrepared)
    throw new Error("文件组发布需要数据库提交见证");
  access.security.ensureSize(content.byteLength);
  await access.guard([filename]);
  const target = await canonicalPath(filename);
  return (await runTransfer(
    "write_file",
    target,
    target,
    true,
    access,
    context,
    journals,
    {
      content,
      expected,
    }
  ))!;
}
export async function relocate(
  method: string,
  source: string,
  destination: string,
  overwrite: boolean,
  access: TransferAccess,
  context: ToolCallContext,
  journals: FileReplacementJournals
) {
  return runTransfer(
    method,
    source,
    destination,
    overwrite,
    access,
    context,
    journals
  );
}

/** Copy a snapshot from an authorized source that has no public filesystem path. */
export async function copyFileBytes(
  destination: string,
  content: Uint8Array,
  overwrite: boolean,
  access: TransferAccess,
  context: ToolCallContext,
  journals: FileReplacementJournals
) {
  access.security.ensureSize(content.byteLength);
  await access.guard([destination]);
  // The recovery record only needs the physical destination for a byte-backed copy.
  return runTransfer(
    "write_file",
    destination,
    destination,
    overwrite,
    access,
    context,
    journals,
    { content }
  );
}
/** Copies a stable private tree while omitting explicitly named derived files. */
export async function copyDirectory(
  source: string,
  destination: string,
  excludedPaths: readonly string[],
  access: TransferAccess,
  context: ToolCallContext,
  journals: FileReplacementJournals,
  flattenDirectories: readonly string[] = []
) {
  if (excludedPaths.length > 32)
    throw new ToolRuntimeError("INVALID_DIRECTORY", "目录排除项过多");
  await access.guard([source, destination]);
  const from = await canonicalPath(source);
  if (!(await fs.lstat(from)).isDirectory())
    throw new ToolRuntimeError("INVALID_DIRECTORY", "请选择普通目录");
  const excluded = new Set(
    excludedPaths.map((name) =>
      process.platform === "win32"
        ? path.join(from, relativeApplicationPath(name)).toLowerCase()
        : path.join(from, relativeApplicationPath(name))
    )
  );
  return runTransfer(
    "copy_file",
    source,
    destination,
    false,
    access,
    context,
    journals,
    undefined,
    {
      excluded,
      flatten: new Set(
        flattenDirectories.map((name) =>
          path.join(from, relativeApplicationPath(name))
        )
      ),
    }
  );
}
/** A share, mount or hardlink can expose the same entry under unrelated canonical paths. */
async function assertIndependentTransferPaths(
  source: string,
  target: string,
  signal: AbortSignal
) {
  const sourceInfo = await fs.lstat(source, { bigint: true });
  const targetInfo = await fs
    .lstat(target, { bigint: true })
    .catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    });
  const same = (entry: typeof sourceInfo, other: typeof sourceInfo) =>
    entry.dev === other.dev && entry.ino === other.ino;
  async function isAncestor(entry: typeof sourceInfo, filename: string) {
    for (
      let current = path.dirname(filename);
      ;
      current = path.dirname(current)
    ) {
      signal.throwIfAborted();
      const ancestor = await fs
        .lstat(current, { bigint: true })
        .catch((error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return undefined;
          throw error;
        });
      if (ancestor && same(entry, ancestor)) return true;
      if (path.dirname(current) === current) return false;
    }
  }
  if (
    (targetInfo && same(sourceInfo, targetInfo)) ||
    (sourceInfo.isDirectory() && (await isAncestor(sourceInfo, target))) ||
    (targetInfo?.isDirectory() && (await isAncestor(targetInfo, source)))
  )
    throw new ToolRuntimeError(
      "FILE_PATH_CONFLICT",
      "源路径与目标路径指向同一文件或相互包含的目录，请选择独立位置"
    );
}
async function runTransfer(
  method: string,
  source: string,
  destination: string,
  overwrite: boolean,
  access: TransferAccess,
  context: ToolCallContext,
  journals: FileReplacementJournals,
  write?: FileWrite,
  layout?: DirectoryCopyLayout
) {
  if (
    path.dirname(source) === source ||
    path.dirname(destination) === destination
  )
    throw new ToolRuntimeError("FILE_PATH_CONFLICT", "请指定具体子目录或文件");
  const from = access.paths?.get(source) ?? (await canonicalPath(source)),
    to = access.paths?.get(destination) ?? (await canonicalPath(destination));
  await access.guard([source, destination]);
  if (!write && (withinPath(from, to) || withinPath(to, from)))
    throw new ToolRuntimeError(
      "FILE_PATH_CONFLICT",
      "源路径与目标路径应相互独立"
    );
  if (!write) await assertIndependentTransferPaths(from, to, context.signal);
  await journals.assertAvailable([from, to], context.taskId);
  const existing = await stat(to);
  const preparedFile =
    write && "content" in write && write.expected !== undefined;
  if (
    write?.expected !== undefined &&
    (existing ? version(existing) : null) !== write.expected
  )
    changed("文件已被其他程序修改，请重新读取后重试");
  if (existing && !overwrite)
    throw new ToolRuntimeError(
      "FILE_EXISTS",
      "目标已存在，请确认覆盖或选择其他路径"
    );
  if (write && "content" in write && existing && !existing.isFile())
    throw new ToolRuntimeError("INVALID_FILE", "请选择普通文件");
  if (existing?.isSymbolicLink())
    throw new ToolRuntimeError(
      "FILE_LINK_UNSUPPORTED",
      "目标是符号链接，请单独处理"
    );
  const parentCreation = await planTransferParents(to, access);
  const capabilityPath = existing
    ? to
    : (parentCreation?.anchorPath ?? path.dirname(to));
  // Authorize the future target, while the recorded existing ancestor supplies only volume capabilities.
  await access.guard([to]);
  if (parentCreation) await inspectTransferParents(parentCreation, new Map());
  await assertFileReplacementSupported(capabilityPath);
  const previous: Snapshot = new Map();
  if (existing) await captureTree(to, access, previous);
  const operation = await journals.begin(
    {
      taskId: context.taskId,
      method,
      source: from,
      target: to,
      hadTarget: !!existing,
      parent:
        parentCreation?.anchor ?? savedInfo(await fs.lstat(path.dirname(to))),
      ...(parentCreation ? { parentCreation } : {}),
    },
    [...previous].map(([filename, entry]) => [filename, savedInfo(entry.info)])
  );
  const createdParents = new Map<string, ReplacementInfo>();
  const guardParents = parentCreation
    ? async () => {
        await inspectTransferParents(parentCreation, createdParents);
      }
    : undefined;
  const stage = operation.record.stage;
  const original: Snapshot = new Map(),
    staged: Snapshot = new Map(),
    published: Snapshot = new Map();
  let committed = false,
    held: HeldTarget | undefined,
    retained: ToolRecoveryError | undefined,
    failure: { error: unknown } | undefined;
  try {
    if (parentCreation) {
      await createTransferParents(
        parentCreation,
        createdParents,
        operation,
        access
      );
      const originalAccess = access;
      access = {
        ...originalAccess,
        async guard(paths) {
          await originalAccess.guard(paths);
          const present = await inspectTransferParents(
            parentCreation,
            createdParents
          );
          if (present.length !== parentCreation.paths.length)
            changed("目标父目录已变化，请检查保留路径后重试");
        },
      };
    }
    if (existing) {
      held = await HeldTarget.create(to, access, operation.record.directory);
      checkpoint(operation, "container", held.container);
    }
    if (write && "entries" in write)
      await stageDirectory(
        stage,
        write.entries,
        access,
        context,
        staged,
        operation
      );
    else if (write)
      await stageContent(
        stage,
        write.content,
        preparedFile ? (existing?.mode ?? 0o600) : 0o600,
        access,
        staged,
        operation,
        context.signal,
        preparedFile && existing ? await captureFileMetadata(to) : undefined
      );
    else
      await copyTree(
        from,
        stage,
        access,
        context,
        original,
        staged,
        operation,
        layout
      );
    await verify(original, access);
    await verify(staged, access, true);
    await access.guard([source, destination, stage]);
    const latest = await stat(to);
    if (
      (latest ? version(latest) : null) !==
      (existing ? version(existing) : null)
    )
      changed("目标已变化，请重试");
    if (existing) {
      held ??= await HeldTarget.create(to, access);
      operation.phase("displacing");
      await held.displace(previous, access);
      checkpoint(operation, "previous", held.entries);
    }
    operation.phase("publishing");
    await publishTree(
      stage,
      to,
      access,
      published,
      staged,
      true,
      publicationCheckpoint(operation, "published", "staged")
    );
    await verify(published, access, true);
    // Keep before-images and publication identities until the companion database commits.
    if (preparedFile) return operation.record.id;
    operation.phase("committed");
    committed = true;
    if (held) {
      try {
        await held.discard();
      } catch (error) {
        retained = held.retained(error);
        throw retained;
      }
    }
    try {
      await verify(published, access, true);
    } catch {
      throw new ToolRecoveryError(
        "FILE_CHANGED",
        write
          ? `写入后目标路径发生变化，请检查目标 ${to} 后重试`
          : `发布后目标路径发生变化，已保留源路径 ${from}；请检查目标 ${to} 后重试`,
        { sourcePath: from, targetPath: to }
      );
    }
    if (method === "move_file") {
      try {
        // Recheck the complete tree before removing anything. Later additions are retained by nonrecursive cleanup.
        await verify(original, access);
        if (!(await removeOwned(original, access.guard)))
          changed("源目录有新增或修改内容，已保留剩余源文件");
      } catch (error) {
        throw new ToolRecoveryError(
          "FILE_MOVE_SOURCE_RETAINED",
          `目标副本已保存到 ${to}。源路径 ${from} 在移动期间变化或操作已取消，请检查两处内容后再处理源路径`,
          {
            sourcePath: from,
            targetPath: to,
            reason: error instanceof Error ? error.message : String(error),
          }
        );
      }
    }
  } catch (error) {
    failure = { error };
    if (error instanceof ToolRecoveryError) retained = error;
    if (!committed && held) {
      try {
        if (held.moved) {
          await removeOwned(published);
          published.clear();
          await held.restore(operation);
        } else await held.removeEmptyContainer();
      } catch (recoveryError) {
        // The old tree and any concurrently written target survive for explicit recovery.
        committed = true;
        retained = held.retained(error, recoveryError);
        failure = { error: retained };
      }
    }
  }
  // Keep the original outcome until physical cleanup and its journal outcome have both settled.
  let cleaned = false,
    cleanupFailure: unknown;
  try {
    if (parentCreation)
      await inspectTransferParents(parentCreation, createdParents);
    const withdrawn = committed || (await removeOwned(published, guardParents));
    cleaned = await removeOwned(staged, guardParents);
    if (!withdrawn) cleaned = false;
    if (
      !retained &&
      ((await stat(stage)) || (await stat(operation.record.directory)))
    )
      cleaned = false;
    if (parentCreation && !committed && cleaned && !retained)
      cleaned = await removeTransferParents(parentCreation, createdParents);
  } catch (error) {
    cleaned = false;
    cleanupFailure = error;
  }
  if (!cleaned && !retained)
    retained = new ToolRecoveryError(
      "FILE_TRANSFER_RECOVERY_REQUIRED",
      `文件操作收尾仍需处理，请检查目标 ${to}、暂存 ${stage} 与旧内容保护区 ${operation.record.directory}`,
      {
        sourcePath: from,
        targetPath: to,
        stagePath: stage,
        backupPath: operation.record.directory,
        ...(parentCreation ? { parentPaths: parentCreation.paths } : {}),
        ...(cleanupFailure === undefined
          ? {}
          : {
              reason:
                cleanupFailure instanceof Error
                  ? cleanupFailure.message
                  : String(cleanupFailure),
            }),
      }
    );
  if (retained) operation.settle(retained);
  else operation.finish();
  if (!cleaned) failure = { error: retained };
  if (failure) throw failure.error;
  return to;
}

/** Verify every member again immediately before its companion database transaction. */
export async function verifyPreparedReplacement(
  operation: ReplacementOperation,
  entries: ReplacementEntries
) {
  const record = operation.record;
  if (record.phase !== "publishing") changed("配置文件尚未完成发布");
  const parent = await fs.lstat(path.dirname(record.target));
  if (
    parent.dev !== record.parent.dev ||
    parent.ino !== record.parent.ino ||
    !parent.isDirectory()
  )
    changed("配置文件父目录已变化");
  const access: PathAccess = {
    async guard(paths = []) {
      for (const filename of paths)
        if ((await canonicalPath(filename)) !== filename)
          changed("配置文件路径已变化");
    },
  };
  if (!entries.published.has(record.target)) changed("配置文件缺少发布身份");
  await verify(savedSnapshot(entries.published), access, true);
  await verify(savedSnapshot(entries.previous), access);
}
/** Reconcile a dead owner's recorded paths only. The source is never removed during recovery. */
export async function recoverReplacement(
  operation: ReplacementOperation,
  entries: ReplacementEntries
): Promise<ToolRecoveryError> {
  const record = operation.record,
    parent = path.dirname(record.target);
  if (record.parentCreation) {
    const present = await inspectTransferParents(
      record.parentCreation,
      entries.parents
    );
    if (
      record.phase === "preparing" ||
      present.length < record.parentCreation.paths.length
    ) {
      if (
        record.phase === "committed" ||
        !(await removeTransferParents(record.parentCreation, entries.parents))
      )
        changed("目标父目录仍需人工确认，已保留现场");
      return new ToolRecoveryError(
        "FILE_TRANSFER_RECOVERED",
        record.source === record.target
          ? "文件写入中断，已清理本次创建的空父目录"
          : "文件操作中断，已清理本次创建的空父目录，源路径保持原样",
        {
          sourcePath: record.source,
          targetPath: record.target,
          parentPaths: record.parentCreation.paths,
          recovery: "rolledBack",
        }
      );
    }
  }
  const parentInfo = savedSnapshot(new Map([[parent, record.parent]])).get(
    parent
  )!.info;
  const access: PathAccess = {
    async guard(paths = []) {
      if (record.parentCreation) {
        const present = await inspectTransferParents(
          record.parentCreation,
          entries.parents
        );
        if (present.length !== record.parentCreation.paths.length)
          changed("目标父目录已变化，恢复现场已保留");
      }
      const current = await stat(parent);
      if (
        !current ||
        identity(current) !== identity(parentInfo) ||
        (await canonicalPath(parent)) !== parent
      )
        changed("目标父目录已变化，恢复现场已保留");
      for (const filename of paths)
        if ((await canonicalPath(filename)) !== filename)
          changed("恢复路径包含重定向链接");
    },
  };
  await access.guard([record.stage, record.target, record.directory]);
  const held = new HeldTarget(record.target, record.directory, parentInfo);
  held.entries = savedSnapshot(entries.previous);
  for (const [filename, entry] of savedSnapshot(entries.container))
    held.container.set(filename, entry);
  const backup = await stat(held.backup),
    container = await stat(record.directory);
  const checkContainer = async () => {
    await access.guard([record.directory, held.backup]);
    const expected = held.container.get(record.directory);
    const current = await stat(record.directory);
    if (!expected || !current || identity(current) !== identity(expected.info))
      changed("旧目标保护区身份已变化");
  };
  const committed = record.phase === "committed";
  const published = committed || record.phase === "restored";
  if (published) {
    const targetSnapshot = savedSnapshot(
      committed ? entries.published : entries.rollback
    );
    if (!targetSnapshot.has(record.target)) changed("发布结果需要人工确认");
    for (const [filename, entry] of targetSnapshot) {
      await access.guard([filename]);
      const current = await stat(filename);
      if (
        !current ||
        (entry.directory
          ? identity(current) !== identity(entry.info)
          : committed
            ? version(current) !== version(entry.info)
            : !sameFile(current, entry.info))
      )
        changed("发布后的目标已变化，旧目标保护区已保留");
    }
    if (container) {
      await checkContainer();
      if (
        !(await removeOwned(held.entries, async (paths) => {
          await checkContainer();
          await access.guard(paths);
        }))
      )
        changed("旧目标保护区有新增或修改内容");
      await held.removeEmptyContainer();
    } else if (backup) changed("旧目标保护区已变化");
  } else if (!record.hadTarget) {
    if (backup || container) changed("操作现场有未登记的保护区，已保留");
    if (
      !(await removeOwned(savedSnapshot(entries.published), (paths) =>
        access.guard(paths)
      )) ||
      (await stat(record.target))
    )
      changed("发布中的目标有新增或修改内容，已保留");
  } else if (backup) {
    await checkContainer();
    const expected = held.entries.get(held.backup);
    if (!expected || identity(backup) !== identity(expected.info))
      changed("旧目标身份已变化");
    const partial = savedSnapshot(
      record.phase === "restoring" ? entries.rollback : entries.published
    );
    if (!(await removeOwned(partial, (paths) => access.guard(paths))))
      changed("发布中的目标已被修改");
    await held.restore(operation);
  } else {
    // A crash before rename leaves the original target untouched. A missing original without its backup needs review.
    const target = await stat(record.target),
      expected = held.entries.get(held.backup);
    if (!target || !expected || identity(target) !== identity(expected.info))
      changed("旧目标与保护区需要人工确认");
    if (container) {
      await checkContainer();
      await held.removeEmptyContainer();
    }
  }
  if (
    !(await removeOwned(savedSnapshot(entries.staged), (paths) =>
      access.guard(paths)
    ))
  )
    changed("暂存路径有新增或修改内容");
  // An entry created just before its checkpoint has no proven identity and is deliberately retained.
  if ((await stat(record.stage)) || (await stat(record.directory)))
    changed("操作现场仍有待确认内容");
  if (
    !committed &&
    record.parentCreation &&
    !(await removeTransferParents(record.parentCreation, entries.parents))
  )
    changed("目标父目录有新增、修改或待确认内容，已保留现场");
  if (committed && record.method === "move_file" && (await stat(record.source)))
    return new ToolRecoveryError(
      "FILE_MOVE_SOURCE_RETAINED",
      `目标副本已保存到 ${record.target}，中断后的源路径 ${record.source} 已保留，请检查两处内容后处理源路径`,
      {
        sourcePath: record.source,
        targetPath: record.target,
        ...(record.parentCreation
          ? { parentPaths: record.parentCreation.paths }
          : {}),
      }
    );
  return new ToolRecoveryError(
    "FILE_TRANSFER_RECOVERED",
    committed
      ? "文件操作中断后的暂存已清理，请检查目标后重新发起后续操作"
      : record.hadTarget
        ? record.source === record.target
          ? "文件写入中断，原内容已恢复"
          : "文件操作中断，旧目标已恢复，源路径保持原样"
        : record.source === record.target
          ? "文件写入中断，已撤回未完成的目标"
          : "文件操作中断，已撤回未完成的目标，源路径保持原样",
    {
      sourcePath: record.source,
      targetPath: record.target,
      recovery: committed ? "published" : "rolledBack",
      ...(record.parentCreation
        ? { parentPaths: record.parentCreation.paths }
        : {}),
    }
  );
}
