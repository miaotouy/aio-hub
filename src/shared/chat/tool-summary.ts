// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

export function countToolNames(names: Iterable<string>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const name of names) {
    const label = name || "工具调用";
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return counts;
}

/** Callers reconcile request/result identities before formatting their counts. */
export function formatToolSummary(counts: ReadonlyMap<string, number>): string {
  const labels = [...counts]
    .slice(0, 3)
    .map(([name, count]) => (count > 1 ? `${name} × ${count}` : name));
  if (counts.size > 3) labels.push(`等 ${counts.size} 类工具`);
  return labels.join(" · ");
}
