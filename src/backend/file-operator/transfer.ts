// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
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

interface PathAccess {
  guard(paths?: string[]): Promise<void>;
}
interface TransferAccess extends PathAccess {
  security: FileSecurity;
}
type Info = Awaited<ReturnType<typeof fs.lstat>>;
interface Entry {
  info: Info;
  directory: boolean;
}
type Snapshot = Map<string, Entry>;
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
async function copyTree(
  source: string,
  destination: string,
  access: TransferAccess,
  context: ToolCallContext,
  original: Snapshot,
  staged: Snapshot
) {
  await access.guard([source, destination]);
  const info = await fs.lstat(source);
  if (info.isSymbolicLink())
    throw new ToolRuntimeError(
      "FILE_LINK_UNSUPPORTED",
      "目录包含符号链接，请单独处理该链接"
    );
  original.set(source, { info, directory: info.isDirectory() });
  if (info.isDirectory()) {
    await fs.mkdir(destination);
    await remember(destination, staged);
    for (const name of (await fs.readdir(source)).sort()) {
      context.signal.throwIfAborted();
      await copyTree(
        path.join(source, name),
        path.join(destination, name),
        access,
        context,
        original,
        staged
      );
    }
  } else if (info.isFile()) {
    access.security.ensureSize(info.size);
    await fs.copyFile(source, destination, fs.constants.COPYFILE_EXCL);
    await remember(destination, staged);
  } else
    throw new ToolRuntimeError(
      "INVALID_FILE",
      "目录中包含特殊文件，请单独处理"
    );
  if (version(await fs.lstat(source)) !== version(info))
    changed("源文件或目录在复制期间发生变化，请重试");
  await access.guard([source, destination]);
}
/** mkdir and hardlink claim every destination exclusively, including directory descendants. */
async function publishTree(
  stage: string,
  target: string,
  access: PathAccess,
  published: Snapshot,
  staged: Snapshot,
  consume = true
) {
  await access.guard([stage, target]);
  const info = await fs.lstat(stage);
  if (info.isDirectory()) {
    await fs.mkdir(target, consume ? undefined : { mode: 0o700 });
    await remember(target, published);
    for (const name of (await fs.readdir(stage)).sort())
      await publishTree(
        path.join(stage, name),
        path.join(target, name),
        access,
        published,
        staged,
        consume
      );
    if (!consume) {
      // Restore portable directory metadata after children; file hardlinks keep their metadata.
      await fs.utimes(target, info.atime, info.mtime);
      if (process.platform !== "win32")
        await fs.chmod(target, info.mode & 0o777);
    }
  } else {
    if (!info.isFile())
      throw new ToolRuntimeError(
        "FILE_LINK_UNSUPPORTED",
        "目录包含链接或特殊文件，请单独处理"
      );
    await fs.link(stage, target);
    const stagedInfo = await fs.lstat(stage);
    if (!sameFile(info, stagedInfo)) changed();
    staged.set(stage, { info: stagedInfo, directory: false });
    const targetInfo = await fs.lstat(target);
    if (!sameFile(info, targetInfo)) changed();
    published.set(target, { info: targetInfo, directory: false });
    if (consume) {
      await fs.unlink(stage);
      staged.delete(stage);
    }
    const latest = await fs.lstat(target);
    if (!sameFile(targetInfo, latest)) changed();
    published.set(target, { info: latest, directory: false });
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
  private constructor(
    readonly target: string,
    readonly directory: string,
    private readonly parentInfo: Info
  ) {
    this.backup = path.join(directory, "previous");
  }
  static async create(target: string, access: TransferAccess) {
    const parent = path.dirname(target);
    await access.guard([parent]);
    const parentInfo = await fs.lstat(parent);
    const directory = path.join(
      parent,
      "." + path.basename(target) + ".aio-" + crypto.randomUUID() + ".previous"
    );
    await access.guard([directory]);
    await fs.mkdir(directory, { mode: 0o700 });
    const held = new HeldTarget(target, directory, parentInfo);
    await remember(directory, held.container);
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
  async restore() {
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
    try {
      // Exclusive publication also protects a target created concurrently with rollback.
      // Keep the backup links until the complete restored tree has been checked.
      await publishTree(
        this.backup,
        this.target,
        this.recoveryAccess,
        restored,
        original,
        false
      );
      await verify(restored, this.recoveryAccess, true);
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
      "目录替换的旧内容已保留在 " +
        this.directory +
        "，请检查目标与保护区后再处理",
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

export async function relocate(
  method: string,
  source: string,
  destination: string,
  overwrite: boolean,
  access: TransferAccess,
  context: ToolCallContext,
  ensureParent: (filename: string) => Promise<void>
) {
  if (
    path.dirname(source) === source ||
    path.dirname(destination) === destination
  )
    throw new ToolRuntimeError("FILE_PATH_CONFLICT", "请指定具体子目录或文件");
  const from = await canonicalPath(source),
    to = await canonicalPath(destination);
  if (withinPath(from, to) || withinPath(to, from))
    throw new ToolRuntimeError(
      "FILE_PATH_CONFLICT",
      "源路径与目标路径应相互独立"
    );
  const existing = await stat(to);
  if (existing && !overwrite)
    throw new ToolRuntimeError(
      "FILE_EXISTS",
      "目标已存在，请确认覆盖或选择其他路径"
    );
  if (existing?.isSymbolicLink())
    throw new ToolRuntimeError(
      "FILE_LINK_UNSUPPORTED",
      "目标是符号链接，请单独处理"
    );
  const replacingTree =
    !!existing &&
    (existing.isDirectory() || (await fs.lstat(from)).isDirectory());
  const previous: Snapshot = new Map();
  if (replacingTree) await captureTree(to, access, previous);
  await ensureParent(to);
  const stage = path.join(
    path.dirname(to),
    "." + path.basename(to) + ".aio-" + crypto.randomUUID() + ".tmp"
  );
  const original: Snapshot = new Map(),
    staged: Snapshot = new Map(),
    published: Snapshot = new Map();
  let committed = false,
    held: HeldTarget | undefined;
  try {
    await copyTree(from, stage, access, context, original, staged);
    await verify(original, access);
    await verify(staged, access, true);
    await access.guard([source, destination, stage]);
    const latest = await stat(to);
    if (
      (latest ? version(latest) : null) !==
      (existing ? version(existing) : null)
    )
      changed("目标已变化，请重试");
    if (replacingTree) {
      held = await HeldTarget.create(to, access);
      await held.displace(previous, access);
      await publishTree(stage, to, access, published, staged);
      await verify(published, access, true);
    } else if (existing) {
      const originalStage = staged.get(stage)!.info;
      await fs.rename(stage, to);
      committed = true;
      staged.delete(stage);
      const saved = await fs.lstat(to);
      if (!sameFile(originalStage, saved)) changed();
      published.set(to, { info: saved, directory: false });
    } else await publishTree(stage, to, access, published, staged);
    committed = true;
    if (held) {
      try {
        await held.discard();
      } catch (error) {
        throw held.retained(error);
      }
    }
    try {
      await verify(published, access, true);
    } catch {
      throw new ToolRecoveryError(
        "FILE_CHANGED",
        `发布后目标路径发生变化，已保留源路径 ${from}；请检查目标 ${to} 后重试`,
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
    if (!committed && held) {
      try {
        if (held.moved) {
          await removeOwned(published);
          published.clear();
          await held.restore();
        } else await held.removeEmptyContainer();
      } catch (recoveryError) {
        // The old tree and any concurrently written target survive for explicit recovery.
        committed = true;
        throw held.retained(error, recoveryError);
      }
    }
    throw error;
  } finally {
    // Never recursively delete a staging/published directory that another process may have changed.
    if (!committed) await removeOwned(published);
    await removeOwned(staged);
  }
}
