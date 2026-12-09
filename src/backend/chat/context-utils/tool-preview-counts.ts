// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

/** Largest-remainder allocation keeps local estimates additive, including JSON framing. */
export function apportionToolTokens(counts: number[], total: number): number[] {
  const sum = counts.reduce((value, count) => value + count, 0);
  if (!counts.length) return [];
  const shares = counts.map((count) =>
    sum > 0 ? (count / sum) * total : total / counts.length
  );
  const result = shares.map(Math.floor);
  const order = shares
    .map((share, index) => ({ index, remainder: share % 1 }))
    .sort((a, b) => b.remainder - a.remainder || a.index - b.index);
  const remaining = total - result.reduce((value, count) => value + count, 0);
  for (let index = 0; index < remaining; index++) result[order[index].index]++;
  return result;
}
