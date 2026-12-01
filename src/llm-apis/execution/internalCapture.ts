// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { TransportObserver } from "@aiohub/llm-core";
import type { LlmRequestOptions, LlmResponse } from "../types";
import type { EmbeddingResponse } from "../embedding-types";
import type { LlmProfile } from "../../types/llm-profiles";

export type InternalCaptureOptions = Pick<
  LlmRequestOptions,
  "profileId" | "modelId" | "requestId" | "inspectorContext"
>;
type Capture<T> = {
  observer: TransportObserver;
  complete(response: T): void;
  error(error: unknown): void;
};
export interface InternalCapturePort {
  capture(
    options: InternalCaptureOptions,
    profiles: LlmProfile[]
  ):
    | ((
        route: Parameters<NonNullable<LlmRequestOptions["requestCapture"]>>[0]
      ) => Capture<LlmResponse | EmbeddingResponse>)
    | undefined;
}
/** Both snapshot recording and monitoring receive terminal receipts. */
export function combineCaptures<T>(
  ...values: (Capture<T> | undefined)[]
): Capture<T> {
  const captures = values.filter((value): value is Capture<T> => !!value);
  const notify = (callback: (capture: Capture<T>) => void) => {
    for (const capture of captures) {
      try {
        callback(capture);
      } catch {
        /* Recording never changes execution. */
      }
    }
  };
  return {
    observer: {
      onRequest: (event) =>
        notify((capture) => capture.observer.onRequest?.(event)),
      onResponseStart: (event) =>
        notify((capture) => capture.observer.onResponseStart?.(event)),
      onResponseChunk: (event) =>
        notify((capture) => capture.observer.onResponseChunk?.(event)),
      onUsage: (event) =>
        notify((capture) => capture.observer.onUsage?.(event)),
      onError: (event) =>
        notify((capture) => capture.observer.onError?.(event)),
      onOutput: (kind) =>
        notify((capture) => capture.observer.onOutput?.(kind)),
    },
    complete: (response) => notify((capture) => capture.complete(response)),
    error: (error) => notify((capture) => capture.error(error)),
  };
}
