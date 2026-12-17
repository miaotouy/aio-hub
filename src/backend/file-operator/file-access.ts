// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import {
  FileSecurity,
  withinPath,
  canonicalPath,
  type AgentFileSecurity,
} from "../../background-runtime/host/file-security";
import { sessionWorkspaces } from "../../background-runtime/host/tool-work-directory";
import { absoluteFilePath } from "../../background-runtime/host/application-files";
import {
  ContextFilePolicyReader,
  type ContextFilePolicy,
} from "../../background-runtime/host/context-file-policy";
import { ToolRuntimeError, type ToolCallContext } from "../tools/types";
import { FileOperationLanes } from "./lanes";
const missing = (error: unknown) =>
  (error as NodeJS.ErrnoException).code === "ENOENT";
function fail(code: string, message: string): never {
  throw new ToolRuntimeError(code, message);
}
export const fileVersion = (info: Awaited<ReturnType<typeof fs.stat>>) =>
  JSON.stringify([info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs]);

const version = fileVersion;
export function targetPath(value: unknown) {
  const filename = absoluteFilePath(value);
  if (filename.length > 4096 || /[\x00-\x1f]/.test(filename))
    fail("INVALID_FILE_PATH", "文件路径无效或过长");
  if (process.platform === "win32") {
    if (/^\\\\[?.]\\/.test(filename))
      fail("INVALID_FILE_PATH", "请使用普通文件路径");
    const parts = path
      .relative(path.parse(filename).root, filename)
      .split(path.sep)
      .filter(Boolean);
    if (
      parts.some(
        (part) =>
          /[<>:"|?*]/.test(part) ||
          /[. ]$/.test(part) ||
          /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)
      )
    )
      fail("INVALID_FILE_PATH", "文件路径包含无效名称");
  }
  return filename;
}
export interface FileAccess {
  overwritePolicy: "follow" | "always" | "never";
  security: FileSecurity;
  policy: AgentFileSecurity;
  maxReadTextBytes?: number;
  paths: Map<string, string>;
  guard(paths?: string[]): Promise<void>;
}

export function createFileAccess(
  root: string,
  load: () => Promise<ContextFilePolicy>
) {
  async function authorize(
    method: string,
    paths: string[],
    context: ToolCallContext,
    mode: "read" | "write" = "read"
  ): Promise<FileAccess> {
    const saved = await load();
    const scope = await sessionWorkspaces(root, context.chatSessionId);
    const policy = { ...saved, sessionWorkspaces: scope };
    const stamp = JSON.stringify(saved),
      security = new FileSecurity(policy);
    const resolved = new Map<string, string>();
    let approval = false;
    for (const filename of paths) {
      context.signal.throwIfAborted();
      const target = await canonicalPath(filename);
      // A chat embed is scoped more narrowly than ordinary whitelisted reads.
      if (
        method === "render_preview" &&
        (!scope.current || !withinPath(target, scope.current))
      )
        fail("INVALID_FILE_PATH", "请使用当前会话工作区内的文件");
      resolved.set(filename, target);
      approval = (await security.needsApproval(filename)) || approval;
    }
    if (["delete_file", "copy_file", "move_file"].includes(method)) {
      const source = paths[0],
        destination = paths[1];
      if (
        await fs.lstat(source).then(
          () => true,
          (error) => {
            if (missing(error)) return false;
            throw error;
          }
        )
      )
        approval =
          (await security.inspectTree(
            source,
            destination,
            method !== "delete_file",
            method !== "delete_file",
            context.signal
          )) || approval;
      if (
        destination &&
        (await fs.lstat(destination).then(
          () => true,
          (error) => {
            if (missing(error)) return false;
            throw error;
          }
        ))
      )
        approval =
          (await security.inspectTree(
            destination,
            undefined,
            true,
            true,
            context.signal
          )) || approval;
    }
    if (approval)
      await context.requestApproval(
        {
          kind: "permission",
          title: "文件路径需要授权",
          details: { method, paths },
        },
        context.signal
      );
    context.signal.throwIfAborted();
    const { maxReadTextBytes, ...securityPolicy } = policy;
    const granted = { ...securityPolicy, approvalGranted: approval },
      access = new FileSecurity(granted);
    const guard = async (check = paths) => {
      context.signal.throwIfAborted();
      if (JSON.stringify(await load()) !== stamp)
        fail("FILE_POLICY_CHANGED", "文件安全规则已变更，请重新发起操作");
      for (const filename of check) {
        await access.ensurePath(filename);
        const target = await canonicalPath(filename);
        if (resolved.has(filename) && target !== resolved.get(filename))
          fail("FILE_PATH_CHANGED", "文件路径已变化，请重新发起操作");
      }
      context.signal.throwIfAborted();
    };
    await guard();
    // Recursive publication checks each missing parent. The private container itself
    // belongs to the app and may never be listed or created by a chat tool.
    const current = scope.current;
    if (
      mode === "write" &&
      current &&
      [...resolved.values()].some((p) => withinPath(p, current))
    )
      await fs.mkdir(scope.base, { recursive: true });
    return {
      security: access,
      policy: granted,
      maxReadTextBytes,
      paths: resolved,
      guard,
      overwritePolicy: policy.overwritePolicy ?? "follow",
    };
  }
  async function readBytes(
    filename: string,
    access: FileAccess,
    signal: AbortSignal
  ) {
    await access.guard([filename]);
    const target = await canonicalPath(filename),
      handle = await fs.open(target, "r");
    try {
      const before = await handle.stat();
      if (!before.isFile()) fail("INVALID_FILE", "请选择普通文件");
      access.security.ensureSize(before.size);
      const bytes = Buffer.alloc(before.size + 1);
      let size = 0;
      while (size < bytes.length) {
        signal.throwIfAborted();
        const read = await handle.read(bytes, size, bytes.length - size, null);
        if (!read.bytesRead) break;
        size += read.bytesRead;
      }
      access.security.ensureSize(size);
      const after = await handle.stat();
      if (version(before) !== version(after) || size !== before.size)
        fail("FILE_CHANGED", "文件在读取期间发生变化，请重试");
      await access.guard([filename]);
      if (version(await fs.stat(target)) !== version(before))
        fail("FILE_CHANGED", "文件在读取期间被替换，请重试");
      return {
        bytes: bytes.subarray(0, size),
        info: before,
        version: version(before),
      };
    } finally {
      await handle.close();
    }
  }

  return { authorize, readBytes };
}
export interface FileByteReader {
  readFileBytes(
    filename: string,
    context: ToolCallContext
  ): Promise<Uint8Array>;
}
/** Shared authorization and bounded bytes, without tools or conversion resources. */
export function createFileReader(
  root: string,
  loadPolicy?: () => Promise<ContextFilePolicy>
): FileByteReader {
  const { authorize, readBytes } = createFileAccess(
    root,
    loadPolicy ??
      (() => new ContextFilePolicyReader(root, async () => []).load())
  );
  const lanes = new FileOperationLanes();
  return {
    readFileBytes(filename, context) {
      const target = targetPath(filename);
      return lanes.run(
        [target],
        context.signal,
        async () => {
          const access = await authorize("read_file", [target], context);
          return (await readBytes(target, access, context.signal)).bytes;
        },
        "read"
      );
    },
  };
}
