// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import fs from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { GitRepository } from "./git-files";
import { head } from "./git-history";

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

export async function compareLocal(from: GitRepository, to: GitRepository) {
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
  return {
    source,
    target,
    sourceOnly,
    targetOnly,
    blockedReason: await syncBlocker(to, sourceOnly > 0 && targetOnly > 0),
  };
}

export async function syncLocal(
  from: GitRepository,
  to: GitRepository,
  expected: unknown
) {
  const preview = await compareLocal(from, to);
  if (preview.blockedReason) throw new Error(preview.blockedReason);
  if (!isDeepStrictEqual(preview, expected) || !preview.sourceOnly)
    throw new Error("仓库状态已变化，请刷新后再同步");
  const { source, target, targetOnly } = preview;
  const hash = source.headCommitHash;
  await to.command([
    "fetch",
    "--no-tags",
    "--no-recurse-submodules",
    "--no-write-fetch-head",
    "--",
    from.root,
    hash,
  ]);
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
  return null;
}
