// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import fs from "node:fs/promises";
import {
  applicationPath,
  writeAtomic,
} from "../../background-runtime/host/application-files";
import type { ToolRuntimeState, ToolRuntimeStorage } from "./storage";
const FILE = "backend/tool-runtime.json";
const MAX_BYTES = 32 * 1024 * 1024;
/** The desktop host supplies the root; page RPC never supplies a storage path. */
export class NodeToolRuntimeStorage implements ToolRuntimeStorage {
  constructor(private root: string) {}
  async read(): Promise<unknown> {
    const target = await applicationPath(this.root, FILE);
    let file;
    try {
      file = await fs.open(target, "r");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
    try {
      const info = await file.stat();
      if (!info.isFile() || info.size > MAX_BYTES)
        throw new Error("工具运行记录文件大小无效");
      const buffer = Buffer.alloc(Math.min(info.size + 1, MAX_BYTES + 1));
      let size = 0;
      while (size < buffer.length) {
        const read = await file.read(buffer, size, buffer.length - size, null);
        if (!read.bytesRead) break;
        size += read.bytesRead;
      }
      if (size > info.size || size > MAX_BYTES)
        throw new Error("工具运行记录在读取时发生变化");
      await applicationPath(this.root, FILE);
      return JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(
          buffer.subarray(0, size)
        )
      );
    } finally {
      await file.close();
    }
  }
  async write(state: ToolRuntimeState) {
    const text = JSON.stringify(state);
    if (Buffer.byteLength(text) > MAX_BYTES)
      throw new Error("工具运行记录已满，请先归档记录");
    const target = await applicationPath(this.root, FILE);
    await writeAtomic(target, text, 0o600);
    await applicationPath(this.root, FILE);
  }
}
