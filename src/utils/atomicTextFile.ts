// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { rename, remove, writeTextFile } from "@/platform/native/fs";

/** 同目录写完再替换，写入中断时保留原文件。调用方负责创建目录。 */
export async function writeTextFileAtomic(path: string, content: string) {
  const temporary = `${path}.${crypto.randomUUID()}.tmp`;
  try {
    await writeTextFile(temporary, content);
    await rename(temporary, path);
  } catch (error) {
    await remove(temporary).catch(() => {});
    throw error;
  }
}
