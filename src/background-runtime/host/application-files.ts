// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

export function absoluteFilePath(value: unknown): string {
  if (typeof value !== "string" || !value || value.includes("\0"))
    throw new Error("需要有效的文件路径");
  if (value.startsWith("file:")) value = fileURLToPath(value);
  if (!path.isAbsolute(value as string))
    throw new Error("文件路径必须为绝对路径或指定基目录");
  return path.normalize(value as string);
}

/** Resolve existing ancestors too, including a file that a directory publication will replace. */
export async function canonicalPath(filename: string): Promise<string> {
  let current = absoluteFilePath(filename);
  const suffix: string[] = [];
  for (;;) {
    try {
      return path.join(await fs.realpath(current), ...suffix.reverse());
    } catch (error) {
      if (
        !["ENOENT", "ENOTDIR"].includes(
          (error as NodeJS.ErrnoException).code ?? ""
        )
      )
        throw error;
      const entry = await fs
        .lstat(current)
        .catch((failure: NodeJS.ErrnoException) => {
          if (!["ENOENT", "ENOTDIR"].includes(failure.code ?? ""))
            throw failure;
          return undefined;
        });
      if (entry?.isSymbolicLink())
        throw new Error("路径包含无法解析的符号链接");
      const parent = path.dirname(current);
      if (parent === current) throw error;
      suffix.push(path.basename(current));
      current = parent;
    }
  }
}
export async function writeAtomic(
  target: string,
  content: string | Uint8Array,
  mode?: number
): Promise<void> {
  await fs.mkdir(path.dirname(target), { recursive: true });
  const temp = target + "." + crypto.randomUUID() + ".tmp";
  try {
    await fs.writeFile(temp, content, { mode });
    await fs.rename(temp, target);
  } finally {
    await fs.rm(temp, { force: true }).catch(() => {});
  }
}
/** Portable on Windows too: reject ADS, device names and normalization aliases. */
export function relativeApplicationPath(value: unknown): string {
  if (typeof value !== "string" || !value || value.length > 4096)
    throw new Error("需要有效的应用相对路径");
  const parts = value.split("/");
  for (const part of parts) {
    if (
      !part ||
      part === "." ||
      part === ".." ||
      /[\\:<>"|?*\x00-\x1f]/.test(part) ||
      /[. ]$/.test(part) ||
      /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)
    )
      throw new Error("应用相对路径包含无效名称或越界片段");
  }
  return parts.join("/");
}
/** Fixed private names need lexical validation only; trusted data subdirectories may be mounted. */
export function applicationPath(root: string, relative: unknown): string {
  const safe = relativeApplicationPath(relative);
  return path.join(absoluteFilePath(root), ...safe.split("/"));
}

/** External names stay inside their domain, including through links beneath its mounted root. */
export async function containedApplicationPath(
  domainRoot: string,
  relative: unknown
): Promise<string> {
  const target = applicationPath(domainRoot, relative);
  const [realRoot, realTarget] = await Promise.all([
    canonicalPath(domainRoot),
    canonicalPath(target),
  ]);
  const inside = path.relative(realRoot, realTarget);
  if (
    inside === ".." ||
    inside.startsWith(".." + path.sep) ||
    path.isAbsolute(inside)
  )
    throw new Error("资源路径超出所属数据目录，请检查目录中的链接");
  return target;
}

/** Imported app-relative names use their top-level data directory as the mounted domain. */
export function applicationDomainPath(
  root: string,
  relative: unknown
): Promise<string> {
  const safe = relativeApplicationPath(relative);
  const separator = safe.indexOf("/");
  return separator < 0
    ? containedApplicationPath(root, safe)
    : containedApplicationPath(
        applicationPath(root, safe.slice(0, separator)),
        safe.slice(separator + 1)
      );
}
