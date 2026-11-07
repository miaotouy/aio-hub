// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import fs from "node:fs/promises";
import { ContextFilePolicyReader } from "../../background-runtime/host/context-file-policy";
import type { ContextFilePolicy } from "../../background-runtime/host/context-file-policy";
import {
  canonicalPath,
  FileSecurity,
} from "../../background-runtime/host/file-security";
import { ToolRuntimeError } from "./types";
export interface ToolFileAccess {
  readText(filename: string, signal: AbortSignal): Promise<string>;
}
/** Policy and file size are rechecked for each operation, including after the read. */
export class NodeToolFileAccess implements ToolFileAccess {
  private policy: () => Promise<ContextFilePolicy>;
  constructor(root: string, loadPolicy?: () => Promise<ContextFilePolicy>) {
    const reader = new ContextFilePolicyReader(root, async () => []);
    this.policy = loadPolicy ?? (() => reader.load());
  }
  async readText(filename: string, signal: AbortSignal): Promise<string> {
    signal.throwIfAborted();
    const security = new FileSecurity(await this.policy());
    await security.ensurePath(filename);
    const target = await canonicalPath(filename);
    const file = await fs.open(target, "r");
    try {
      signal.throwIfAborted();
      const info = await file.stat();
      if (!info.isFile())
        throw new ToolRuntimeError("INVALID_FILE", "请选择普通文本文件");
      security.ensureSize(info.size);
      const buffer = Buffer.alloc(info.size + 1);
      let size = 0;
      while (size < buffer.length) {
        signal.throwIfAborted();
        const read = await file.read(buffer, size, buffer.length - size, null);
        if (!read.bytesRead) break;
        size += read.bytesRead;
      }
      security.ensureSize(size);
      if (size > info.size)
        throw new ToolRuntimeError(
          "FILE_CHANGED",
          "文件在读取时发生变化，请重试"
        );
      await security.ensurePath(filename);
      if ((await canonicalPath(filename)) !== target)
        throw new ToolRuntimeError("FILE_CHANGED", "文件路径在读取时发生变化");
      signal.throwIfAborted();
      const text = new TextDecoder("utf-8", { fatal: true }).decode(
        buffer.subarray(0, size)
      );
      if (text.includes(String.fromCharCode(0)))
        throw new ToolRuntimeError("BINARY_FILE", "请选择文本文件");
      return text;
    } finally {
      await file.close();
    }
  }
}
