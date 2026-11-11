// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import type { Stats } from "node:fs";
import {
  absoluteFilePath,
  canonicalPath,
} from "../../background-runtime/host/application-files";
import {
  FileSecurity,
  withinPath,
} from "../../background-runtime/host/file-security";
import { ToolRuntimeError, type ToolCallContext } from "../tools/types";
import { publishFile } from "./transfer";
import type { FileReplacementJournals } from "./transfer-journal";
const version = (s: Stats) =>
  JSON.stringify([s.dev, s.ino, s.size, s.mtimeMs, s.ctimeMs]);
const identity = (s: Stats) => JSON.stringify([s.dev, s.ino]);
/** Capture a user-selected external target before serialization, then use ordinary recoverable publication. */
export async function prepareSelectedFile(
  root: string,
  target: string,
  maxBytes: number,
  context: ToolCallContext,
  journals: FileReplacementJournals
) {
  const destination = absoluteFilePath(target),
    directory = path.dirname(destination),
    appRoot = await canonicalPath(root),
    realDirectory = await canonicalPath(directory);
  const invalid = (message: string): never => {
    throw new ToolRuntimeError("EXPORT_PATH_INVALID", message);
  };
  const direct = async (name: string) => {
    const resolved = await canonicalPath(name);
    if (!withinPath(resolved, realDirectory)) invalid("导出路径超出选择目录");
    if (withinPath(resolved, appRoot) || withinPath(name, root))
      invalid("请选择应用数据目录以外的导出路径");
  };
  await direct(directory);
  await direct(destination);
  const parent = await fs.stat(directory);
  if (!parent.isDirectory()) invalid("请选择已有的导出目录");
  const guard = async (paths: string[] = []) => {
    context.signal.throwIfAborted();
    await direct(directory);
    if ((await canonicalPath(directory)) !== realDirectory)
      invalid("导出目录已变化，请重新选择目录");
    const current = await fs.stat(directory);
    if (!current.isDirectory() || identity(current) !== identity(parent))
      invalid("导出目录已变化，请重新选择目录");
    for (const name of paths) {
      if (!withinPath(await canonicalPath(name), realDirectory))
        invalid("导出路径超出选择目录");
      await direct(name);
    }
  };
  const initial = await fs
    .lstat(destination)
    .catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return undefined;
    });
  if (initial && !initial.isFile()) invalid("请选择普通文件作为导出目标");
  return {
    destination,
    publish(bytes: Uint8Array) {
      if (bytes.byteLength > maxBytes)
        throw new ToolRuntimeError(
          "EXPORT_TOO_LARGE",
          "导出内容超过大小限制，请分批导出"
        );
      return publishFile(
        "write_file",
        destination,
        bytes,
        initial ? version(initial) : null,
        {
          guard,
          security: new FileSecurity({
            sandboxMode: "whitelist",
            allowedDirectories: [directory],
            blackListRules: [],
            maxFileSize: maxBytes,
          }),
        },
        context,
        journals
      );
    },
  };
}
