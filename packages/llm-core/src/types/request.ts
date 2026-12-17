import type { JsonValue } from "./json";

export type LlmMessageRole =
  "system" | "developer" | "user" | "assistant" | "tool";

export interface LlmTextContent {
  type: "text";
  text: string;
  cacheControl?: JsonValue;
}

export interface LlmImageContent {
  type: "image";
  source: JsonValue;
  mediaType?: string;
  cacheControl?: JsonValue;
}

export interface LlmAudioContent {
  type: "audio";
  source: JsonValue;
  mediaType?: string;
}

export interface LlmVideoContent {
  type: "video";
  source: JsonValue;
  mediaType?: string;
  metadata?: JsonValue;
}

export interface LlmDocumentContent {
  type: "document";
  source: JsonValue;
  mediaType?: string;
  cacheControl?: JsonValue;
}

export interface LlmToolUseContent {
  type: "tool_use";
  id: string;
  name: string;
  input: JsonValue;
  /** Original function argument string, when an exact replay is needed. */
  rawArguments?: string;
}

export interface LlmToolResultContent {
  type: "tool_result";
  /** Must match the originating function call ID. */
  toolUseId: string;
  /** Must match the originating function name for providers that require it. */
  name?: string;
  content: string | JsonValue;
  isError?: boolean;
}

export type LlmMessageContent =
  | LlmTextContent
  | { type: "reasoning"; text: string }
  | LlmImageContent
  | LlmAudioContent
  | LlmVideoContent
  | LlmDocumentContent
  | LlmToolUseContent
  | LlmToolResultContent;

export interface LlmMessage {
  /** Diagnostic references, never serialised into provider payloads. */
  sourceKeys?: string[];
  /** Validated by the caller against the complete, routed message sequence. */
  turnScopedSystem?: boolean;
  role: LlmMessageRole;
  content: string | LlmMessageContent[];
  name?: string;
  toolCallId?: string;
  prefix?: boolean;
  reasoningContent?: string;
  metadata?: Record<string, JsonValue>;
}

export interface LlmToolDefinition {
  type: "function";
  function: {
    name: string;
    description?: string;
    parameters: JsonValue;
    strict?: boolean;
  };
}

export type LlmToolChoice =
  | "auto"
  | "none"
  | "required"
  | { type: "function"; function: { name: string } };

export interface LlmRequest {
  model: string;
  messages: LlmMessage[];
  stream?: boolean;
  /** Internal observer switch; never serialized into the provider body. */
  captureResponseChunks?: boolean;
  /** Observe server-owned calls without returning executable tool calls. */
  hostedVcpCalls?: boolean;
  maxTokens?: number;
  maxCompletionTokens?: number;
  temperature?: number;
  topP?: number;
  topK?: number;
  frequencyPenalty?: number;
  presencePenalty?: number;
  repetitionPenalty?: number;
  stop?: string | string[];
  seed?: number;
  n?: number;
  logprobs?: boolean;
  topLogprobs?: number;
  reasoningEffort?: string;
  tools?: LlmToolDefinition[];
  /** Managed tool schemas use Google's JSON Schema field rather than OpenAPI Schema. */
  googleToolJsonSchema?: boolean;
  /** Opt in only on endpoints supporting path-based function argument streaming. */
  googleStreamFunctionCallArguments?: boolean;
  toolChoice?: LlmToolChoice;
  parallelToolCalls?: boolean;
  responseFormat?: JsonValue;
  user?: string;
  logitBias?: Record<string, number>;
  store?: boolean;
  include?: string[];
  metadata?: Record<string, JsonValue>;
  modalities?: string[];
  prediction?: JsonValue;
  audio?: JsonValue;
  serviceTier?: string;
  webSearchOptions?: JsonValue;
  streamOptions?: JsonValue;
  requestId?: string;
  webSearchEnabled?: boolean;
  thinkingEnabled?: boolean;
  thinkingConfigType?: "none" | "switch" | "budget" | "effort";
  thinkingBudget?: number;
  thinkingLevel?: string;
  includeThoughts?: boolean;
  safetySettings?: JsonValue;
  enableCodeExecution?: boolean;
  speechConfig?: JsonValue;
  responseModalities?: string[];
  mediaResolution?: string;
  enableEnhancedCivicAnswers?: boolean;
  cachedContent?: string;
  extraBody?: Record<string, JsonValue>;
  extensions?: Record<string, JsonValue>;
}
