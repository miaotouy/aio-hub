// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import { ChannelTaskError } from "./channel-tasks";
import { CHANNEL_OUTPUT_CHUNK_BYTES } from "./channel-output-protocol";
import type { ChannelTaskRef } from "./channel-task-protocol";
type Entry = {
  requestId: string;
  buffer: Buffer;
  offset: number;
  expiresAt: number;
};
/** Single-use, task-bound business input. Partially uploaded buffers are never executable. */
export class ChannelInputAssets {
  private entries = new Map<string, Entry>();
  private usedBytes = 0;
  constructor(
    private maxBytes: number,
    private totalBytes: number,
    private maxPending: number,
    private now = Date.now
  ) {}
  prune() {
    for (const [id, value] of this.entries)
      if (value.expiresAt <= this.now()) this.remove(id);
  }
  private remove(id: string) {
    const entry = this.entries.get(id);
    if (entry) this.usedBytes -= entry.buffer.length;
    this.entries.delete(id);
  }
  private get(ref: ChannelTaskRef, id: unknown) {
    this.prune();
    const entry = typeof id === "string" ? this.entries.get(id) : undefined;
    if (!entry)
      throw new ChannelTaskError(
        "TASK_INPUT_EXPIRED",
        "待提交输入已过期，请重新发起请求"
      );
    if (entry.requestId !== ref.requestId)
      throw new ChannelTaskError(
        "INVALID_REQUEST",
        "待提交输入与当前请求不匹配"
      );
    return entry;
  }
  prepare(ref: ChannelTaskRef, byteLength: unknown) {
    this.prune();
    if (
      typeof byteLength !== "number" ||
      !Number.isSafeInteger(byteLength) ||
      byteLength <= 0 ||
      byteLength > this.maxBytes
    )
      throw new ChannelTaskError(
        "TASK_REQUEST_TOO_LARGE",
        "请求输入过大，请减少附件或上下文内容"
      );
    if (
      this.entries.size >= this.maxPending ||
      this.usedBytes + byteLength > this.totalBytes
    )
      throw new ChannelTaskError(
        "TASK_INPUT_CAPACITY_REACHED",
        "待提交输入数量或容量已达上限，请稍后重试"
      );
    const inputId = randomUUID(),
      expiresAt = this.now() + 60_000;
    this.entries.set(inputId, {
      requestId: ref.requestId,
      buffer: Buffer.allocUnsafe(byteLength),
      offset: 0,
      expiresAt,
    });
    this.usedBytes += byteLength;
    return { inputId, expiresAt, chunkBytes: CHANNEL_OUTPUT_CHUNK_BYTES };
  }
  write(ref: ChannelTaskRef, id: unknown, offset: unknown, base64: unknown) {
    const entry = this.get(ref, id);
    if (
      typeof offset !== "number" ||
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      typeof base64 !== "string" ||
      !base64 ||
      base64.length > (CHANNEL_OUTPUT_CHUNK_BYTES * 4) / 3
    )
      throw new ChannelTaskError("INVALID_REQUEST", "输入分块格式无效");
    const chunk = Buffer.from(base64, "base64");
    if (
      !chunk.length ||
      chunk.toString("base64") !== base64 ||
      chunk.length > CHANNEL_OUTPUT_CHUNK_BYTES ||
      offset + chunk.length > entry.buffer.length
    )
      throw new ChannelTaskError("INVALID_REQUEST", "输入分块长度无效");
    if (offset < entry.offset) {
      if (
        offset + chunk.length > entry.offset ||
        !entry.buffer.subarray(offset, offset + chunk.length).equals(chunk)
      )
        throw new ChannelTaskError(
          "TASK_SUBMISSION_CONFLICT",
          "重复提交的输入分块已变化"
        );
      return { nextOffset: offset + chunk.length };
    }
    if (offset !== entry.offset)
      throw new ChannelTaskError("INVALID_REQUEST", "输入分块位置无效");
    chunk.copy(entry.buffer, offset);
    entry.offset += chunk.length;
    return { nextOffset: entry.offset };
  }
  take(
    ref: ChannelTaskRef,
    id: string,
    checkCapacity?: (byteLength: number) => void
  ): unknown {
    const entry = this.get(ref, id);
    if (entry.offset !== entry.buffer.length)
      throw new ChannelTaskError(
        "TASK_INPUT_INCOMPLETE",
        "请求输入尚未传输完成，请重新提交"
      );
    checkCapacity?.(entry.buffer.length);
    this.remove(id);
    try {
      return JSON.parse(entry.buffer.toString("utf8"));
    } catch {
      throw new ChannelTaskError("INVALID_REQUEST", "请求输入格式无效");
    }
  }
  release(ref: ChannelTaskRef, id: unknown) {
    this.prune();
    if (typeof id !== "string")
      throw new ChannelTaskError("INVALID_REQUEST", "待提交输入引用无效");
    if (this.entries.has(id)) {
      this.get(ref, id);
      this.remove(id);
    }
    return { released: true };
  }
  clear() {
    this.entries.clear();
    this.usedBytes = 0;
  }
}
