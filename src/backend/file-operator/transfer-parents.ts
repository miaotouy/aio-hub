// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import type { Stats } from "node:fs";
import path from "node:path";
import { canonicalPath } from "../../background-runtime/host/file-security";
import { ToolRuntimeError } from "../tools/types";
import type {
  ReplacementInfo,
  ReplacementParentPlan,
  ReplacementOperation,
} from "./transfer-journal";

interface Access {
  guard(paths?: string[]): Promise<void>;
}
const identity = (info: ReplacementInfo) =>
  JSON.stringify([info.dev, info.ino, info.directory]);
function info(value: Stats): ReplacementInfo {
  return {
    dev: value.dev,
    ino: value.ino,
    size: value.size,
    mtimeMs: value.mtimeMs,
    ctimeMs: value.ctimeMs,
    atimeMs: value.atimeMs,
    mode: value.mode,
    directory: value.isDirectory(),
  };
}
async function stat(filename: string) {
  return fs.lstat(filename).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
}
function changed(): never {
  throw new ToolRuntimeError(
    "FILE_PATH_CHANGED",
    "目标父目录已变化，请检查保留路径后重试"
  );
}
export async function findMissingParents(parent: string) {
  const paths: string[] = [];
  for (;;) {
    const current = await stat(parent);
    if (current) return { anchorPath: parent, current, paths: paths.reverse() };
    paths.push(parent);
    if (paths.length > 256 || path.dirname(parent) === parent) changed();
    parent = path.dirname(parent);
  }
}
/** Capture the nearest existing physical ancestor before any mkdir; the journal persists this intent first. */
export async function planTransferParents(
  target: string,
  access: Access,
  includeTarget = false
): Promise<ReplacementParentPlan | undefined> {
  const parent = includeTarget ? target : path.dirname(target);
  await access.guard([parent]);
  const { anchorPath, current, paths } = await findMissingParents(parent);
  if (
    !current.isDirectory() ||
    (await canonicalPath(anchorPath)) !== anchorPath
  )
    changed();
  return paths.length
    ? { anchorPath, anchor: info(current), paths }
    : undefined;
}
/** Existing planned directories need an exact creation checkpoint; unrecorded or replaced directories stay untouched. */
export async function inspectTransferParents(
  plan: ReplacementParentPlan,
  owned: Map<string, ReplacementInfo>
) {
  const anchor = await stat(plan.anchorPath);
  if (
    !anchor ||
    !anchor.isDirectory() ||
    identity(info(anchor)) !== identity(plan.anchor) ||
    (await canonicalPath(plan.anchorPath)) !== plan.anchorPath
  )
    changed();
  const present: string[] = [];
  for (const filename of plan.paths) {
    const current = await stat(filename);
    if (!current) break;
    const expected = owned.get(filename);
    if (
      !expected ||
      !current.isDirectory() ||
      identity(info(current)) !== identity(expected) ||
      (await canonicalPath(filename)) !== filename
    )
      changed();
    present.push(filename);
  }
  return present;
}
export async function createTransferParents(
  plan: ReplacementParentPlan,
  owned: Map<string, ReplacementInfo>,
  operation: ReplacementOperation | undefined,
  access: Access
) {
  for (const filename of plan.paths) {
    await access.guard([filename]);
    const present = await inspectTransferParents(plan, owned);
    if (present.length !== owned.size) changed();
    await fs.mkdir(filename);
    const current = info(await fs.lstat(filename));
    if (!current.directory) changed();
    owned.set(filename, current);
    operation?.remember("parents", filename, current);
    await access.guard([filename]);
    await inspectTransferParents(plan, owned);
  }
  operation?.parentsReady(owned.get(plan.paths[plan.paths.length - 1])!);
}
/** Roll back only recorded empty directories, deepest first. Existing children and external edits remain available. */
export async function removeTransferParents(
  plan: ReplacementParentPlan,
  owned: Map<string, ReplacementInfo>
): Promise<boolean> {
  try {
    const present = await inspectTransferParents(plan, owned);
    for (const filename of present.reverse()) {
      await inspectTransferParents(plan, owned);
      await fs.rmdir(filename);
    }
    return true;
  } catch {
    return false;
  }
}
