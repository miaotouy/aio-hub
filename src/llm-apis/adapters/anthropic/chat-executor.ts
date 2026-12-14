// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import {
  nativeChatProfile,
  trailingTurnSystemCount,
} from "../native-chat-profile";
import { dispatchMessageContentEvent } from "../../execution/messageContentEvents";
import type { ChatAdapterPorts } from "../../execution/chatAdapterPorts";
import {
  anthropicMessagesAdapter,
  executeProviderRequest,
  type JsonValue,
  type LlmMessage as CoreLlmMessage,
  type LlmMessageContent as CoreLlmMessageContent,
  type LlmRequest as CoreLlmRequest,
  type LlmResponse as CoreLlmResponse,
} from "@aiohub/llm-core";
import type {
  LlmMessage,
  LlmMessageContent,
  LlmRequestOptions,
  LlmResponse,
} from "../../types";
import type { LlmProfile } from "../../../types/llm-profiles";
import {
  applyCustomParameters,
  cleanPayload,
  inferImageMimeType,
} from "../../request-builder";

export const executeClaudeChat = async (
  profile: LlmProfile,
  options: LlmRequestOptions,
  { transport, resolveCustomHeaders }: ChatAdapterPorts
): Promise<LlmResponse> => {
  const request = toAnthropicCoreRequest(options);
  const response = await executeProviderRequest({
    adapter: anthropicMessagesAdapter,
    profile: nativeChatProfile(
      profile,
      "anthropicMessages",
      resolveCustomHeaders
    ),
    request,
    transport,
    transportOptions: {
      requestId: request.requestId ?? createRequestId(),
      timeoutMs: options.timeout,
      signal: options.signal,
      observer: options.transportObserver,
      network: {
        strategy: options.forceProxy ? "proxy" : options.networkStrategy,
        relaxInvalidCerts: options.relaxIdCerts,
        http1Only: options.http1Only,
      },
    },
    onEvent: (event) => dispatchMessageContentEvent(options, event),
  });

  return toDesktopAnthropicResponse(response, request.stream === true);
};

export function toAnthropicCoreRequest(
  options: LlmRequestOptions
): CoreLlmRequest {
  const extensions: Record<string, JsonValue> = {};
  applyCustomParameters(extensions, options);
  cleanPayload(extensions);
  const extraBody = toJsonObject(options.extraBody);
  if (options.managedNativeTools) {
    for (const key of ["messages", "tools", "tool_choice"]) {
      delete extensions[key];
      if (extraBody) delete extraBody[key];
    }
  }

  const messages = (options.messages ?? []).map(toCoreMessage);
  // These Messages models accept a text system message immediately after a user turn.
  // AIO rebuilds each request; clear_at would require retaining the cleared blocks verbatim.
  const count = trailingTurnSystemCount(options);
  if (
    count &&
    /(?:^|[./])claude-(?:(?:fable|mythos)-5(?:-[12])?|opus-(?:4-8|5(?:-5)?)|(?:sonnet|haiku)-5-5)(?:[-@:]\d{8})?$/i.test(
      options.modelId
    )
  ) {
    const previous = messages[messages.length - count - 1];
    const hasToolResult =
      previous.role === "tool" ||
      (Array.isArray(previous.content) &&
        previous.content.some((part) => part.type === "tool_result"));
    if (
      !hasToolResult ||
      !/claude-(?:sonnet|haiku)-5-5/i.test(options.modelId)
    ) {
      const tail = messages.splice(-count);
      messages.push({
        role: "system",
        turnScopedSystem: true,
        sourceKeys: tail.flatMap((message) => message.sourceKeys ?? []),
        content: tail
          .map(({ content }) =>
            typeof content === "string"
              ? content
              : content
                  .map((part) => (part.type === "text" ? part.text : ""))
                  .join("\n")
          )
          .join("\n\n"),
      });
    }
  }
  return {
    model: options.modelId,
    messages,
    stream: Boolean(
      options.stream &&
      (options.onMessagePart ||
        options.onStream ||
        options.onReasoningStream ||
        options.onResponseChunk)
    ),
    requestId: options.requestId,
    maxTokens: options.maxTokens,
    maxCompletionTokens: options.maxCompletionTokens,
    temperature: options.temperature,
    topK: options.topK,
    topP: options.topP,
    stop: options.stopSequences ?? options.stop,
    metadata: toJsonObject(options.claudeMetadata),
    thinkingEnabled: options.thinkingEnabled,
    thinkingBudget: options.thinkingBudget,
    reasoningEffort: options.reasoningEffort,
    thinkingConfigType: options.thinkingConfigType,
    tools: options.tools?.map((tool) => ({
      type: "function" as const,
      function: {
        name: tool.function.name,
        description: tool.function.description,
        parameters: toJsonValue(tool.function.parameters) ?? {},
        strict: tool.function.strict,
      },
    })),
    toolChoice: options.toolChoice,
    parallelToolCalls: options.parallelToolCalls,
    webSearchEnabled: options.webSearchEnabled,
    extraBody,
    extensions,
  };
}

const ANTHROPIC_BLOCKS_ARTIFACT = "message.content";

function toCoreMessage(message: LlmMessage): CoreLlmMessage {
  const metadata = toJsonObject(message.metadata);
  const artifact = message.reasoningArtifacts?.find(
    (item) =>
      item.provider === "anthropic" &&
      item.kind === ANTHROPIC_BLOCKS_ARTIFACT &&
      item.replayPolicy === "always"
  );
  const replay = toJsonObject(artifact?.payload)?.blocks;
  return {
    role: message.role,
    ...(message.sourceKeys ? { sourceKeys: message.sourceKeys } : {}),
    content:
      typeof message.content === "string"
        ? message.content
        : message.content.map(toCoreContent),
    reasoningContent: message.reasoningContent,
    name: message.name,
    toolCallId: message.toolCallId,
    metadata: Array.isArray(replay)
      ? { ...metadata, anthropicReplayBlocks: replay }
      : metadata,
    prefix: message.prefix,
  };
}

function toCoreContent(content: LlmMessageContent): CoreLlmMessageContent {
  if (content.type === "reasoning")
    return { type: "reasoning", text: content.text };
  if (content.type === "text") {
    return { type: "text", text: content.text };
  }
  if (content.type === "image") {
    const data = toBase64(content.imageBase64);
    return {
      type: "image",
      source: {
        type: "base64",
        media_type: inferImageMimeType(data),
        data,
      },
    };
  }
  if (content.type === "document") {
    return {
      type: "document",
      source: toJsonValue(content.source) ?? {},
    };
  }
  if (content.type === "audio") {
    return { type: "audio", source: toJsonValue(content.source) ?? {} };
  }
  if (content.type === "video") {
    return {
      type: "video",
      source: toJsonValue(content.source) ?? {},
      metadata: toJsonValue(content.videoMetadata),
    };
  }
  if (content.type === "tool_use") {
    return {
      type: "tool_use",
      id: content.toolUseId,
      name: content.toolName,
      input: toJsonValue(content.toolInput) ?? {},
    };
  }
  return {
    type: "tool_result",
    toolUseId: content.toolResultId,
    name: content.toolName,
    content:
      typeof content.toolResultContent === "string"
        ? content.toolResultContent
        : (toJsonValue(content.toolResultContent.map(toCoreContent)) ?? []),
    isError: content.isError,
  };
}

export function toDesktopAnthropicResponse(
  response: CoreLlmResponse,
  isStream: boolean
): LlmResponse {
  const blocks = response.metadata?.anthropicReplayBlocks;
  return {
    content: response.content,
    parts: response.parts,
    reasoningContent: response.reasoningContent,
    ...(Array.isArray(blocks)
      ? {
          reasoningArtifacts: [
            {
              provider: "anthropic",
              kind: ANTHROPIC_BLOCKS_ARTIFACT,
              replayPolicy: "always" as const,
              payload: { blocks },
              visibleText: response.reasoningContent,
            },
          ],
        }
      : {}),
    usage: response.usage,
    finishReason: response.finishReason as LlmResponse["finishReason"],
    stopSequence: response.stopSequence,
    toolCalls: response.toolCalls,
    ...(isStream ? { isStream: true } : {}),
  };
}

function toBase64(value: string | ArrayBuffer | Uint8Array): string {
  if (typeof value === "string") return value;
  const bytes = value instanceof Uint8Array ? value : new Uint8Array(value);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function toJsonObject(value: unknown): Record<string, JsonValue> | undefined {
  const result = toJsonValue(value);
  return result && typeof result === "object" && !Array.isArray(result)
    ? result
    : undefined;
}

function toJsonValue(value: unknown): JsonValue | undefined {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  ) {
    return value;
  }
  if (Array.isArray(value)) {
    return value
      .map(toJsonValue)
      .filter((item): item is JsonValue => item !== undefined);
  }
  if (typeof value === "object" && value !== null) {
    const result: Record<string, JsonValue> = {};
    for (const [key, item] of Object.entries(value)) {
      const json = toJsonValue(item);
      if (json !== undefined) result[key] = json;
    }
    return result;
  }
  return undefined;
}

function createRequestId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `llm-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}
