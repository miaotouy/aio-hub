// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import { ChannelTaskError } from "./channel-tasks";
import {
  CHANNEL_OUTPUT_CHUNK_BYTES,
  type ChannelOutputRef,
  type ChannelOutputChunk,
} from "./channel-output-protocol";
import type { LlmResponse } from "../llm-apis/types";
import type { EmbeddingResponse } from "../llm-apis/embedding-types";

type Entry = { ref: ChannelOutputRef; bytes: Buffer };
/** Shared byte budget over retained task media. Release, expiry, failed projection and shutdown all return capacity. */
export class ChannelOutputAssets {
  private tasks = new Map<string, Map<string, Entry>>();
  private usedBytes = 0;
  constructor(
    private taskBytes: number,
    private totalBytes: number
  ) {}
  project<T extends LlmResponse | EmbeddingResponse>(
    taskId: string,
    response: T
  ): T {
    if (!("content" in response)) return response;
    const entries = new Map<string, Entry>();
    const seen = new Map<string | ArrayBuffer, ChannelOutputRef>();
    let allocated = 0;
    const take = (value: string | ArrayBuffer | undefined) => {
      if (
        value === undefined ||
        (typeof value === "string" && Buffer.byteLength(value) <= 64 * 1024)
      )
        return;
      if (typeof value !== "string" && !(value instanceof ArrayBuffer)) return;
      const old = seen.get(value);
      if (old) return old;
      const size =
        typeof value === "string" ? Buffer.byteLength(value) : value.byteLength;
      if (
        allocated + size > this.taskBytes ||
        this.usedBytes + allocated + size > this.totalBytes
      )
        throw new ChannelTaskError(
          "TASK_MEDIA_CAPACITY_REACHED",
          "生成媒体超过后台保留容量，请减少生成数量或释放已完成记录"
        );
      const ref: ChannelOutputRef = {
        id: randomUUID(),
        encoding: typeof value === "string" ? "base64" : "binary",
        byteLength: size,
      };
      entries.set(ref.id, {
        ref,
        bytes:
          typeof value === "string"
            ? Buffer.from(value)
            : Buffer.from(new Uint8Array(value)),
      });
      seen.set(value, ref);
      allocated += size;
      return ref;
    };
    const projectItems = <TItem extends { b64_json?: string | ArrayBuffer }>(
      items: TItem[] | undefined
    ) =>
      items?.map((item) => {
        const outputRef = take(item.b64_json);
        return outputRef ? { ...item, b64_json: undefined, outputRef } : item;
      });
    const projected = {
      ...response,
      images: projectItems(response.images),
      videos: projectItems(response.videos),
      audios: projectItems(response.audios),
    };
    const audioDataRef = take(response.audioData);
    if (audioDataRef)
      Object.assign(projected, { audioData: undefined, audioDataRef });
    const chatAudioDataRef = take(response.audio?.data);
    if (chatAudioDataRef)
      Object.assign(projected, {
        audio: { ...response.audio, data: "" },
        chatAudioDataRef,
      });
    if (entries.size) {
      this.release(taskId);
      this.tasks.set(taskId, entries);
      this.usedBytes += allocated;
    }
    return projected as T;
  }
  envelope(taskId: string, serialized: string): LlmResponse {
    const entries = this.tasks.get(taskId) ?? new Map<string, Entry>();
    const size = Buffer.byteLength(serialized);
    const allocated = [...entries.values()].reduce(
      (sum, entry) => sum + entry.bytes.length,
      0
    );
    if (
      allocated + size > this.taskBytes ||
      this.usedBytes + size > this.totalBytes
    )
      throw new ChannelTaskError(
        "TASK_MEDIA_CAPACITY_REACHED",
        "生成媒体超过后台保留容量，请减少生成数量或释放已完成记录"
      );
    const ref: ChannelOutputRef = {
      id: randomUUID(),
      encoding: "json",
      byteLength: size,
    };
    entries.set(ref.id, { ref, bytes: Buffer.from(serialized) });
    this.tasks.set(taskId, entries);
    this.usedBytes += size;
    return { content: "", outputEnvelopeRef: ref };
  }
  read(taskId: string, assetId: unknown, offset: unknown): ChannelOutputChunk {
    if (
      typeof assetId !== "string" ||
      typeof offset !== "number" ||
      !Number.isSafeInteger(offset) ||
      offset < 0
    )
      throw new ChannelTaskError("INVALID_REQUEST", "媒体读取参数无效");
    const entry = this.tasks.get(taskId)?.get(assetId);
    if (!entry)
      throw new ChannelTaskError(
        "TASK_OUTPUT_NOT_FOUND",
        "媒体结果已释放或不存在，请查询原请求记录"
      );
    if (offset > entry.bytes.length)
      throw new ChannelTaskError("INVALID_REQUEST", "媒体读取位置无效");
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
    for (const entry of this.tasks.get(taskId)?.values() ?? [])
      this.usedBytes -= entry.bytes.length;
    this.tasks.delete(taskId);
  }
  clear() {
    this.tasks.clear();
    this.usedBytes = 0;
  }
}
