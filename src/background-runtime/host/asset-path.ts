// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import path from "node:path";
import { canonicalPath, withinPath } from "./file-security";

export function scopedPath(root: string, relative: string): string {
  if (path.isAbsolute(relative)) throw new Error("基目录路径必须为相对路径");
  const full = path.resolve(root, relative);
  const rel = path.relative(root, full);
  if (rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel))
    throw new Error("路径超出基目录");
  return full;
}
/** Both lexical and real ancestor checks apply to every resource, index and derived-data path. */
export async function assetPath(
  root: string,
  relative: unknown
): Promise<string> {
  if (typeof relative !== "string" || relative.includes("\0"))
    throw new TypeError("资产相对路径需为有效文本");
  const input = relative.replace(/\\/g, "/");
  if (!input || input.includes(":")) throw new Error("资产相对路径无效");
  const target = scopedPath(root, input);
  const resolved = await canonicalPath(target),
    realRoot = await canonicalPath(root);
  if (resolved === realRoot || !withinPath(resolved, realRoot))
    throw new Error("资产路径超出存储目录");
  return target;
}
