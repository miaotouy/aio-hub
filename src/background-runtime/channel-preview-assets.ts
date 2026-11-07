// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import {
  CHANNEL_OUTPUT_CHUNK_BYTES,
  type ChannelOutputChunk,
} from "./channel-output-protocol";
import type { ChannelTaskPartialImage } from "./channel-task-protocol";
import { ChannelTaskError } from "./channel-tasks";

type Entry = {
  taskId: string;
  bytes: Buffer;
  current: boolean;
  leaseUntil: number;
};
/** Latest preview plus leased readers. Optional previews have a separate budget from final media. */
export class ChannelPreviewAssets {
  private entries = new Map<string, Entry>();
  private current = new Map<string, string>();
  private usedBytes = 0;
  constructor(
    private taskBytes: number,
    private totalBytes: number,
    private now = Date.now,
    private leaseMs = 30_000
  ) {}
  private remove(id: string, entry: Entry) {
    this.entries.delete(id);
    this.usedBytes -= entry.bytes.length;
  }
  private prune() {
    for (const [id, entry] of this.entries)
      if (!entry.current && entry.leaseUntil <= this.now())
        this.remove(id, entry);
  }
  project(
    taskId: string,
    base64: string,
    index: number,
    accept?: (image: ChannelTaskPartialImage) => boolean
  ): ChannelTaskPartialImage | undefined {
    this.prune();
    const previousId = this.current.get(taskId),
      previous = previousId ? this.entries.get(previousId) : undefined,
      size = Buffer.byteLength(base64),
      reclaim =
        previous && previous.leaseUntil <= this.now()
          ? previous.bytes.length
          : 0;
    // Small previews stay inline. Replacing the snapshot also retires the old large preview.
    const inline = size <= 64 * 1024;
    const taskUsed = [...this.entries.values()].reduce(
      (sum, entry) => sum + (entry.taskId === taskId ? entry.bytes.length : 0),
      0
    );
    if (
      !inline &&
      (taskUsed - reclaim + size > this.taskBytes ||
        this.usedBytes - reclaim + size > this.totalBytes)
    )
      return;
    const id = randomUUID();
    const image: ChannelTaskPartialImage = inline
      ? { base64, index }
      : { index, outputRef: { id, encoding: "base64", byteLength: size } };
    if (accept && !accept(image)) return;
    if (previous) {
      previous.current = false;
      if (reclaim) this.remove(previousId!, previous);
    }
    this.current.delete(taskId);
    if (inline) return image;
    this.entries.set(id, {
      taskId,
      bytes: Buffer.from(base64),
      current: true,
      leaseUntil: 0,
    });
    this.current.set(taskId, id);
    this.usedBytes += size;
    return { index, outputRef: { id, encoding: "base64", byteLength: size } };
  }
  lease(taskId: string, image: ChannelTaskPartialImage | undefined) {
    const entry = image?.outputRef && this.entries.get(image.outputRef.id);
    if (entry && entry.taskId === taskId)
      entry.leaseUntil = this.now() + this.leaseMs;
  }
  read(
    taskId: string,
    assetId: unknown,
    offset: unknown
  ): ChannelOutputChunk | undefined {
    this.prune();
    const entry =
      typeof assetId === "string" ? this.entries.get(assetId) : undefined;
    if (!entry || entry.taskId !== taskId) return;
    if (
      typeof offset !== "number" ||
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      offset > entry.bytes.length
    )
      throw new ChannelTaskError("INVALID_REQUEST", "媒体读取位置无效");
    entry.leaseUntil = this.now() + this.leaseMs;
    const nextOffset = Math.min(
      offset + CHANNEL_OUTPUT_CHUNK_BYTES,
      entry.bytes.length
    );
    return {
      base64: entry.bytes.subarray(offset, nextOffset).toString("base64"),
      offset,
      nextOffset,
      totalBytes: entry.bytes.length,
    };
  }
  release(taskId: string) {
    for (const [id, entry] of this.entries)
      if (entry.taskId === taskId) this.remove(id, entry);
    this.current.delete(taskId);
  }
  clear() {
    this.entries.clear();
    this.current.clear();
    this.usedBytes = 0;
  }
}
