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

export function vcpHttpBase(wsUrl: string): string {
  try {
    const url = new URL(wsUrl);
    if (
      !["ws:", "wss:", "http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password
    )
      return "";
    url.protocol = ["wss:", "https:"].includes(url.protocol)
      ? "https:"
      : "http:";
    url.pathname = url.pathname.replace(
      /\/(?:vcpinfo|VCPlog|vcp-distributed-server)(?:\/VCP_Key=.*)?\/?$/i,
      ""
    );
    url.search = "";
    url.hash = "";
    return url.toString().replace(/\/+$/, "");
  } catch {
    return "";
  }
}
