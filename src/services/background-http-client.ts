// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { waitForOwnerOperation } from "../utils/waitForOwnerOperation";
import type {
  BackgroundHttpOptions,
  BackgroundHttpPoll,
} from "../background-runtime/http-protocol";
import type { LlmHttpOptions } from "../background-runtime/host/network/types";
import {
  CHANNEL_OUTPUT_CHUNK_BYTES,
  CHANNEL_OUTPUT_MAX_BYTES,
} from "../background-runtime/channel-output-protocol";
const encode = (bytes: Uint8Array) => {
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += 8192)
    parts.push(String.fromCharCode(...bytes.subarray(i, i + 8192)));
  return btoa(parts.join(""));
};
function delay(signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      resolve();
    };
    const abort = () => {
      done();
      reject(signal.reason);
    };
    const timer = setTimeout(done, 20);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  });
}
/** Fetch over bounded JSON-lines RPC. Streaming reads yield the host queue so
 * cancellation remains available while upstream is idle. */
export function createBackgroundHttpClient(
  call: <T>(method: string, payload: unknown) => Promise<T>
) {
  return async (
    url: string,
    init: RequestInit,
    llm: LlmHttpOptions
  ): Promise<Response> => {
    const source = new Request(url, init);
    const signal = source.signal;
    signal.throwIfAborted();
    const id = crypto.randomUUID();
    const request = <T>(method: string, payload: unknown) =>
      waitForOwnerOperation(() => call<T>(method, payload), signal);
    let inputId: string | undefined;
    let finished = false;
    let streamController:
      ReadableStreamDefaultController<Uint8Array> | undefined;
    const cleanup = () => {
      finished = true;
      signal.removeEventListener("abort", onAbort);
    };
    const cancel = () =>
      call<void>("network.cancel", { id, inputId }).catch(() => {});
    const onAbort = () => {
      if (finished) return;
      cleanup();
      streamController?.error(signal.reason);
      void cancel();
    };
    signal.addEventListener("abort", onAbort, { once: true });
    async function poll(): Promise<
      Exclude<BackgroundHttpPoll, { state: "pending" }>
    > {
      for (;;) {
        signal.throwIfAborted();
        const result = await request<BackgroundHttpPoll>("network.poll", {
          id,
        });
        signal.throwIfAborted();
        if (result.state === "error")
          throw Object.assign(new Error(result.message), { code: result.code });
        if (result.state !== "pending") return result;
        await delay(signal);
      }
    }
    try {
      const body = source.body
        ? new Uint8Array(await source.arrayBuffer())
        : undefined;
      signal.throwIfAborted();
      const options: BackgroundHttpOptions = {
        url: source.url,
        method: source.method,
        headers: [...source.headers.entries()],
        redirect: source.redirect,
        credentials: "omit",
        llm,
        ...(body ? { bodyBase64: encode(body) } : {}),
      };
      const bytes = new TextEncoder().encode(JSON.stringify(options));
      if (bytes.length > CHANNEL_OUTPUT_MAX_BYTES)
        throw new Error("请求输入过大，请减少附件内容");
      if (bytes.length > 512 * 1024) {
        const prepared = await request<{ inputId: string; chunkBytes: number }>(
          "network.prepare",
          { id, byteLength: bytes.length }
        );
        inputId = prepared.inputId;
        if (prepared.chunkBytes !== CHANNEL_OUTPUT_CHUNK_BYTES)
          throw new Error("后台输入传输版本已变化，请重启应用");
        for (
          let offset = 0;
          offset < bytes.length;
          offset += prepared.chunkBytes
        ) {
          signal.throwIfAborted();
          const chunk = bytes.subarray(offset, offset + prepared.chunkBytes);
          const receipt = await request<{ nextOffset: number }>(
            "network.write",
            {
              id,
              inputId,
              offset,
              base64: encode(chunk),
            }
          );
          if (receipt.nextOffset !== offset + chunk.length)
            throw new Error("后台输入传输位置无效");
        }
      }
      signal.throwIfAborted();
      await request(
        "network.start",
        inputId ? { id, inputId } : { id, options }
      );
      const first = await poll();
      if (first.state !== "headers") throw new Error("后台网络响应格式无效");
      const info = first.response;
      const stream = info.hasBody
        ? new ReadableStream<Uint8Array>(
            {
              start(controller) {
                streamController = controller;
              },
              async pull(controller) {
                try {
                  const chunk = await poll();
                  if (finished) return;
                  if (chunk.state !== "chunk")
                    throw new Error("后台网络分块格式无效");
                  if (chunk.done) {
                    cleanup();
                    controller.close();
                  } else
                    controller.enqueue(
                      Uint8Array.from(atob(chunk.base64), (c) =>
                        c.charCodeAt(0)
                      )
                    );
                } catch (error) {
                  if (finished) return;
                  cleanup();
                  controller.error(signal.aborted ? signal.reason : error);
                  void cancel();
                }
              },
              cancel() {
                cleanup();
                return cancel();
              },
            },
            { highWaterMark: 0 }
          )
        : null;
      if (!stream) cleanup();
      function responseMetadata(response: Response): Response {
        Object.defineProperties(response, {
          url: { value: info.url },
          redirected: { value: info.redirected },
          clone: {
            value: () =>
              responseMetadata(Response.prototype.clone.call(response)),
          },
        });
        return response;
      }
      return responseMetadata(
        new Response(stream, {
          status: info.status,
          statusText: info.statusText,
          headers: info.headers,
        })
      );
    } catch (error) {
      cleanup();
      void cancel();
      throw signal.aborted ? signal.reason : error;
    }
  };
}
