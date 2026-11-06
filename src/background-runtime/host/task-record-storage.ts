// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import { applicationPath, writeAtomic } from "./application-files";
import type {
  ChannelTaskRecordFile,
  ChannelTaskRecordStorage,
} from "../channel-task-records";
const FILE = "llm-runtime/task-records.json";
const MAX_BYTES = 4 * 1024 * 1024;
/** Only the host-selected application root selects the metadata journal. */
export class NodeTaskRecordStorage implements ChannelTaskRecordStorage {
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
        throw new Error("请求记录文件大小无效");
      const buffer = Buffer.alloc(MAX_BYTES + 1);
      let size = 0;
      while (size < buffer.length) {
        const { bytesRead } = await file.read(
          buffer,
          size,
          buffer.length - size,
          null
        );
        if (!bytesRead) break;
        size += bytesRead;
      }
      if (size > MAX_BYTES) throw new Error("请求记录文件过大");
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
  async write(value: ChannelTaskRecordFile) {
    const text = JSON.stringify(value);
    if (Buffer.byteLength(text) > MAX_BYTES)
      throw new Error("请求记录文件过大");
    const target = await applicationPath(this.root, FILE);
    await writeAtomic(target, text);
    await applicationPath(this.root, FILE);
  }
}
