// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { FileHandle } from "node:fs/promises";

const chunkSize = 4 * 1024 * 1024;
const maxRecordSize = 16 * 1024 * 1024;
const newline = 10;

export async function transcriptEnd(file: FileHandle): Promise<number> {
  const { size } = await file.stat();
  const buffer = Buffer.alloc(Math.min(size, chunkSize));
  for (let end = size; end > 0; ) {
    const length = Math.min(end, buffer.length);
    const start = end - length;
    const { bytesRead } = await file.read(buffer, 0, length, start);
    const index = buffer.subarray(0, bytesRead).lastIndexOf(newline);
    if (index >= 0) return start + index + 1;
    end = start;
  }
  return 0;
}

export async function readTranscriptPage<T>(
  file: FileHandle,
  after: number,
  parse: (line: string, position: number) => T | undefined,
  limit = Infinity
) {
  const { size } = await file.stat();
  if (size < after) throw new Error("Native transcript was truncated");
  const buffer = Buffer.alloc(Math.min(chunkSize, size - after));
  const { bytesRead } = await file.read(buffer, 0, buffer.length, after);
  const bytes = buffer.subarray(0, bytesRead);
  const events: T[] = [];
  let cursor = 0;
  while (events.length < limit) {
    const end = bytes.indexOf(newline, cursor);
    if (end === -1) break;
    const line = bytes.toString("utf8", cursor, end).trim();
    cursor = end + 1;
    const event = line ? parse(line, after + cursor) : undefined;
    if (event !== undefined) events.push(event);
  }
  if (!cursor && bytesRead === chunkSize) {
    // Read a long record on its own and keep the cursor on a line boundary.
    const parts = [Buffer.from(bytes)];
    for (let position = after + bytesRead; position < size; ) {
      const { bytesRead } = await file.read(
        buffer,
        0,
        Math.min(buffer.length, size - position),
        position
      );
      if (!bytesRead) break;
      const end = buffer.subarray(0, bytesRead).indexOf(newline);
      const length = end === -1 ? bytesRead : end;
      const recordSize = position - after + length;
      if (recordSize > maxRecordSize) parts.length = 0;
      if (end !== -1) {
        const next = position + end + 1;
        if (!parts.length) return { events, next, skippedRecord: true };
        parts.push(buffer.subarray(0, length));
        const line = Buffer.concat(parts, recordSize).toString("utf8").trim();
        const event = line ? parse(line, next) : undefined;
        if (event !== undefined) events.push(event);
        return { events, next };
      }
      if (parts.length) parts.push(Buffer.from(buffer.subarray(0, length)));
      position += bytesRead;
    }
  }
  return { events, next: after + cursor };
}
