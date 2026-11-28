// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ChannelExecution, LlmResponseChunk } from "@aiohub/llm-core";
import type {
  MediaGenerationOptions,
  LlmResponse,
  MediaProgressUpdate,
} from "../llm-apis/types";
import type {
  EmbeddingRequestOptions,
  EmbeddingResponse,
} from "../llm-apis/embedding-types";
import type { ModelScopeOptions } from "../llm-apis/execution/modelServices";
import type { BackgroundJsRuntimeError } from "./protocol";
import type { CallTaskContext } from "../shared/runtime/call-logs";
import type {
  MediaAssetOutput,
  MediaAssetRetry,
} from "../shared/runtime/media-generation";

/** Local desktop channel tasks. Credentials and diagnostic callbacks use separate capabilities. */
export type ChannelTaskChatOptions = Omit<
  MediaGenerationOptions,
  | "apiKey"
  | "signal"
  | "onStream"
  | "onResponseChunk"
  | "onReasoningStream"
  | "onPartialImage"
  | "onMediaProgress"
  | "transportObserver"
  | "requestCapture"
>;
export type ChannelTaskEmbeddingOptions = Omit<
  EmbeddingRequestOptions,
  "signal" | "transportObserver"
>;
export type ChannelTaskSubmit = {
  ownerId: string;
  /** `${serverTime}:${randomUUID}`. Admission expires after one minute; retries reuse the entire body. */
  requestId: string;
  /** Hash reference to a credential already present in the authoritative profile. */
  keyId?: string;
  /** Single-use sensitive draft reference obtained through configuration.prepareProbe. */
  probeId?: string;
  captureDiagnostics?: boolean;
  callContext?: CallTaskContext;
  /** Workbench generation completes after media has been stored in the asset library. */
  mediaOutput?: MediaAssetOutput;
  /** Single-use, task-bound reference for a large normalized request body. */
  inputId?: string;
  /** Client presentation identity only; network and VCP preferences are Worker-owned. */
  scope: Pick<ModelScopeOptions, "headers">;
  request:
    | { kind: "chat"; options: ChannelTaskChatOptions }
    | {
        kind: "models";
        profileId: string;
        options: { requestId?: string; timeout?: number };
      }
    | {
        kind: "embedding";
        profileId: string;
        options: ChannelTaskEmbeddingOptions;
      };
};
export type ChannelTaskRef = { ownerId: string; requestId: string };
export type ChannelTaskStatus =
  | "preparing"
  | "running"
  | "interrupted"
  | "succeeded"
  | "failed"
  | "cancelled"
  | "released";
export type ChannelTaskMetadata = ChannelTaskRef & {
  kind: "chat" | "embedding" | "models";
  profileId: string;
  modelId: string;
  status: ChannelTaskStatus;
  createdAt: number;
  finishedAt?: number;
  configurationRevision?: string;
  /** Persisted metadata may outlive the in-memory result cache. */
  resultAvailable?: boolean;
};
export type ChannelTaskPartialImage = { index: number } & (
  | { base64: string; outputRef?: never }
  | {
      outputRef: import("./channel-output-protocol").ChannelOutputRef;
      base64?: never;
    }
);
export type ChannelTaskEventPayload =
  | { type: "content"; value: string }
  | { type: "reasoning"; value: string }
  | { type: "response-chunk"; value: LlmResponseChunk }
  | { type: "partial-image"; value: ChannelTaskPartialImage }
  | { type: "media-progress"; value: MediaProgressUpdate };
export type ChannelTaskEvent = ChannelTaskEventPayload & {
  sequence: number;
  at: number;
};
export type ChannelTaskSnapshot = {
  content: string;
  reasoningContent: string;
  responseFrames?: import("./channel-response-frames").ChannelResponseFrame[];
  partialImage?: ChannelTaskPartialImage;
  mediaProgress?: MediaProgressUpdate;
};
export type ChannelTaskFailure = BackgroundJsRuntimeError & {
  mediaAssetRetry?: MediaAssetRetry;
  channelExecution?: ChannelExecution;
  name?: string;
  status?: number;
  proxyGenerated?: boolean;
  reason?: "all-disabled" | "all-enabled-circuit-broken";
  profileId?: string;
  retryAt?: number;
};
export type ChannelTaskRead = {
  task: ChannelTaskMetadata;
  execution?: ChannelExecution;
  /** Diagnostic watermark captured atomically with the model event cursor. */
  diagnosticCursor?: number;
  /** A gap replaces the client's accumulated stream with this snapshot at cursor. */
  resetRequired: boolean;
  snapshot?: ChannelTaskSnapshot;
  events: ChannelTaskEvent[];
  cursor: number;
  result?: LlmResponse | EmbeddingResponse;
  error?: ChannelTaskFailure;
  recordWarning?: BackgroundJsRuntimeError;
};
export type ChannelTaskInfo = {
  ownerId: string;
  serverTime: number;
  admissionWindowMs: number;
  retentionMs: number;
  maxTasks: number;
  maxRetainedIds: number;
  maxActive: number;
};
