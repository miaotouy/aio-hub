import type { MessagePart } from "./content";
import type { JsonValue } from "./json";

export interface TokenUsage {
  providerUsageStatus?: "missing" | "partial" | "reported";
  reportedUsageFields?: Record<string, number>;
  isLocalEstimated?: boolean;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  promptTokensDetails?: {
    cachedTokens?: number;
    cacheWriteTokens?: number;
    cacheWrite5mTokens?: number;
    cacheWrite1hTokens?: number;
    cacheWrite30mTokens?: number;
    cacheWrite12hTokens?: number;
    audioTokens?: number;
  };
  completionTokensDetails?: {
    reasoningTokens?: number;
    audioTokens?: number;
    acceptedPredictionTokens?: number;
    rejectedPredictionTokens?: number;
  };
}

export interface LlmToolCall {
  /** Stream-local index used by the corresponding tool-call-delta events. */
  previewIndex?: number;
  id: string;
  syntheticId?: true;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
}

export interface LlmAnnotation {
  type: string;
  [key: string]: JsonValue;
}

export type MediaAssetRef =
  | {
      kind: "remote-url";
      url: string;
      contentType?: string;
      revisedPrompt?: string;
    }
  | {
      kind: "inline-base64";
      data: string;
      contentType: string;
      revisedPrompt?: string;
    }
  | {
      kind: "local-asset";
      id: string;
      contentType?: string;
      revisedPrompt?: string;
    };

export type LlmFinishReason =
  | "stop"
  | "length"
  | "content_filter"
  | "tool_calls"
  | "function_call"
  | "end_turn"
  | "max_tokens"
  | "stop_sequence"
  | "tool_use"
  | string
  | null;

/** Counts only; raw provider transformations and item IDs stay out of snapshots. */
export type ReasoningRemovals = Partial<
  Record<
    | "prefix_mismatch"
    | "model_mismatch"
    | "organization_mismatch"
    | "end_user_mismatch"
    | "turn_boundary"
    | "other",
    number
  >
>;

export interface ReasoningRemovalItem {
  reason: keyof ReasoningRemovals;
  id: string;
}

export interface LlmResponse {
  reasoningRemovals?: ReasoningRemovals;
  /** Identifiable removals for diagnostics. An empty report differs from an omitted one. */
  reasoningRemovalItems?: ReasoningRemovalItem[];
  content: string;
  /** Ordered visible content; absent for responses without a part-aware decoder. */
  parts?: MessagePart[];
  reasoningContent?: string;
  refusal?: string | null;
  finishReason?: LlmFinishReason;
  rawFinishReason?: string;
  stopSequence?: string | null;
  usage?: TokenUsage;
  toolCalls?: LlmToolCall[];
  annotations?: LlmAnnotation[];
  images?: MediaAssetRef[];
  videos?: MediaAssetRef[];
  audios?: MediaAssetRef[];
  metadata?: Record<string, JsonValue>;
}
