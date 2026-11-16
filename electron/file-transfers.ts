// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import { FileSecurity, resolveSecurityPath, withinPath } from "./file-security";

export async function transferPath(
  args: Record<string, unknown>,
  move: boolean
): Promise<void> {
  const resolvedSource = await resolveSecurityPath(args.sourcePath);
  const resolvedTarget = await resolveSecurityPath(args.targetPath);
  const source = args.sourcePath as string,
    target = args.targetPath as string;
  const info = await fs.stat(source);
  if (
    withinPath(resolvedSource, resolvedTarget) &&
    withinPath(resolvedTarget, resolvedSource)
  )
    throw new Error("源路径与目标路径相同，拒绝操作");
  if (info.isDirectory() && withinPath(resolvedTarget, resolvedSource))
    throw new Error("不能将目录移动/复制到其自身内部");
  const existing = await fs
    .lstat(target)
    .catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return undefined;
    });
  if (existing && withinPath(resolvedSource, resolvedTarget))
    throw new Error("目标目录包含源路径，拒绝覆盖该目录");
  if (existing && args.overwrite !== true)
    throw new Error("目标路径已存在: " + target);
  if (args.security != null) {
    const scope = new FileSecurity(args.security);
    await scope.ensureOperation(
      move ? "move_file" : "copy_file",
      args.sourcePath as string,
      args.targetPath as string
    );
  }
  await fs.mkdir(path.dirname(target), { recursive: true });
  if (existing) await fs.rm(target, { recursive: true, force: true });
  if (move) {
    try {
      await fs.rename(source, target);
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
    }
  }
  await fs.cp(source, target, {
    recursive: true,
    dereference: true,
    force: false,
    errorOnExist: true,
  });
  if (move) {
    try {
      await fs.rm(source, { recursive: true });
    } catch (error) {
      throw new Error("内容已复制到目标，删除源路径失败: " + String(error));
    }
  }
}
