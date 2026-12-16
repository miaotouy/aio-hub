// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import type { GitRepository } from "./git-files";
import { head } from "./git-history";

// 使用 Git 的实际 fetch 映射，两边的本地分支名可以不同。
async function localUpstream(
  repo: GitRepository,
  branch: string,
  peer: GitRepository,
  peerBranch: string,
  syncedHash?: string
) {
  const info = await repo.command([
    "for-each-ref",
    "--format=%(upstream)%00%(upstream:remotename)%00%(upstream:remoteref)",
    `refs/heads/${branch}`,
  ]);
  const [ref, remote, merge] = info.stdout.toString().trim().split("\0");
  if (!ref.startsWith("refs/remotes/") || merge !== `refs/heads/${peerBranch}`)
    return;
  const result = await repo.command(["remote", "get-url", "--", remote], true);
  if (result.exitCode) return;
  const url = result.stdout.toString().trim();
  if (
    !url ||
    (!path.isAbsolute(url) && !url.startsWith("file://") && url.includes(":"))
  )
    return;
  try {
    const local = url.startsWith("file://")
      ? fileURLToPath(url)
      : path.resolve(repo.root, url);
    const root = await fs.realpath(local);
    if (root !== peer.root && root !== peer.gitDirectory) return;
  } catch {
    return;
  }
  const current = await repo.command([
    "for-each-ref",
    "--format=%(objectname)%00%(symref)",
    ref,
  ]);
  const [hash, symbolic] = current.stdout.toString().trim().split("\0");
  if (symbolic || hash === syncedHash) return;
  return `+${merge}:${ref}`;
}

function fetchLocal(repo: GitRepository, peer: GitRepository, refspec: string) {
  return repo.command([
    "fetch",
    "--no-tags",
    "--no-prune",
    "--no-recurse-submodules",
    "--no-write-fetch-head",
    "--refmap=",
    "--",
    peer.root,
    refspec,
  ]);
}

async function syncBlocker(repo: GitRepository, diverged: boolean) {
  const files = await fs.readdir(repo.gitDirectory);
  const busy = [
    "MERGE_HEAD",
    "CHERRY_PICK_HEAD",
    "REVERT_HEAD",
    "rebase-apply",
    "rebase-merge",
    "sequencer",
    "BISECT_LOG",
  ].some((name) => files.includes(name));
  if (busy) return "请先完成目标仓库正在进行的 Git 操作，再刷新。";
  if (diverged) {
    const staged = await repo.command(
      ["diff", "--cached", "--quiet", "HEAD", "--"],
      true
    );
    if (staged.exitCode === 1)
      return "两个分支已分叉，请先提交或取消暂存目标仓库的改动，再刷新。";
    if (staged.exitCode !== 0)
      throw new Error(
        `检查目标仓库暂存区失败：${staged.stderr.toString().trim()}`
      );
  }
  return null;
}

async function prepareLocal(from: GitRepository, to: GitRepository) {
  if (from.root === to.root) throw new Error("请选择两个不同的仓库目录");
  const [source, target] = await Promise.all([head(from), head(to)]);
  if ([source, target].some((h) => !h.headCommitHash || h.branch === "HEAD"))
    throw new Error("请在两个仓库中都切换到已有提交的本地分支");

  // Limit visibility of the peer's objects to these two read-only Git commands.
  const objects = await from.command([
    "rev-parse",
    "--path-format=absolute",
    "--git-path",
    "objects",
  ]);
  const options = { alternateObjects: objects.stdout.toString().trim() };
  const a = source.headCommitHash,
    b = target.headCommitHash;
  const base = await to.command(["merge-base", a, b], true, undefined, options);
  if (base.exitCode === 1)
    throw new Error("两个分支没有共同提交，请检查仓库或补全历史");
  if (base.exitCode !== 0) throw new Error(base.stderr.toString().trim());
  const counts = await to.command(
    ["rev-list", "--left-right", "--count", `${a}...${b}`],
    false,
    undefined,
    options
  );
  const [sourceOnly, targetOnly] = counts.stdout
    .toString()
    .trim()
    .split(/\s+/)
    .map(Number);
  const syncedHash = a === b ? a : undefined;
  const [toRef, fromRef] = await Promise.all([
    localUpstream(to, target.branch, from, source.branch, syncedHash),
    localUpstream(from, source.branch, to, target.branch, syncedHash),
  ]);
  const preview = {
    canRefreshUpstream: a === b && !!(toRef || fromRef),
    source,
    target,
    sourceOnly,
    targetOnly,
    blockedReason: await syncBlocker(to, sourceOnly > 0 && targetOnly > 0),
  };
  return { preview, toRef, fromRef };
}

export async function compareLocal(from: GitRepository, to: GitRepository) {
  return (await prepareLocal(from, to)).preview;
}

export async function syncLocal(
  from: GitRepository,
  to: GitRepository,
  expected: unknown
) {
  const { preview, toRef, fromRef } = await prepareLocal(from, to);
  if (preview.blockedReason) throw new Error(preview.blockedReason);
  if (
    !isDeepStrictEqual(preview, expected) ||
    !(preview.sourceOnly || preview.canRefreshUpstream)
  )
    throw new Error("仓库状态已变化，请刷新后再同步");
  if (preview.sourceOnly) await mergeLocal(from, to, preview);
  // 反向跟踪时，目标可能刚创建了合并提交，来源仓库也需要取回该对象。
  try {
    if (toRef) await fetchLocal(to, from, toRef);
    if (fromRef) await fetchLocal(from, to, fromRef);
  } catch (e) {
    throw new Error(`提交已同步，刷新上游失败：${e}`);
  }
  return null;
}

async function mergeLocal(
  from: GitRepository,
  to: GitRepository,
  preview: Awaited<ReturnType<typeof compareLocal>>
) {
  const { source, target, targetOnly } = preview;
  const hash = source.headCommitHash;
  await fetchLocal(to, from, hash);
  if (targetOnly) {
    const check = await to.command(
      [
        "merge-tree",
        "--write-tree",
        "--name-only",
        target.headCommitHash,
        hash,
      ],
      true
    );
    if (check.exitCode === 1) {
      // Skip the tree ID and stop before Git's detailed conflict diagnostics.
      const files = check.stdout
        .toString()
        .split(/\r?\n\r?\n/)[0]
        .split(/\r?\n/)
        .slice(1);
      throw new Error(
        `存在冲突，请在目标仓库的终端手动合并：\n${files.join("\n")}`
      );
    }
    if (check.exitCode !== 0)
      throw new Error(
        `预合并失败，请检查 Git 版本：${check.stderr.toString().trim()}`
      );
    // 部分 Git 版本的 ort 合并会覆盖同名忽略文件，即便指定了 --no-overwrite-ignore。
    const tree = check.stdout.toString().split(/\r?\n/, 1)[0];
    const added = await to.command([
      "diff",
      "--no-renames",
      "--diff-filter=A",
      "--name-only",
      "-z",
      target.headCommitHash,
      tree,
      "--",
    ]);
    for (const file of added.stdout.toString().split("\0").filter(Boolean)) {
      try {
        await fs.lstat(path.join(to.root, file));
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") continue;
        throw new Error(`无法检查目标路径 ${file}：${e}`);
      }
      throw new Error(`合并会覆盖目标仓库的本地文件，请先移走：\n${file}`);
    }
  }
  if (!isDeepStrictEqual(await head(to), target))
    throw new Error("目标仓库已变化，请刷新后再同步");
  const reason = await syncBlocker(to, targetOnly > 0);
  if (reason) throw new Error(reason);
  await to.command([
    "merge",
    "--no-edit",
    "--no-stat",
    "--no-autostash",
    "--no-overwrite-ignore",
    ...(targetOnly
      ? [
          "--no-ff",
          "-m",
          `Merge local branch '${source.branch}' into ${target.branch}`,
        ]
      : ["--ff-only"]),
    "--",
    hash,
  ]);
}
