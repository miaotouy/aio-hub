// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import {
  FileSecurity,
  withinPath,
  type AgentFileSecurity,
} from "../../background-runtime/host/file-security";
import { sessionWorkspaces } from "../../background-runtime/host/tool-work-directory";
import { ToolRuntimeError } from "../tools/types";

/** Message links can name existing session files, never grant access to arbitrary paths. */
export async function resolveWorkspaceFile(
  root: string,
  id: unknown,
  file: unknown,
  policy: AgentFileSecurity
) {
  if (
    typeof id !== "string" ||
    !id ||
    id.length > 1024 ||
    typeof file !== "string" ||
    !file ||
    file.includes("\0")
  )
    throw new ToolRuntimeError("INVALID_ARGUMENTS", "请选择会话工作区中的文件");
  const scope = await sessionWorkspaces(root, id);
  const directory = scope.current!;
  const target = path.resolve(directory, file);
  const unavailable = () =>
    new ToolRuntimeError(
      "WORKSPACE_FILE_UNAVAILABLE",
      "无法访问文件，请在当前会话工作区检查文件位置和访问权限"
    );
  if (
    !withinPath(target, directory) ||
    path.relative(directory, target).includes(":")
  )
    throw unavailable();
  const actual = await fs.realpath(target).catch(() => {
    throw unavailable();
  });
  if (!withinPath(actual, directory)) throw unavailable();
  const security = new FileSecurity({ ...policy, sessionWorkspaces: scope });
  await security.ensurePath(actual);
  const stat = await fs.stat(actual);
  if (!stat.isFile()) throw unavailable();
  security.ensureSize(stat.size);
  return { path: actual, size: stat.size };
}
