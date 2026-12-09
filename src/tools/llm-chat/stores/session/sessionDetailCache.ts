// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { toRaw } from "vue";

/** Approximate retained JS payload without allocating a serialized copy of the tree/history. */
export function estimateDetailBytes(value: unknown): number {
  const pending: unknown[] = [value];
  const seen = new WeakSet<object>();
  let bytes = 0;
  while (pending.length) {
    const item = pending.pop();
    if (typeof item === "string") bytes += item.length * 2 + 16;
    else if (typeof item === "number") bytes += 8;
    else if (typeof item === "boolean") bytes += 4;
    else if (item && typeof item === "object") {
      const raw = toRaw(item);
      if (seen.has(raw)) continue;
      seen.add(raw);
      bytes += 64;
      if (ArrayBuffer.isView(raw)) bytes += raw.byteLength;
      else
        for (const [key, child] of Object.entries(raw)) {
          bytes += key.length * 2 + 8;
          pending.push(child);
        }
    }
  }
  return bytes;
}
