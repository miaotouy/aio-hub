// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import type { LlmTransport } from "@aiohub/llm-core";
import {
  createLlmTransport,
  type LlmFetchOptions,
} from "../../../llm-apis/transports/transport";
import { ensureResponseOk } from "../../../llm-apis/errors";
import { ownLlmTransport } from "./lifetime";
import { HttpRequests } from "./http";
import { llmHttpFetch } from "./node-fetch";
import type { LlmHttpOptions } from "./types";

export interface NodeLlmTransportDependencies {
  getProxy(): LlmHttpOptions["proxy"];
  resolveProxy(url: string): Promise<string>;
}
export interface NodeLlmTransport extends LlmTransport {
  /** Release application/Worker-owned requests without a renderer lifetime. */
  dispose(): void;
}

/** Native Node transport over the same redirects, file expansion, proxies and byte streams used by Electron HTTP. */
export function createNodeLlmTransport(
  dependencies: NodeLlmTransportDependencies
): NodeLlmTransport {
  const service = new HttpRequests((url, init, options) =>
    llmHttpFetch(url, init, options.llm!, dependencies.resolveProxy)
  );

  async function fetchResponse(
    url: string,
    options: LlmFetchOptions,
    _timeout?: number,
    signal?: AbortSignal
  ): Promise<Response> {
    signal?.throwIfAborted();
    const id = crypto.randomUUID();
    const headers = new Headers(options.headers);
    if (options.body instanceof FormData) headers.delete("content-type");
    const method = (options.method ?? "POST").toUpperCase();
    const request = new Request(url, {
      method,
      headers,
      body: method === "GET" || method === "HEAD" ? undefined : options.body,
    });
    const body = request.body
      ? new Uint8Array(await request.arrayBuffer())
      : undefined;
    signal?.throwIfAborted();
    const onAbort = () => service.cancel(1, id);
    const cleanup = () => signal?.removeEventListener("abort", onAbort);
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      const result = await service.start(1, id, {
        url,
        method,
        headers: Array.from(request.headers.entries()),
        body,
        redirect: "follow",
        credentials: "omit",
        llm: {
          bodyKind: options.proxyBodyKind ?? "raw",
          expandJson:
            options.proxyBodyKind === undefined &&
            typeof options.body === "string" &&
            headers.get("content-type")?.includes("application/json") === true,
          proxy: dependencies.getProxy(),
          relaxIdCerts: options.relaxIdCerts ?? false,
        },
      });
      signal?.throwIfAborted();
      if (!result.hasBody) cleanup();
      return new Response(
        result.hasBody
          ? new ReadableStream<Uint8Array>({
              async pull(controller) {
                try {
                  const chunk = await service.read(1, id);
                  signal?.throwIfAborted();
                  if (chunk.done) {
                    cleanup();
                    controller.close();
                  } else controller.enqueue(chunk.value!);
                } catch (error) {
                  cleanup();
                  controller.error(signal?.aborted ? signal.reason : error);
                }
              },
              cancel() {
                service.cancel(1, id);
                cleanup();
              },
            })
          : null,
        {
          status: result.status,
          statusText: result.statusText,
          headers: result.headers,
        }
      );
    } catch (error) {
      cleanup();
      service.cancel(1, id);
      throw signal?.aborted ? signal.reason : error;
    }
  }
  const transport = createLlmTransport({
    fetch: fetchResponse,
    ensureResponseOk,
    serializeJson: async (value) => JSON.stringify(value),
  });
  return ownLlmTransport(transport, () => service.disposeOwner(1));
}
