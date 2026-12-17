// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { BACKGROUND_RUNTIME_MAX_FRAME_BYTES } from "./protocol";

/** Scan each pipe chunk once. Decode only complete lines, including split UTF-8 sequences. */
export function createFrameReader(
  receive: (frame: string) => void,
  tooLarge: () => void,
  limit = BACKGROUND_RUNTIME_MAX_FRAME_BYTES
) {
  let pending: Buffer[] = [];
  let bytes = 0;
  let closed = false;
  return (chunk: Buffer) => {
    if (closed) return;
    let start = 0;
    while (start < chunk.length) {
      const newline = chunk.indexOf(10, start);
      const end = newline < 0 ? chunk.length : newline;
      bytes += end - start;
      if (bytes > limit) {
        pending = [];
        closed = true;
        tooLarge();
        return;
      }
      if (end > start) pending.push(chunk.subarray(start, end));
      if (newline < 0) return;
      if (bytes) {
        const line = pending.length === 1 ? pending[0] : Buffer.concat(pending, bytes);
        pending = [];
        bytes = 0;
        receive(line.toString("utf8"));
      }
      start = end + 1;
    }
  };
}
