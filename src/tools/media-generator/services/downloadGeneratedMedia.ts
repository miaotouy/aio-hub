// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { LlmHttpOptions } from "../../../background-runtime/host/network/types";
import { isRemoteMediaUrl } from "../../../shared/runtime/media-generation";

const redirectStatuses = new Set([301, 302, 303, 307, 308]);

export async function downloadGeneratedMedia(
  url: string,
  signal: AbortSignal,
  proxy: LlmHttpOptions["proxy"],
  fetch: (
    url: string,
    init: RequestInit,
    settings: LlmHttpOptions
  ) => Promise<Response>
): Promise<ArrayBuffer> {
  const settings: LlmHttpOptions = {
    bodyKind: "raw",
    expandJson: false,
    relaxIdCerts: false,
    proxy,
  };
  for (let redirects = 0; ; redirects++) {
    signal.throwIfAborted();
    if (!isRemoteMediaUrl(url)) throw new Error("媒体地址需使用 HTTP/HTTPS");
    const response = await fetch(
      url,
      { method: "GET", signal, redirect: "manual" },
      settings
    );
    if (response.ok) return response.arrayBuffer();

    const location = response.headers.get("location");
    await response.body?.cancel();
    if (!location || !redirectStatuses.has(response.status) || redirects >= 5)
      throw new Error(`下载远程媒体失败（HTTP ${response.status}）`);
    url = new URL(location, url).href;
  }
}
