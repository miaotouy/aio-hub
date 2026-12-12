// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  basename,
  dirname,
  join,
  normalize,
  sep,
} from "@/platform/native/path";
import { exists, stat, readFile, publishTextFile } from "@/platform/native/fs";
import { MAX_LONG_TEXT_CHARS } from "../composables/useLongTextTranslator";
import { decodeTranslatorFile } from "./fileLoader";
import { messageOf, type BatchRow } from "../core/fileQueue";

export const fileExtensions = ["txt", "md", "markdown", "srt", "vtt"];
export const pathKey = (path: string) =>
  sep() === "\\" ? path.replace(/\//g, "\\").toLowerCase() : path;

// Reject oversized inputs before loading the entire byte buffer in the webview.
async function sourceSize(path: string) {
  const info = await stat(path);
  if (!info.isFile) throw new Error("请选择普通文件");
  if (!info.size) throw new Error("空文件");
  if (info.size > MAX_LONG_TEXT_CHARS * 4 + 4)
    throw new Error("单个文件最多支持 100 万字符，请拆分后重试");
  return info.size;
}

export async function probeFile(input: string): Promise<BatchRow> {
  const path = await normalize(input);
  const name = await basename(path);
  const row: BatchRow = {
    id: crypto.randomUUID(),
    path,
    name,
    size: 0,
    status: "waiting",
    output: "",
    done: 0,
    total: 0,
  };
  try {
    row.size = await sourceSize(path);
    const dot = name.lastIndexOf(".");
    if (dot < 0 || !fileExtensions.includes(name.slice(dot + 1).toLowerCase()))
      throw new Error("暂不支持该格式");
  } catch (error) {
    row.status = "invalid";
    row.error = messageOf(error);
  }
  return row;
}

async function reserve(row: BatchRow, directory: string, used: Set<string>) {
  const dot = row.name.lastIndexOf(".");
  const prefix = await join(
    directory || (await dirname(row.path)),
    row.name.slice(0, dot) + ".translated"
  );
  const ext = row.name.slice(dot);
  for (let i = 0; ; i++) {
    const path = `${prefix}${i ? ` (${i})` : ""}${ext}`;
    const key = pathKey(path);
    if (used.has(key) || (await exists(path))) continue;
    used.add(key);
    return path;
  }
}

export async function planOutputs(rows: BatchRow[], directory: string) {
  const used = new Set(rows.map((row) => pathKey(row.path)));
  for (const row of rows)
    if (row.status === "saved") used.add(pathKey(row.output));
  for (const row of rows) {
    if (row.status === "invalid" || row.status === "saved") continue;
    row.output = await reserve(row, directory, used);
  }
}

export async function saveTranslation(
  row: BatchRow,
  text: string,
  rows: BatchRow[]
) {
  const directory = await dirname(row.output);
  let path = row.output;
  while (!(await publishTextFile(path, text))) {
    const used = new Set(
      rows.flatMap((item) => [pathKey(item.path), pathKey(item.output)])
    );
    path = await reserve(row, directory, used);
    row.output = path;
  }
  return path;
}
export async function readTranslationSource(row: BatchRow) {
  await sourceSize(row.path);
  const bytes = await readFile(row.path);
  row.size = bytes.length;
  const { content } = await decodeTranslatorFile(bytes, row.name, {
    strict: true,
  });
  if (
    content.length > MAX_LONG_TEXT_CHARS &&
    Array.from(content).length > MAX_LONG_TEXT_CHARS
  )
    throw new Error("单个文件最多支持 100 万字符，请拆分后重试");
  return content;
}
