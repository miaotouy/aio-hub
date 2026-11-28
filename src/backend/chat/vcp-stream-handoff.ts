// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { TransportObserver, LlmResponseChunk } from "@aiohub/llm-core";
import { closedReceipt } from "../../shared/chat/tool-calling/vcp-history-replay";

interface ControlTarget {
  requestId: string;
  url: string;
  authorization: string;
}
export interface RemoteQueuePort {
  subscribe(demand: (requested: boolean) => void): () => void;
  stop(
    current: () => boolean,
    dispatch: () => Promise<boolean>
  ): Promise<boolean>;
}
export type ControlFetch = (
  url: string,
  init: RequestInit
) => Promise<Response>;
/** Bound to one model attempt. Only its observed Chat Completions wire request may supply credentials and identity. */
export function observeVcpHandoff(
  queue: RemoteQueuePort,
  signal: AbortSignal,
  post: ControlFetch
) {
  let close: (() => void) | undefined,
    consume: ((chunk: LlmResponseChunk) => void) | undefined;
  let target: ControlTarget | undefined;
  let settlement: Promise<void> | undefined;
  const reset = () => {
    close?.();
    close = undefined;
    consume = undefined;
    target = undefined;
  };
  const observer: TransportObserver = {
    onRequest({ request, requestId }) {
      reset();
      if (
        !request.streaming ||
        request.method !== "POST" ||
        request.body?.kind !== "json"
      )
        return;
      const body = request.body.value;
      if (
        !body ||
        typeof body !== "object" ||
        Array.isArray(body) ||
        !("requestId" in body) ||
        !("stream" in body) ||
        body.requestId !== requestId ||
        body.stream !== true
      )
        return;
      const url = new URL(request.url);
      if (
        !/^https?:$/.test(url.protocol) ||
        url.username ||
        url.password ||
        url.search ||
        !/\/v1\/chat\/completions\/?$/.test(url.pathname)
      )
        return;
      url.pathname = url.pathname.replace(
        /\/chat\/completions\/?$/,
        "/interrupt"
      );
      const auth = new Headers(request.headers).get("authorization");
      if (auth) target = { url: url.href, requestId, authorization: auth };
    },
    onResponseStart(event) {
      const endpoint = target;
      if (
        !endpoint ||
        close ||
        signal.aborted ||
        event.requestId !== endpoint.requestId ||
        event.status !== 200 ||
        new Headers(event.headers).get("x-vcp-tool-loop-handoff") !== "1"
      )
        return;
      let active = true,
        wanted = false,
        stopping = false,
        revision = 0,
        armed = 0,
        sequence = 0,
        received = 0,
        handoffId = "";
      let sendTime = 0;
      let tail = Promise.resolve();
      let desired = false,
        rearmAfterModel = false;
      const control = async (params: Record<string, unknown>) => {
        try {
          const res = await post(endpoint.url, {
            method: "POST",
            redirect: "error",
            headers: {
              authorization: endpoint.authorization,
              "content-type": "application/json",
            },
            body: JSON.stringify({ requestId: endpoint.requestId, ...params }),
            signal: AbortSignal.any([signal, AbortSignal.timeout(1500)]),
          });
          if (!res.ok) {
            await res.body?.cancel();
            return false;
          }
          const receipt = await res.json();
          return (
            receipt?.success === true &&
            (params.action === undefined ||
              receipt.revision === params.revision ||
              receipt.duplicate === true)
          );
        } catch {
          return false;
        }
      };
      const demand = (requested: boolean) => {
        if (!active || stopping || wanted === requested) return;
        wanted = requested;
        armed = 0;
        const rev = ++revision;
        if (requested) handoffId = crypto.randomUUID();
        const params = {
          action: requested ? "prepare_handoff" : "cancel_handoff",
          handoffId,
          revision: rev,
        };
        tail = tail.then(async () => {
          if (!active || signal.aborted || stopping) return;
          const ok = await control(params);
          if (active && requested && rev === revision && ok) armed = rev;
        });
      };
      const unsubscribe = queue.subscribe((value) => {
        desired = value;
        if (!value) rearmAfterModel = false;
        if (!rearmAfterModel) demand(value);
      });
      close = () => {
        active = false;
        unsubscribe();
      };
      consume = (chunk) => {
        const stamp = ++sequence;
        const id = chunk.responseId ?? "";
        if (
          rearmAfterModel &&
          !/^chatcmpl-vcp-/i.test(id) &&
          (chunk.content ||
            chunk.reasoningContent ||
            chunk.toolCallDeltas?.length)
        ) {
          rearmAfterModel = false;
          demand(desired);
        }
        // The server emits one *framed* complete batch, then its separator before the next dispatch.
        // Model-authored examples, individual results and separator-only streams do not qualify.
        if (/^chatcmpl-vcp-batch-\d+$/.test(id)) {
          sendTime = performance.now();
          received = armed && closedReceipt(chunk.content ?? "") ? armed : 0;
          return;
        }
        const valid = received !== 0 && received === armed;
        received = 0;
        if (stopping || !wanted || !/^chatcmpl-VCP-separator-\d+$/.test(id))
          return;
        const reservation = revision;
        const deadline = sendTime + 1000;
        const current = () =>
          active &&
          !signal.aborted &&
          wanted &&
          revision === reservation &&
          sequence === stamp &&
          performance.now() < deadline;
        const stop = () => {
          stopping = true;
          return control({});
        };
        // The remote gate is one-shot even when no usable receipt was emitted. Never reuse its ACK.
        armed = 0;
        const retryNextBatch = () => {
          if (active && revision === reservation) {
            stopping = false;
            rearmAfterModel = desired;
            demand(false);
          }
        };
        if (!valid) {
          retryNextBatch();
          return;
        }
        settlement = queue
          .stop(current, stop)
          .then((ok) => {
            if (!ok) retryNextBatch();
          })
          .catch(retryNextBatch);
      };
    },
    onError(event) {
      if (event.requestId === target?.requestId) reset();
    },
  };
  return {
    observer,
    chunk: (chunk: LlmResponseChunk) => consume?.(chunk),
    dispose: async () => {
      reset();
      await settlement;
    },
  };
}
