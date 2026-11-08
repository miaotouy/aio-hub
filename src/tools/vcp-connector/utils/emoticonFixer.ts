// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { VcpEmoticonEntry } from "@/shared/vcp/emoticons";
import type { VcpEmoticonView } from "@/services/vcp-emoticon-projection";
import { getVcpEmoticonProjection } from "../services/vcpEmoticonService";
/** Synchronous asset hook; reactive projection changes are tracked by its caller. */
export function fixVcpEmoticonUrl(input: string): string {
  return resolveVcpEmoticons(input, getVcpEmoticonProjection().view.value);
}
export function resolveVcpEmoticons(
  input: string,
  view: VcpEmoticonView
): string {
  if (!view.baseUrl || !view.imageKey) return input;
  if (/^https?:\/\/\S+$/.test(input.trim()))
    return fixSingleUrl(input.trim(), view);
  return input.replace(/https?:\/\/[^\s"')\]]+/g, (url) =>
    fixSingleUrl(url, view)
  );
}
function fixSingleUrl(input: string, view: VcpEmoticonView): string {
  try {
    const url = new URL(input),
      base = new URL(view.baseUrl);
    if (url.origin !== base.origin || url.username || url.password)
      return input;
    const prefix = base.pathname.replace(/\/+$/, "");
    // Compare encoded path boundaries before decoding any untrusted segments.
    if (!url.pathname.startsWith(prefix + "/")) return input;
    const parts = url.pathname.slice(prefix.length + 1).split("/");
    if (parts[0]?.startsWith("pw=")) parts.shift();
    if (parts.length !== 3 || parts[0] !== "images") return input;
    const category = decodeURIComponent(parts[1]),
      filename = decodeURIComponent(parts[2]);
    if (
      !category.endsWith("表情包") ||
      !safeSegment(category) ||
      !safeSegment(filename)
    )
      return input;
    const match =
      view.items.find(
        (v) => v.category === category && v.filename === filename
      ) ?? findBestMatchWithSegments(category, filename, view.items);
    const selected = match ?? { category, filename };
    url.pathname =
      prefix +
      "/pw=" +
      encodeURIComponent(view.imageKey) +
      "/images/" +
      encodeURIComponent(selected.category) +
      "/" +
      encodeURIComponent(selected.filename);
    return url.toString();
  } catch {
    return input;
  }
}
function safeSegment(value: string): boolean {
  return (
    !!value && value !== "." && value !== ".." && !/[\/\\\x00-\x1f]/.test(value)
  );
}
function findBestMatchWithSegments(
  category: string,
  filename: string,
  library: VcpEmoticonEntry[]
): VcpEmoticonEntry | null {
  let bestScore = 0;
  let bestItem: VcpEmoticonEntry | null = null;

  const categoryLower = category.toLowerCase();
  const filenameLower = filename.replace(/\.[^.]+$/, "").toLowerCase();

  for (const item of library) {
    const catSim = jaroWinklerSimilarity(
      categoryLower,
      item.category.toLowerCase()
    );
    const fileSim = jaroWinklerSimilarity(filenameLower, item.searchKey);
    const score = 0.7 * catSim + 0.3 * fileSim;

    if (score > bestScore) {
      bestScore = score;
      bestItem = item;
    }
  }

  return bestScore > 0.6 ? bestItem : null;
}

/**
 * Jaro-Winkler 相似度算法（简化实现）
 */
function jaroWinklerSimilarity(s1: string, s2: string): number {
  if (s1 === s2) return 1;
  if (!s1.length || !s2.length) return 0;

  const matchDistance = Math.max(
    0,
    Math.floor(Math.max(s1.length, s2.length) / 2) - 1
  );
  const s1Matches = new Array(s1.length).fill(false);
  const s2Matches = new Array(s2.length).fill(false);

  let matches = 0;
  let transpositions = 0;

  for (let i = 0; i < s1.length; i++) {
    const start = Math.max(0, i - matchDistance);
    const end = Math.min(i + matchDistance + 1, s2.length);
    for (let j = start; j < end; j++) {
      if (s2Matches[j] || s1[i] !== s2[j]) continue;
      s1Matches[i] = true;
      s2Matches[j] = true;
      matches++;
      break;
    }
  }

  if (matches === 0) return 0;

  let k = 0;
  for (let i = 0; i < s1.length; i++) {
    if (!s1Matches[i]) continue;
    while (!s2Matches[k]) k++;
    if (s1[i] !== s2[k]) transpositions++;
    k++;
  }

  const jaro =
    (matches / s1.length +
      matches / s2.length +
      (matches - transpositions / 2) / matches) /
    3;

  // Winkler 前缀加成
  let prefix = 0;
  for (let i = 0; i < Math.min(4, Math.min(s1.length, s2.length)); i++) {
    if (s1[i] === s2[i]) prefix++;
    else break;
  }

  return jaro + prefix * 0.1 * (1 - jaro);
}
