import type { MessagePartEvent } from "./content";
import type { JsonValue } from "./json";
import type { LlmRequest } from "./request";
import type {
  LlmResponse,
  LlmToolCall,
  MediaAssetRef,
  TokenUsage,
} from "./response";
import type { WireRequest, WireResponse } from "./transport";

export interface ProviderProfile {
  provider: string;
  baseUrl: string;
  apiKey?: string;
  headers?: Record<string, string>;
  endpoints?: Record<string, string>;
  options?: Record<string, JsonValue>;
}

/** One decoded OpenAI-compatible chunk, available when explicitly requested. */
export interface LlmResponseChunk {
  /** Ordered visible-content events decoded from this chunk, when present. */
  partEvents?: MessagePartEvent[];
  /** Fragments from the selected response choice, before native call aggregation. */
  toolCallDeltas?: Array<{
    index: number;
    id?: string;
    name?: string;
    arguments?: string;
    /** Display-only fragments for path-based providers, never raw JSON input. */
    argumentPreview?: string;
    /** Typed snapshot for display, including the latest top-level field written. */
    fields?: Record<string, JsonValue>;
    activeField?: string;
  }>;
  responseId?: string;
  content?: string;
  reasoningContent?: string;
  finishReason?: string;
  usage?: TokenUsage;
}

export type LlmStreamEvent =
  | MessagePartEvent
  | { type: "response-chunk"; chunk: LlmResponseChunk }
  | { type: "text-delta"; delta: string }
  | { type: "reasoning-delta"; delta: string }
  | {
      type: "tool-call-delta";
      delta: NonNullable<LlmResponseChunk["toolCallDeltas"]>[number];
    }
  | { type: "tool-output" }
  | { type: "tool-call"; toolCall: LlmToolCall }
  | { type: "usage"; usage: TokenUsage }
  | { type: "partial-image"; asset: MediaAssetRef; index: number }
  | { type: "incomplete" }
  | { type: "completed"; response: LlmResponse };

export interface StreamDecoderContext {
  onUsage?: (usage: TokenUsage) => void;
  request: LlmRequest;
  response: Pick<WireResponse, "status" | "statusText" | "headers">;
}

export interface ProviderStreamDecoder {
  push(chunk: Uint8Array): LlmStreamEvent[];
  finish(): LlmStreamEvent[];
}

export interface ProviderAdapter {
  readonly id: string;
  buildRequest(
    profile: ProviderProfile,
    request: LlmRequest
  ): Promise<WireRequest> | WireRequest;
  parseResponse(response: WireResponse): Promise<LlmResponse>;
  createStreamDecoder(context: StreamDecoderContext): ProviderStreamDecoder;
}
