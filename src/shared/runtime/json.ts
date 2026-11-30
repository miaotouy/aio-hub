// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { JsonValue } from "./tools";
/** JSON object order has no meaning in durable operation identity. Array order does. */
export function stableJson(value: JsonValue): string {
  if (!value || typeof value !== "object") return JSON.stringify(value);
  const chunks: string[] = [];
  const write = (item: JsonValue, arraySlot = false): void => {
    if (Array.isArray(item)) {
      chunks.push("[");
      for (let index = 0; index < item.length; index++) {
        if (index) chunks.push(",");
        write(item[index], true);
      }
      chunks.push("]");
    } else if (item && typeof item === "object") {
      chunks.push("{");
      Object.keys(item)
        .sort()
        .forEach((key, index) => {
          if (index) chunks.push(",");
          chunks.push(JSON.stringify(key), ":");
          write(item[key]);
        });
      chunks.push("}");
    } else {
      const serialized = JSON.stringify(item);
      // Retain the existing identity of optional fields before JSON transport.
      chunks.push(
        serialized === undefined ? (arraySlot ? "" : "undefined") : serialized
      );
    }
  };
  // Join once: nested tool output can otherwise be copied at every ancestor.
  write(value);
  return chunks.join("");
}
