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
import {
  getToolWorkDirectory,
  sessionWorkspaces,
} from "../../background-runtime/host/tool-work-directory";
import {
  absoluteFilePath,
  relativeApplicationPath,
} from "../../background-runtime/host/application-files";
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
export function decodeWorkspaceReference(value: string): string {
  if (!/^workspace:/i.test(value)) return value;
  try {
    return decodeURIComponent(value.slice("workspace:".length));
  } catch {
    return fail("INVALID_FILE_PATH", "工作区引用的路径编码无效");
  }
}

export function workspacePath(value: unknown): string {
  try {
    return relativeApplicationPath(value);
  } catch {
    return fail(
      "INVALID_FILE_PATH",
      "请使用当前会话工作区相对路径，子目录用 / 分隔"
    );
  }
}

export function workspaceFilename(directory: string, relative: string) {
  return targetPath(path.join(directory, workspacePath(relative)));
}

export function decodeWorkspaceText(bytes: Uint8Array) {
  try {
    const source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    if (source.trim() && !source.includes("\0")) return source;
  } catch {
    /* Show the same actionable diagnostic for binary and malformed text. */
  }
  return fail("INVALID_FILE", "请提供非空的 UTF-8 文本文件");
}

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
  async function resolvePath(
    value: string,
    context: ToolCallContext,
    workspaceOnly = false
  ) {
    const absolute = path.isAbsolute(value) || value.startsWith("file:");
    if (absolute && !workspaceOnly)
      return { filename: targetPath(value), workspaceBound: false };

    if (!context.chatSessionId)
      fail(
        "INVALID_FILE_PATH",
        workspaceOnly
          ? "请在当前角色的聊天中复制素材"
          : "请在会话工作区使用相对路径，或提供绝对路径"
      );
    const workspace = await getToolWorkDirectory(root, context.chatSessionId);
    let filename: string;
    if (absolute) filename = targetPath(value);
    else {
      const relative = decodeWorkspaceReference(value);
      if (
        !relative ||
        relative.length > 4096 ||
        /[\x00-\x1f]/.test(relative) ||
        path.win32.isAbsolute(relative) ||
        /^[a-z][a-z0-9+.-]*:/i.test(relative)
      )
        fail("INVALID_FILE_PATH", "请提供有效的工作区相对路径");
      filename = targetPath(path.resolve(workspace, relative));
    }
    if (!withinPath(filename, workspace))
      fail("INVALID_FILE_PATH", "请使用当前会话工作区内的路径");
    return { filename, workspaceBound: true };
  }

  async function checkPaths(
    method: string,
    paths: string[],
    context: ToolCallContext,
    workspacePaths: ReadonlySet<string> = new Set()
  ) {
    const saved = await load();
    const scope = await sessionWorkspaces(root, context.chatSessionId);
    const policy = { ...saved, sessionWorkspaces: scope };
    const stamp = JSON.stringify(saved),
      security = new FileSecurity(policy);
    const resolved = new Map<string, string>();
    const current = scope.current;
    const ensureWorkspace = (filename: string, target: string) => {
      const workspaceDerived =
        workspacePaths.size > 0 &&
        current &&
        !paths.includes(filename) &&
        withinPath(filename, current);
      if (
        (workspacePaths.has(filename) || workspaceDerived) &&
        (!current || !withinPath(target, current))
      )
        fail("INVALID_FILE_PATH", "请使用当前会话工作区内的文件");
    };
    let approval = false;
    for (const filename of paths) {
      context.signal.throwIfAborted();
      const target = await canonicalPath(filename);
      ensureWorkspace(filename, target);
      resolved.set(filename, target);
      if (workspacePaths.has(filename) && !paths.includes(target))
        resolved.set(target, target);
      approval = (await security.needsApproval(filename)) || approval;
    }
    if (["delete_file", "copy_file", "move_file"].includes(method)) {
      // Asset copies authorize their source through the current Agent's reader.
      const [source, destination] =
        method === "copy_file" && paths.length === 1
          ? [undefined, paths[0]]
          : paths;
      if (
        source &&
        (await fs.lstat(source).then(
          () => true,
          (error) => {
            if (missing(error)) return false;
            throw error;
          }
        ))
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
    return {
      approval,
      scope,
      policy,
      stamp,
      resolved,
      current,
      ensureWorkspace,
    };
  }

  async function authorize(
    method: string,
    paths: string[],
    context: ToolCallContext,
    mode: "read" | "write" = "read",
    workspacePaths: ReadonlySet<string> = new Set()
  ): Promise<FileAccess> {
    const {
      approval,
      scope,
      policy,
      stamp,
      resolved,
      current,
      ensureWorkspace,
    } = await checkPaths(method, paths, context, workspacePaths);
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
        ensureWorkspace(filename, target);
        if (resolved.has(filename) && target !== resolved.get(filename))
          fail("FILE_PATH_CHANGED", "文件路径已变化，请重新发起操作");
      }
      context.signal.throwIfAborted();
    };
    await guard();
    // Recursive publication checks each missing parent. The private container itself
    // belongs to the app and may never be listed or created by a chat tool.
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
    const target =
        access.paths.get(filename) ?? (await canonicalPath(filename)),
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

  async function readWorkspaceBytes(
    filename: string,
    context: ToolCallContext,
    method: "read_file" | "render_preview"
  ) {
    const access = await authorize(
      method,
      [filename],
      context,
      "read",
      new Set([filename])
    );
    try {
      return (await readBytes(filename, access, context.signal)).bytes;
    } catch (error) {
      if (missing(error))
        fail("FILE_NOT_FOUND", "找不到文件，请检查当前会话工作区中的相对路径");
      throw error;
    }
  }

  return { resolvePath, checkPaths, authorize, readBytes, readWorkspaceBytes };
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
  loadPolicy?: () => Promise<ContextFilePolicy>,
  lanes = new FileOperationLanes()
) {
  const { authorize, readBytes, readWorkspaceBytes } = createFileAccess(
    root,
    loadPolicy ??
      (() => new ContextFilePolicyReader(root, async () => []).load())
  );
  return {
    async readWorkspaceText(value: string, context: ToolCallContext) {
      if (!context.chatSessionId)
        fail(
          "REFERENCE_CHAT_REQUIRED",
          "请在原稿所在的聊天会话中读取工作区文件"
        );
      const directory = await getToolWorkDirectory(root, context.chatSessionId);
      const target = workspaceFilename(
        directory,
        decodeWorkspaceReference(value)
      );
      const bytes = await lanes.run(
        [target],
        context.signal,
        () => readWorkspaceBytes(target, context, "read_file"),
        "read"
      );
      return decodeWorkspaceText(bytes);
    },
    readFileBytes(filename: string, context: ToolCallContext) {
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
