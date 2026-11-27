// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type {
  LlmTransport,
  TransportOptions,
  WireRequest,
  WireResponse,
} from "@aiohub/llm-core";
import { TimeoutError } from "../../../llm-apis/errors";
import type { OwnedLlmTransport } from "../../../llm-apis/transports/capabilities";
/** Own the deadline and response body until completion, cancellation or host shutdown. */
export function ownLlmTransport(
  transport: LlmTransport,
  disposeNative: () => void = () => {}
): OwnedLlmTransport {
  const active = new Set<AbortController>();
  let disposed = false;
  return {
    async send(
      request: WireRequest,
      options: TransportOptions
    ): Promise<WireResponse> {
      if (disposed) throw Error("模型传输已关闭");
      options.signal?.throwIfAborted();
      const timeoutMs = options.timeoutMs ?? 145000;
      if (
        !Number.isFinite(timeoutMs) ||
        timeoutMs <= 0 ||
        timeoutMs > 2147483647
      )
        throw new TypeError("模型请求超时需为有效的正毫秒数");
      const controller = new AbortController();
      active.add(controller);
      const onAbort = () => controller.abort(options.signal?.reason);
      options.signal?.addEventListener("abort", onAbort, { once: true });
      const headersOnly = options.timeoutScope === "response-headers";
      const timer = setTimeout(
        () =>
          controller.abort(
            new TimeoutError(
              headersOnly
                ? `等待响应头超时（${timeoutMs / 1000} 秒）`
                : `模型请求超时（${timeoutMs / 1000} 秒）`
            )
          ),
        timeoutMs
      );
      const cleanup = () => {
        controller.signal.removeEventListener("abort", cleanup);
        clearTimeout(timer);
        options.signal?.removeEventListener("abort", onAbort);
        active.delete(controller);
      };
      controller.signal.addEventListener("abort", cleanup, { once: true });
      try {
        const response = await transport.send(request, {
          ...options,
          signal: controller.signal,
        });
        controller.signal.throwIfAborted();
        // A chat response can spend minutes reasoning between chunks. Stop only
        // the handshake timer; explicit cancellation still owns the open body.
        if (headersOnly) clearTimeout(timer);
        return {
          ...response,
          body: (async function* () {
            try {
              yield* response.body;
              controller.signal.throwIfAborted();
            } catch (error) {
              controller.signal.throwIfAborted();
              throw error;
            } finally {
              cleanup();
            }
          })(),
        };
      } catch (error) {
        cleanup();
        controller.signal.throwIfAborted();
        throw error;
      }
    },
    dispose() {
      disposed = true;
      for (const controller of active)
        controller.abort(new DOMException("模型传输已关闭", "AbortError"));
      disposeNative();
    },
  };
}
