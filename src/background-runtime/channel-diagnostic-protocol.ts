// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type {
  TransportObserver,
  TransportRequestEvent,
  TransportResponseStartEvent,
  WireRequest,
} from "@aiohub/llm-core";
import type { LlmRequestOptions, LlmResponse } from "../llm-apis/types";
import type { EmbeddingResponse } from "../llm-apis/embedding-types";
export type ChannelCapturedResponse = LlmResponse | EmbeddingResponse;
export type ChannelCaptureRoute = Parameters<
  NonNullable<LlmRequestOptions["requestCapture"]>
>[0];
export type ChannelDiagnosticError = {
  name: string;
  message: string;
  status?: number;
};
export type ChannelDiagnosticPayload =
  | { type: "capture-start"; route: ChannelCaptureRoute }
  | {
      type: "request";
      event: Omit<TransportRequestEvent, "request"> & {
        request: Omit<WireRequest, "body"> & { body?: unknown };
      };
    }
  | { type: "response-start"; event: TransportResponseStartEvent }
  | {
      type: "chunk";
      event: { requestId: string; base64: string; receivedAt: number };
    }
  | {
      type: "usage";
      event: Parameters<NonNullable<TransportObserver["onUsage"]>>[0];
    }
  | {
      type: "transport-error";
      event: {
        requestId: string;
        error: ChannelDiagnosticError;
        occurredAt: number;
      };
    }
  | { type: "capture-complete"; response: ChannelCapturedResponse }
  | { type: "capture-error"; error: ChannelDiagnosticError };
export type ChannelDiagnosticEvent = ChannelDiagnosticPayload & {
  captureId: string;
  sequence: number;
  at: number;
};
export type ChannelDiagnosticRead = {
  events: ChannelDiagnosticEvent[];
  cursor: number;
  truncated: boolean;
};
