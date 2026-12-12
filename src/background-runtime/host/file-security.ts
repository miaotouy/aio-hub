// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import fs from "node:fs/promises";
import path from "node:path";

export function withinPath(target: string, root: string): boolean {
  const relative = path.relative(root, target);
  return (
    relative !== ".." &&
    !relative.startsWith(".." + path.sep) &&
    !path.isAbsolute(relative)
  );
}
export { canonicalPath } from "./application-files";

/** Resolve links before subsequent '..', including not-yet-created destinations. */
export async function resolveSecurityPath(value: unknown): Promise<string> {
  if (
    typeof value !== "string" ||
    !value ||
    value.includes("\0") ||
    !path.isAbsolute(value)
  )
    throw new Error("安全路径解析要求有效的绝对路径");
  const root = path.parse(value).root;
  let resolved = await fs.realpath(root);
  let missing = false;
  const parts = value
    .slice(root.length)
    .split(process.platform === "win32" ? /[\\/]+/ : /\/+/);
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (missing) throw new Error("无法解析不存在目录后的父路径");
      resolved = path.dirname(resolved);
      continue;
    }
    resolved = path.join(resolved, part);
    try {
      await fs.lstat(resolved);
      resolved = await fs.realpath(resolved);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      // A dangling link must not become a newly-authorized destination.
      if (
        (
          await fs.lstat(resolved).catch((failure: NodeJS.ErrnoException) => {
            if (failure.code !== "ENOENT") throw failure;
            return undefined;
          })
        )?.isSymbolicLink()
      )
        throw new Error("路径包含无法解析的符号链接");
      missing = true;
    }
  }
  return resolved;
}
export interface SessionWorkspaceScope {
  base: string;
  current?: string;
}
/** Apply to resolved paths even when the user allows a broader parent directory. */
export function checkSessionWorkspace(
  target: string,
  scope: SessionWorkspaceScope
) {
  if (!withinPath(target, scope.base)) return false;
  if (!scope.current || !withinPath(target, scope.current))
    throw new Error("只能访问当前会话的工作区，请将共享文件放到全局工作区");
  return true;
}
export interface AgentFileSecurity {
  /** Derived by the execution owner, never saved as a user grant. */
  sessionWorkspaces?: SessionWorkspaceScope;
  allowedDirectories: string[];
  blackListRules: { path: string; type: "block" | "approve" }[];
  sandboxMode: "whitelist" | "blacklist";
  approvalGranted?: boolean;
  maxFileSize?: number;
}
export class FileSecurity {
  private config: AgentFileSecurity;
  readonly maxSize: number;
  constructor(value: unknown) {
    const config = value as AgentFileSecurity;
    if (
      !config ||
      !["whitelist", "blacklist"].includes(config.sandboxMode) ||
      !Array.isArray(config.allowedDirectories) ||
      !Array.isArray(config.blackListRules) ||
      (config.approvalGranted !== undefined &&
        typeof config.approvalGranted !== "boolean")
    )
      throw new TypeError("文件安全配置无效");
    this.maxSize = config.maxFileSize ?? 10 * 1024 * 1024;
    if (!Number.isSafeInteger(this.maxSize) || this.maxSize < 0)
      throw new TypeError("文件大小限制无效");
    this.config = config;
  }
  ensureSize(size: number) {
    if (size > this.maxSize)
      throw new Error("文件大小超过限制：" + this.maxSize + " 字节");
  }
  async needsApproval(filename: string): Promise<boolean> {
    const resolved = await resolveSecurityPath(filename);
    const ownWorkspace =
      this.config.sessionWorkspaces &&
      checkSessionWorkspace(resolved, this.config.sessionWorkspaces);
    if (!ownWorkspace && this.config.sandboxMode === "whitelist") {
      let allowed = false;
      for (const directory of this.config.allowedDirectories) {
        try {
          allowed ||= withinPath(
            resolved,
            await resolveSecurityPath(directory)
          );
        } catch {
          /* Legacy relative or unresolvable grants do not authorize a path. */
        }
      }
      if (!allowed) throw new Error("安全沙箱拦截：路径不在白名单目录中");
    }
    let approval = false;
    for (const rule of this.config.blackListRules) {
      if (!rule || !["block", "approve"].includes(rule.type))
        throw new TypeError("文件安全规则无效");
      const root = await resolveSecurityPath(rule.path);
      if (withinPath(resolved, root)) {
        if (rule.type === "block")
          throw new Error("安全沙箱拦截：路径属于禁止访问的死区");
        approval = true;
      }
    }
    return approval;
  }
  async ensurePath(filename: string) {
    if ((await this.needsApproval(filename)) && !this.config.approvalGranted)
      throw new Error("路径需要人工审批");
  }
  async allowsChild(filename: string): Promise<boolean> {
    try {
      await this.ensurePath(filename);
      return true;
    } catch {
      return false;
    }
  }
  async inspectTree(
    source: string,
    target?: string,
    rejectLinks = false,
    checkSize = false,
    signal?: AbortSignal
  ): Promise<boolean> {
    let approval = false;
    const stack = [{ source, target }];
    while (stack.length) {
      signal?.throwIfAborted();
      const current = stack.pop()!;
      approval = (await this.needsApproval(current.source)) || approval;
      if (current.target)
        approval = (await this.needsApproval(current.target)) || approval;
      const stat = await fs.lstat(current.source);
      if (checkSize && stat.isFile()) this.ensureSize(stat.size);
      if (stat.isSymbolicLink()) {
        if (rejectLinks)
          throw new Error("目录流转包含符号链接，请单独处理该链接");
        continue;
      }
      if (stat.isDirectory())
        for (const name of await fs.readdir(current.source))
          stack.push({
            source: path.join(current.source, name),
            target: current.target
              ? path.join(current.target, name)
              : undefined,
          });
    }
    return approval;
  }
  async inspectOperation(
    method: string,
    filename?: string,
    source?: string,
    target?: string
  ): Promise<boolean> {
    if (method === "delete_file") {
      if (!filename) throw new Error("缺少删除路径");
      return this.inspectTree(filename);
    }
    if (method !== "copy_file" && method !== "move_file")
      throw new Error("不支持的目录安全检查操作");
    if (!source || !target) throw new Error("缺少源路径或目标路径");
    let approval = await this.inspectTree(
      source,
      target,
      true,
      method === "copy_file"
    );
    const existing = await fs
      .lstat(target)
      .catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
        return undefined;
      });
    if (existing)
      approval = (await this.inspectTree(target, undefined, true)) || approval;
    return approval;
  }
  async ensureOperation(method: string, source: string, target: string) {
    if (
      (await this.inspectOperation(method, undefined, source, target)) &&
      !this.config.approvalGranted
    )
      throw new Error("目录中包含需要人工审批的路径，请确认后重试");
  }
  async ensureDeletion(filename: string, signal?: AbortSignal) {
    if (
      (await this.inspectTree(filename, undefined, false, false, signal)) &&
      !this.config.approvalGranted
    )
      throw new Error("目录中包含需要人工审批的路径，请确认后重试");
  }
  async readBytes(filename: string): Promise<Buffer> {
    await this.ensurePath(filename);
    const handle = await fs.open(filename, "r");
    try {
      const info = await handle.stat();
      if (!info.isFile()) throw new Error("路径必须是普通文件");
      this.ensureSize(info.size);
      const chunks: Buffer[] = [];
      let size = 0;
      for (;;) {
        const chunk = Buffer.alloc(Math.min(65536, this.maxSize - size + 1));
        const { bytesRead } = await handle.read(chunk);
        if (!bytesRead) break;
        size += bytesRead;
        this.ensureSize(size);
        chunks.push(chunk.subarray(0, bytesRead));
      }
      return Buffer.concat(chunks);
    } finally {
      await handle.close();
    }
  }
}
