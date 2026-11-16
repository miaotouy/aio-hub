// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import http from "node:http";
import https from "node:https";
import { BlockList, isIP } from "node:net";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import { HttpProxyAgent } from "http-proxy-agent";
import { HttpsProxyAgent } from "https-proxy-agent";
import { SocksProxyAgent } from "socks-proxy-agent";
import { prepareLlmBody } from "./body";
import type { LlmHttpOptions, NativeHttpOptions } from "./types";

/** The host supplies OS/PAC resolution; explicit proxy settings stay local to each request. */
export function proxyFromPac(pac: string): string {
  for (const rule of pac.split(";")) {
    const value = rule.trim();
    // Tauri's OS resolver returns URI lists; Chromium returns PAC directives.
    if (value === "direct://") return "";
    if (/^(https?|socks4a?|socks5h?|socks):\/\//i.test(value))
      // OS SOCKS5 discovery and Chromium PAC both delegate target DNS to the proxy.
      return value.replace(/^socks5:/i, "socks5h:");
    const [scheme, address] = value.split(/\s+/);
    if (scheme === "DIRECT") return "";
    const protocol = (
      {
        PROXY: "http",
        HTTPS: "https",
        SOCKS: "socks4",
        SOCKS4: "socks4",
        SOCKS5: "socks5h",
      } as Record<string, string>
    )[scheme];
    if (protocol && address) return protocol + "://" + address;
  }
  throw new TypeError("系统代理未返回可用地址");
}
function loopback(url: URL): boolean {
  return (
    url.hostname === "localhost" ||
    url.hostname === "[::1]" ||
    /^127\./.test(url.hostname)
  );
}
async function httpFetch(
  address: string,
  init: RequestInit,
  options: LlmHttpOptions,
  resolveProxy: (url: string) => Promise<string>,
  native?: NativeHttpOptions
): Promise<Response> {
  const url = new URL(address);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password
  )
    throw new TypeError("模型请求需使用 HTTP/HTTPS 地址");
  if (
    !options ||
    !["raw", "file-ref", "multipart-manifest"].includes(options.bodyKind) ||
    !["system", "none", "custom"].includes(options.proxy?.mode) ||
    typeof options.relaxIdCerts !== "boolean" ||
    typeof options.expandJson !== "boolean"
  )
    throw new TypeError("模型网络配置无效");
  const signal = init.signal ?? new AbortController().signal;
  signal.throwIfAborted();
  const upload = await prepareLlmBody(
    init.body as Uint8Array | undefined,
    new Headers(init.headers),
    options,
    signal
  );
  // Do not forward Rust proxy-control headers to a provider.
  for (const name of native ? [] : [...upload.headers.keys()]) {
    if (name.startsWith("x-aio-") || name === "x-proxy-token")
      upload.headers.delete(name);
  }
  let proxy = "";
  if ((native || !loopback(url)) && options.proxy.mode !== "none") {
    if (options.proxy.mode === "custom") {
      if (
        typeof options.proxy.customUrl !== "string" ||
        !options.proxy.customUrl
      )
        throw new TypeError("请填写自定义代理地址");
      proxy = options.proxy.customUrl;
    } else proxy = proxyFromPac(await resolveProxy(address));
  }
  signal.throwIfAborted();
  const tlsOptions = {
    rejectUnauthorized: !options.relaxIdCerts,
    ...(native?.danger?.acceptInvalidHostnames
      ? { checkServerIdentity: () => undefined }
      : {}),
  };
  let agent: http.Agent | undefined;
  if (proxy) {
    const parsed = new URL(proxy);
    if (["http:", "https:"].includes(parsed.protocol)) {
      agent =
        url.protocol === "https:"
          ? new HttpsProxyAgent(parsed, tlsOptions)
          : new HttpProxyAgent(parsed, tlsOptions);
    } else if (
      ["socks:", "socks4:", "socks4a:", "socks5:", "socks5h:"].includes(
        parsed.protocol
      )
    ) {
      agent = new SocksProxyAgent(parsed);
    } else throw new TypeError("代理地址需使用 HTTP、HTTPS 或 SOCKS 协议");
  }
  if (!upload.headers.has("accept-encoding"))
    upload.headers.set("accept-encoding", "gzip, deflate, br");
  // HTTP/1.1 preserves the desktop default and works when http1Only is relaxed as well.
  return new Promise<Response>((resolve, reject) => {
    const request = (url.protocol === "https:" ? https : http).request(url, {
      method: init.method,
      headers: Object.fromEntries(upload.headers),
      signal,
      agent: agent ?? false,
      ...tlsOptions,
    });
    const dispose = () => agent?.destroy();
    request.once("error", (error) => {
      dispose();
      reject(error);
    });
    request.once("response", (incoming) => {
      try {
        const headers = new Headers();
        for (let i = 0; i < incoming.rawHeaders.length; i += 2)
          headers.append(incoming.rawHeaders[i], incoming.rawHeaders[i + 1]);
        const status = incoming.statusCode!;
        const hasBody =
          init.method !== "HEAD" && ![204, 205, 304].includes(status);
        incoming.once("close", dispose);
        if (!hasBody) {
          incoming.resume();
          resolve(
            new Response(null, {
              status,
              statusText: incoming.statusMessage,
              headers,
            })
          );
          return;
        }
        const encoding = headers.get("content-encoding")?.toLowerCase();
        const decoder =
          encoding === "gzip"
            ? createGunzip()
            : encoding === "deflate"
              ? createInflate()
              : encoding === "br"
                ? createBrotliDecompress()
                : undefined;
        const stream = decoder ?? incoming;
        if (decoder) {
          headers.delete("content-encoding");
          headers.delete("content-length");
          void pipeline(incoming, decoder).catch(() => {});
        }
        stream.once("close", () => {
          incoming.destroy();
          dispose();
        });
        const body = Readable.toWeb(
          stream
        ) as unknown as ReadableStream<Uint8Array>;
        resolve(
          new Response(body, {
            status,
            statusText: incoming.statusMessage,
            headers,
          })
        );
      } catch (error) {
        incoming.destroy();
        request.destroy();
        dispose();
        reject(error);
      }
    });
    void pipeline(Readable.from(upload.chunks), request).catch((error) => {
      request.destroy();
      dispose();
      reject(error);
    });
  });
}

export function llmHttpFetch(
  address: string,
  init: RequestInit,
  options: LlmHttpOptions,
  resolveProxy: (url: string) => Promise<string>
): Promise<Response> {
  return httpFetch(address, init, options, resolveProxy);
}

function bypassProxy(url: URL, noProxy = ""): boolean {
  const hostname = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return noProxy.split(",").some((value) => {
    const entry = value.trim().toLowerCase();
    if (!entry) return false;
    if (entry === "*") return true;
    if (entry.includes("/")) {
      const [network, prefix] = entry.split("/");
      const family = isIP(network);
      if (!family || !/^\d+$/.test(prefix)) return false;
      const rules = new BlockList();
      try {
        rules.addSubnet(
          network,
          Number(prefix),
          family === 6 ? "ipv6" : "ipv4"
        );
        return rules.check(hostname, family === 6 ? "ipv6" : "ipv4");
      } catch {
        return false;
      }
    }
    const domain = entry.replace(/^\./, "").replace(/^\[|\]$/g, "");
    return hostname === domain || hostname.endsWith("." + domain);
  });
}

/** Ordinary native HTTP uses the same socket transport, without model-body expansion. */
export function nativeHttpFetch(
  address: string,
  init: RequestInit,
  native: NativeHttpOptions,
  resolveProxy: (url: string) => Promise<string>,
  proxyPolicy?: LlmHttpOptions["proxy"]
): Promise<Response> {
  const url = new URL(address);
  const entry =
    (url.protocol === "https:" ? native.proxy?.https : native.proxy?.http) ??
    native.proxy?.all;
  let proxy: LlmHttpOptions["proxy"] = proxyPolicy ?? { mode: "system" };
  if (entry !== undefined && proxyPolicy === undefined) {
    const config = typeof entry === "string" ? { url: entry } : entry;
    if (!config || typeof config.url !== "string")
      throw new TypeError("代理配置无效");
    if (bypassProxy(url, config.noProxy)) proxy = { mode: "none" };
    else {
      const address = new URL(config.url);
      if (config.basicAuth) {
        address.username = config.basicAuth.username;
        address.password = config.basicAuth.password;
      }
      proxy = { mode: "custom", customUrl: address.href };
    }
  }
  return httpFetch(
    address,
    init,
    {
      bodyKind: "raw",
      expandJson: false,
      proxy,
      relaxIdCerts: native.danger?.acceptInvalidCerts === true,
    },
    resolveProxy,
    native
  );
}
