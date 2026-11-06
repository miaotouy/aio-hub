// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { LlmFetchOptions } from "./transport";
import type { LlmProxySettings } from "./capabilities";
export interface RustProxyCapability {
  port: number;
  token: string;
}
export function assertRustProxyCapability(
  value: unknown
): asserts value is RustProxyCapability {
  const capability = value as RustProxyCapability | null;
  if (
    !capability ||
    !Number.isInteger(capability.port) ||
    capability.port < 1 ||
    capability.port > 65535 ||
    typeof capability.token !== "string" ||
    !capability.token ||
    /[\r\n\0]/.test(capability.token)
  )
    throw new TypeError("模型网络能力尚未就绪，请重新启动应用");
}
/** Single request mapping for the Renderer adapter and the host-authorized Worker adapter. */
export function buildRustProxyRequest(
  url: string,
  options: LlmFetchOptions,
  capability: RustProxyCapability,
  proxy: LlmProxySettings,
  signal?: AbortSignal
): { url: string; init: RequestInit } {
  assertRustProxyCapability(capability);
  const target = new URL(url);
  if (
    !["http:", "https:"].includes(target.protocol) ||
    target.username ||
    target.password
  )
    throw new TypeError("模型请求需使用 HTTP/HTTPS 地址");
  if (!["system", "none", "custom"].includes(proxy.mode))
    throw new TypeError("模型代理设置无效");
  const headers = new Headers(options.headers);
  if (options.body instanceof FormData) headers.delete("content-type");
  headers.set("X-Proxy-Token", capability.token);
  headers.set("X-AIO-Target-URL", url);
  headers.set("X-AIO-Proxy-Mode", proxy.mode);
  headers.set("X-AIO-Proxy-URL", proxy.customUrl ?? "");
  headers.set("X-AIO-Relax-Certs", String(options.relaxIdCerts ?? true));
  headers.set("X-AIO-HTTP1-Only", String(options.http1Only ?? true));
  headers.set("X-AIO-Streaming", String(options.isStreaming ?? false));
  headers.set("X-AIO-Body-Kind", options.proxyBodyKind ?? "raw");
  headers.delete("X-AIO-JSON-Expand");
  const expansion =
    options.proxyBodyKind === undefined &&
    (options.hasLocalFile ||
      (typeof options.body === "string" &&
        options.body.includes("local-file://")));
  if (expansion) headers.set("X-AIO-JSON-Expand", "true");
  const method = (options.method ?? "POST").toUpperCase();
  return {
    url: `http://127.0.0.1:${capability.port}${expansion ? "/proxy/json-expand" : "/proxy/raw"}`,
    init: {
      method,
      headers,
      body: method === "GET" || method === "HEAD" ? undefined : options.body,
      signal,
      redirect: "error",
    },
  };
}
