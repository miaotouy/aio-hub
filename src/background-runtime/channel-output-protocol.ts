// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
/** Opaque task-owned media. The original base64 text or binary representation is preserved. */
export type ChannelOutputRef = {
  id: string;
  encoding: "base64" | "binary" | "json";
  byteLength: number;
};
export type ChannelOutputChunk = {
  base64: string;
  offset: number;
  nextOffset: number;
  totalBytes: number;
};
export const CHANNEL_OUTPUT_MAX_BYTES = 64 * 1024 * 1024;
export const CHANNEL_OUTPUT_CHUNK_BYTES = 192 * 1024;
