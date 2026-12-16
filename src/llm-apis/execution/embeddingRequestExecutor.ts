// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import type { TransportObserver } from "@aiohub/llm-core";
import type { LlmRequestOptions } from "../types";
import { resolveModelExecution } from "@aiohub/llm-core";
import type { LlmProfile } from "../../types/llm-profiles";
import type {
  EmbeddingRequestOptions,
  EmbeddingResponse,
} from "../embedding-types";
import {
  combineTransportObservers,
  snapshotTarget,
  type CallObservation,
} from "./callObservation";
import type { ConfiguredChannelExecutor } from "./configuredChannelExecutor";
import {
  checkModelRequest,
  type BeforeModelRequest,
} from "./modelRequestCheck";

export type EmbeddingAdapter = (
  profile: LlmProfile,
  options: EmbeddingRequestOptions
) => Promise<EmbeddingResponse>;

export type EmbeddingCaptureFactory = (
  route: Parameters<NonNullable<LlmRequestOptions["requestCapture"]>>[0]
) =>
  | {
      observer: TransportObserver;
      complete(response: EmbeddingResponse): void;
      error(error: unknown): void;
    }
  | undefined;

/** Shared model routing and channel policy; hosts supply adapters and key ownership. */
export function createEmbeddingRequestExecutor(ports: {
  beforeModelRequest?: BeforeModelRequest;
  executeChannel: ConfiguredChannelExecutor;
  executePhysicalChannel?: boolean;
  capture?: EmbeddingCaptureFactory;
  warn?(error: unknown): void;
  getAdapter(provider: string): EmbeddingAdapter | undefined;
}) {
  async function sendEmbedding(
    profile: LlmProfile,
    options: EmbeddingRequestOptions,
    physical = false,
    observation?: CallObservation
  ): Promise<EmbeddingResponse> {
    if (
      profile.type === "virtual" ||
      (ports.executePhysicalChannel && !physical)
    )
      return ports.executeChannel({
        profile,
        modelId: options.modelId,
        operation: "embedding",
        signal: options.signal,
        timeoutMs: options.timeout,
        observation,
        requestId: options.requestId,
        execute: (member, modelId, signal, timeout, observer) =>
          sendEmbedding(
            member,
            {
              ...options,
              modelId,
              signal,
              timeout,
              transportObserver: observer
                ? combineTransportObservers(observer, options.transportObserver)
                : options.transportObserver,
              forceProxy: undefined,
              relaxIdCerts: member.relaxIdCerts,
              http1Only: member.http1Only,
            },
            true
          ),
      });
    if (observation && !physical) {
      return observation.attempt(
        snapshotTarget(profile.id, options.modelId, profile, "embedding"),
        options.requestId,
        options.signal,
        ({ observer }) =>
          sendEmbedding(
            profile,
            {
              ...options,
              transportObserver: combineTransportObservers(
                observer,
                options.transportObserver
              ),
            },
            true
          )
      );
    }
    const model = profile.models.find(
      (item) => item.id === options.modelId
    ) ?? {
      id: options.modelId,
    };
    const execution = resolveModelExecution({
      profile,
      model,
      operation: "embedding",
    });
    const adapter = ports.getAdapter(execution.effectiveProfile.type);

    if (!adapter) {
      throw new Error(
        `Provider "${execution.effectiveProfile.type}" 不支持 Embedding API`
      );
    }

    const safe = (callback: () => void) => {
      try {
        callback();
      } catch (error) {
        try {
          ports.warn?.(error);
        } catch {
          /* Diagnostics stay independent. */
        }
      }
    };
    let capture: ReturnType<EmbeddingCaptureFactory>;
    safe(() => {
      capture = ports.capture?.({
        actualProfileId: profile.id,
        actualModelId: options.modelId,
        providerType: execution.effectiveProfile.type,
        adapterId: execution.adapterId,
      });
    });
    const notify = <K extends Exclude<keyof TransportObserver, "onOutput">>(
      method: K,
      event: Parameters<NonNullable<TransportObserver[K]>>[0]
    ) => {
      for (const observer of [options.transportObserver, capture?.observer])
        safe(() =>
          (observer?.[method] as ((value: unknown) => void) | undefined)?.(
            event
          )
        );
    };
    const observer: TransportObserver | undefined =
      options.transportObserver || capture
        ? {
            onRequest: (event) => notify("onRequest", event),
            onResponseStart: (event) => notify("onResponseStart", event),
            onResponseChunk: (event) => notify("onResponseChunk", event),
            onUsage: (event) => notify("onUsage", event),
            onError: (event) => notify("onError", event),
          }
        : undefined;
    try {
      if (ports.beforeModelRequest) {
        await checkModelRequest(
          ports.beforeModelRequest,
          execution.effectiveProfile,
          model.id,
          options.signal
        );
        options.signal?.throwIfAborted();
      }
      const response = await adapter(execution.effectiveProfile, {
        ...options,
        transportObserver: observer,
      });
      safe(() => capture?.complete(response));
      return response;
    } catch (error) {
      safe(() => capture?.error(error));
      throw error;
    }
  }

  return sendEmbedding;
}
