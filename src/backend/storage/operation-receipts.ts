// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
const LIMIT = 64;
/** Entity envelopes retain a bounded recent retry window, including the just-accepted identity. */
export function boundedOperationReceipts<T>(
  previous: Record<string, T> = {},
  latest?: { id: string; value: T }
): Record<string, T> {
  const entries = Object.entries(previous)
    .filter(([id]) => id !== latest?.id)
    .slice(latest ? -(LIMIT - 1) : -LIMIT);
  if (latest) entries.push([latest.id, latest.value]);
  return Object.fromEntries(entries);
}
