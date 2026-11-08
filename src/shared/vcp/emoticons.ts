// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
/** Relative index only; credential-bearing asset URLs are derived inside each window. */
export interface VcpEmoticonEntry {
  category: string;
  filename: string;
  searchKey: string;
}
export interface VcpEmoticonSnapshot {
  generation: string;
  revision: number;
  configRevision: string;
  status: "idle" | "scanning" | "ready" | "error";
  error: string;
  items: VcpEmoticonEntry[];
}
export const VCP_EMOTICON_METHODS = [
  "vcpEmoticons.read",
  "vcpEmoticons.refresh",
] as const;
