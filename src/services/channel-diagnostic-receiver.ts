// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type {
  TransportObserver,
  WireBody,
  WireRequest,
} from "@aiohub/llm-core";
import type {
  ChannelDiagnosticEvent,
  ChannelDiagnosticError,
  ChannelCaptureRoute,
} from "../background-runtime/channel-diagnostic-protocol";
import type { LlmRequestOptions } from "../llm-apis/types";
import type {
  InspectorHooks,
  InspectorContextMetadata,
  InspectorToolDiagnostics,
} from "../tools/llm-inspector/types/hooks";
import {
  inspectNativeToolRequestBody,
  buildDecodedToolDiagnostics,
} from "../llm-apis/tool-diagnostics";

type Capture = ReturnType<NonNullable<LlmRequestOptions["requestCapture"]>>;
type State = {
  capture?: Capture;
  route: ChannelCaptureRoute;
  requestId: string;
  metadata: InspectorContextMetadata;
  startedAt: number;
  status: number;
  headers: Record<string, string>;
  streaming: boolean;
  decoder: TextDecoder;
  body: string;
  finished: boolean;
  inspectorFinished: boolean;
  lastStreamAt: number;
};
function bytes(base64: string) {
  const raw = atob(base64);
  return Uint8Array.from(raw, (character) => character.charCodeAt(0));
}
function wireBody(value: unknown): WireBody | undefined {
  if (!value) return undefined;
  const body = value as WireBody;
  if (body.kind === "bytes")
    return {
      ...body,
      value: new Uint8Array(body.value as unknown as number[]),
    };
  if (body.kind === "multipart")
    return {
      ...body,
      parts: body.parts.map((part) => ({
        ...part,
        body:
          part.body.kind === "bytes"
            ? {
                ...part.body,
                value: new Uint8Array(part.body.value as unknown as number[]),
              }
            : part.body,
      })),
    };
  return body;
}
export function diagnosticError(value: ChannelDiagnosticError) {
  return Object.assign(new Error(value.message), {
    name: value.name,
    status: value.status,
  });
}
/** Replays opt-in backend capture into existing snapshots, transport observers and Inspector hooks. */
export function createChannelDiagnosticReceiver(
  options: Pick<
    LlmRequestOptions,
    | "transportObserver"
    | "requestCapture"
    | "inspectorContext"
    | "profileId"
    | "modelId"
    | "requestId"
  >,
  inspector?: InspectorHooks,
  warn: (error: unknown) => void = () => {},
  makeToolDiagnostics: (
    value: InspectorToolDiagnostics
  ) => InspectorToolDiagnostics = (value) => value
) {
  const captures = new Map<string, State>();
  let cursor = 0;
  let completions: Array<() => void> = [];
  const safe = (callback: () => void) => {
    try {
      callback();
    } catch (error) {
      try {
        warn(error);
      } catch {
        /* Diagnostics stay independent. */
      }
    }
  };
  const notify = <K extends keyof TransportObserver>(
    state: State,
    method: K,
    event: Parameters<NonNullable<TransportObserver[K]>>[0]
  ) => {
    for (const observer of [options.transportObserver, state.capture?.observer])
      safe(() =>
        (observer?.[method] as ((event: unknown) => void) | undefined)?.(event)
      );
  };
  const finishInspector = (state: State, error?: Error) => {
    if (!inspector || state.inspectorFinished) return;
    state.inspectorFinished = true;
    state.body += state.decoder.decode();
    if (state.streaming)
      safe(() =>
        inspector.onStream?.({
          requestId: state.requestId,
          timestamp: Math.max(Date.now(), state.lastStreamAt + 1),
          chunk: "",
          isComplete: true,
          metadata: state.metadata,
        })
      );
    if (state.status)
      safe(() =>
        inspector.onResponse?.({
          requestId: state.requestId,
          timestamp: Date.now(),
          status: state.status,
          headers: state.headers,
          body: state.body,
          durationMs: Date.now() - state.startedAt,
          metadata: state.metadata,
        })
      );
    if (error)
      safe(() =>
        inspector.onError?.({
          requestId: state.requestId,
          timestamp: Date.now(),
          errorName: error.name,
          errorMessage: error.message,
          metadata: state.metadata,
        })
      );
  };
  return {
    consume(events: ChannelDiagnosticEvent[]) {
      for (const item of events) {
        if (item.sequence <= cursor) continue;
        cursor = item.sequence;
        if (item.type === "capture-start") {
          let capture: Capture | undefined;
          safe(() => {
            capture = options.requestCapture?.(item.route);
          });
          let toolDiagnostics: InspectorToolDiagnostics = {
            adapterId: item.route.adapterId,
          };
          safe(() => {
            toolDiagnostics = makeToolDiagnostics(toolDiagnostics);
          });
          captures.set(item.captureId, {
            capture,
            route: item.route,
            requestId: "",
            metadata: {
              ...options.inspectorContext,
              ...(item.route.adapterId
                ? { effectiveAdapterId: item.route.adapterId }
                : {}),
              ...(item.route.channelType
                ? { channelType: item.route.channelType }
                : {}),
              ...(item.route.executionOperation
                ? { executionOperation: item.route.executionOperation }
                : {}),
              ...(item.route.routeSource
                ? { routeSource: item.route.routeSource }
                : {}),
              profileId: item.route.actualProfileId,
              modelId: item.route.actualModelId,
              ...(options.profileId !== item.route.actualProfileId
                ? {
                    logicalProfileId: options.profileId,
                    logicalModelId: options.modelId,
                    logicalRequestId: options.requestId,
                    channelAttempt: Number(item.captureId),
                  }
                : {}),
              toolDiagnostics,
            },
            startedAt: item.at,
            status: 0,
            headers: {},
            streaming: false,
            decoder: new TextDecoder(),
            body: "",
            finished: false,
            inspectorFinished: false,
            lastStreamAt: 0,
          });
          continue;
        }
        const state = captures.get(item.captureId);
        if (!state) continue;
        switch (item.type) {
          case "request": {
            const request: WireRequest = {
              ...item.event.request,
              body: wireBody(item.event.request.body),
            };
            state.requestId = item.event.requestId;
            state.startedAt = item.event.startedAt;
            state.streaming = request.streaming;
            const body =
              request.body?.kind === "json"
                ? JSON.stringify(request.body.value)
                : request.body?.kind === "text"
                  ? request.body.value
                  : undefined;
            Object.assign(
              state.metadata.toolDiagnostics!,
              inspectNativeToolRequestBody(body)
            );
            state.metadata.requestId = state.requestId;
            notify(state, "onRequest", { ...item.event, request });
            safe(() =>
              inspector?.onRequest?.({
                requestId: state.requestId,
                timestamp: state.startedAt,
                method: request.method,
                url: request.url,
                headers: request.headers,
                body,
                metadata: state.metadata,
              })
            );
            break;
          }
          case "response-start":
            state.status = item.event.status;
            state.headers = item.event.headers;
            notify(state, "onResponseStart", item.event);
            break;
          case "usage":
            notify(state, "onUsage", item.event);
            break;
          case "chunk": {
            const chunk = bytes(item.event.base64);
            notify(state, "onResponseChunk", {
              requestId: item.event.requestId,
              chunk,
              receivedAt: item.event.receivedAt,
            });
            const text = state.decoder.decode(chunk, { stream: true });
            state.body += text;
            if (state.streaming && text) {
              state.lastStreamAt = Math.max(
                state.lastStreamAt + 1,
                item.event.receivedAt
              );
              safe(() =>
                inspector?.onStream?.({
                  requestId: state.requestId,
                  timestamp: state.lastStreamAt,
                  chunk: text,
                  isComplete: false,
                  metadata: state.metadata,
                })
              );
            }
            break;
          }
          case "transport-error":
            completions.push(() =>
              notify(state, "onError", {
                ...item.event,
                error: diagnosticError(item.event.error),
              })
            );
            break;
          case "capture-complete":
            completions.push(() => {
              if (state.finished) return;
              state.finished = true;
              const response = item.response;
              if ("content" in response) {
                Object.assign(
                  state.metadata.toolDiagnostics!,
                  buildDecodedToolDiagnostics(response)
                );
                safe(() => state.capture?.complete(response));
              }
              finishInspector(state);
            });
            break;
          case "capture-error":
            completions.push(() => {
              if (state.finished) return;
              state.finished = true;
              const error = diagnosticError(item.error);
              safe(() => state.capture?.error(error));
              finishInspector(state, error);
            });
            break;
        }
      }
      return cursor;
    },
    flush() {
      const pending = completions;
      completions = [];
      for (const complete of pending) complete();
    },
    close(error: Error) {
      completions = [];
      for (const state of captures.values())
        if (!state.finished) {
          state.finished = true;
          safe(() => state.capture?.error(error));
          finishInspector(state, error);
        }
    },
  };
}
