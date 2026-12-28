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
import { executeVideoResponses, type VideoSources } from "./responses-video";
import { dispatchMessageContentEvent } from "../../execution/messageContentEvents";
import type { ChatAdapterPorts } from "../../execution/chatAdapterPorts";
import {
  executeProviderRequest,
  imageParamError,
  type ExecuteProviderRequestOptions,
  OPENAI_RESPONSES_ID_METADATA_KEY,
  OPENAI_RESPONSES_OUTPUT_METADATA_KEY,
  OPENAI_RESPONSES_REPLAY_ITEMS_METADATA_KEY,
  openAiResponsesAdapter,
  buildOpenAiResponsesBody,
  usesOpenAiReasoning,
  type JsonValue,
  type LlmMessage as CoreLlmMessage,
  type LlmMessageContent as CoreLlmMessageContent,
  type LlmRequest as CoreLlmRequest,
  type LlmResponse as CoreLlmResponse,
  type LlmStreamEvent,
  type MediaAssetRef,
} from "@aiohub/llm-core";
import type { LlmMessage, LlmMessageContent } from "../../types";
import type { LlmRequestOptions, LlmResponse } from "../../types";
import type { LlmProfile } from "../../../types/llm-profiles";
import {
  applyCustomParameters,
  cleanPayload,
  isOpenAIModel,
  parseMessageContents,
} from "../../request-builder";
import {
  extractOpenAiResponsesReasoningArtifacts,
  getOpenAiResponsesReplayItems,
  mergeReasoningEncryptedContentInclude,
} from "./reasoning-artifacts";

export const executeOpenAiResponses = async (
  profile: LlmProfile,
  options: LlmRequestOptions,
  { transport, resolveCustomHeaders, openVideo }: ChatAdapterPorts
): Promise<LlmResponse> => {
  const videos: VideoSources = new Map();
  const request = buildCoreRequest(options, videos, profile.options);
  const execution: ExecuteProviderRequestOptions = {
    adapter: options.vcpRequest
      ? {
          ...openAiResponsesAdapter,
          buildRequest(profile, request) {
            const wire = openAiResponsesAdapter.buildRequest(profile, request);
            return {
              ...wire,
              body: {
                kind: "json",
                value: buildOpenAiResponsesBody(request, {
                  systemMessages: "input",
                }),
              },
            };
          },
        }
      : openAiResponsesAdapter,
    profile: nativeChatProfile(profile, "responses", resolveCustomHeaders),
    request,
    transport,
    transportOptions: {
      requestId: options.requestId ?? createRequestId(),
      signal: options.signal,
      timeoutMs: options.timeout,
      observer: options.transportObserver,
      network: {
        strategy: options.forceProxy ? "proxy" : options.networkStrategy,
        relaxInvalidCerts: options.relaxIdCerts,
        http1Only: options.http1Only,
      },
    },
    onEvent: (event: LlmStreamEvent) => mapStreamEvent(event, options),
  };
  const response = videos.size
    ? await executeVideoResponses(execution, videos, openVideo)
    : await executeProviderRequest(execution);
  return mapCoreResponse(response, request.stream === true);
};

function reasoningReplayStart(messages: LlmMessage[], policy: unknown): number {
  if (policy === "all") return 0;
  let turns = policy === "previous" ? 2 : 1;
  for (let i = messages.length - 1; i >= 0; i--) {
    const { role, turnContinuation, content } = messages[i];
    if (role !== "user" || turnContinuation) continue;
    if (
      Array.isArray(content) &&
      content.some((part) => part.type === "tool_result")
    )
      continue;
    if (--turns === 0) return i;
  }
  return 0;
}

/** Channel defaults sit below per-request parameters. Aliased models use the selected dialect. */
function applyResponsesDefaults(
  request: CoreLlmRequest,
  settings: LlmProfile["options"],
  options: LlmRequestOptions
) {
  const retention = settings?.responsesCacheRetention;
  const context = settings?.responsesReasoningContext;
  const custom = { ...request.extraBody, ...request.extensions };
  const reasoning = toJsonObject(custom.reasoning);
  const summarize =
    options.managedNativeTools === "openai-responses" &&
    !options.disableManagedToolCalls &&
    !!request.tools?.length &&
    request.toolChoice !== "none" &&
    options.thinkingConfigType !== "none" &&
    request.thinkingEnabled !== false &&
    (reasoning?.effort ?? options.reasoningEffort) !== "none" &&
    usesOpenAiReasoning(request);
  if (!retention && !context && !summarize) return;
  const version = /(?:^|\/)gpt-(\d+)(?:\.(\d+))?[a-z]*(?:-|$)/i.exec(
    request.model
  );
  const major = Number(version?.[1]);
  const minor = Number(version?.[2] ?? 0);
  const modern = major > 5 || (major === 5 && minor >= 6);
  const supportsOptions = modern || !version;
  const only24h = major === 5 && minor === 5;
  const extensions = (request.extensions ??= {});
  if (
    custom.prompt_cache_retention === undefined &&
    supportsOptions &&
    (retention === "30m" || retention === "12h")
  ) {
    extensions.prompt_cache_options = {
      mode: "implicit",
      ttl: retention,
      ...toJsonObject(custom.prompt_cache_options),
    };
  } else if (
    !modern &&
    custom.prompt_cache_options === undefined &&
    custom.prompt_cache_retention === undefined &&
    (retention === "24h" || (retention === "in_memory" && !only24h))
  ) {
    extensions.prompt_cache_retention = retention;
  }
  const sendContext =
    context === "current_turn" ||
    (context === "all_turns" && supportsOptions);
  if (sendContext || summarize) {
    extensions.reasoning = {
      ...(request.reasoningEffort && { effort: request.reasoningEffort }),
      ...(sendContext && { context }),
      ...(summarize && { summary: "auto" }),
      ...reasoning,
    };
  }
}

function buildCoreRequest(
  options: LlmRequestOptions,
  videos: VideoSources,
  settings: LlmProfile["options"]
): CoreLlmRequest {
  const mediaOptions = options as LlmRequestOptions & {
    prompt?: string;
    providerParams?: Record<string, JsonValue>;
    inputAttachments?: Array<{ type: string; b64?: string; url?: string }>;
    quality?: JsonValue;
    size?: JsonValue;
    style?: JsonValue;
    background?: JsonValue;
    moderation?: JsonValue;
    outputFormat?: JsonValue;
    outputCompression?: JsonValue;
  };
  const history = options.messages ?? [];
  const replayStart = reasoningReplayStart(
    history,
    settings?.responsesReasoningReplay
  );
  const messages = history.map((message, index) =>
    toCoreMessage(message, videos, index >= replayStart)
  );

  if (mediaOptions.prompt && messages.length === 0) {
    const content: CoreLlmMessageContent[] = [
      { type: "text", text: mediaOptions.prompt },
    ];
    for (const attachment of mediaOptions.inputAttachments ?? []) {
      if (attachment.type !== "image") continue;
      const url = attachment.b64 ?? attachment.url;
      if (url) content.push({ type: "image", source: url });
    }
    messages.push({
      role: "user",
      content: content.length === 1 ? mediaOptions.prompt : content,
    });
  }

  const extensions: Record<string, JsonValue> = {};
  applyCustomParameters(extensions, options);
  cleanPayload(extensions);

  const extraBody = toJsonObject(options.extraBody);
  if (options.managedNativeTools) {
    // The chat loop supplies the complete input and the tools it can execute.
    for (const key of [
      "input",
      "tools",
      "tool_choice",
      "parallel_tool_calls",
      "previous_response_id",
      "conversation",
    ]) {
      delete extensions[key];
      if (extraBody) delete extraBody[key];
    }
  }

  if (
    !options.managedNativeTools &&
    !options.tools &&
    (options.modelId.includes("image") || mediaOptions.prompt)
  ) {
    // Known image options may also have been collected as generic custom fields.
    for (const key of [
      "size",
      "style",
      "quality",
      "outputFormat",
      "mediaOperation",
    ])
      delete extensions[key];
    extensions.tools = [buildImageGenerationTool(options, mediaOptions)];
  }

  // Custom instructions own the field; keep the preset messages in input then.
  if (
    extensions.instructions === undefined &&
    extraBody?.instructions === undefined
  ) {
    const count = trailingTurnSystemCount(options);
    for (const message of messages.slice(messages.length - count))
      message.turnScopedSystem = true;
  }

  const compatibleReasoningModel =
    options.thinkingConfigType === "effort" ||
    isOpenAIModel(options.modelId) ||
    ["doubao", "seed", "glm", "deepseek"].some((name) =>
      options.modelId.toLowerCase().includes(name)
    );
  const store = options.responsesStore ?? options.store;
  const include =
    store === false
      ? mergeReasoningEncryptedContentInclude(options.include)
      : options.include;

  const request: CoreLlmRequest = {
    model: options.modelId,
    messages,
    stream: Boolean(
      options.stream &&
      (options.onMessagePart ||
        options.onStream ||
        options.onReasoningStream ||
        options.onResponseChunk ||
        options.onPartialImage)
    ),
    maxTokens: options.maxTokens,
    maxCompletionTokens: options.maxCompletionTokens,
    temperature: options.temperature,
    topP: options.topP,
    tools: options.tools?.map((tool) => ({
      type: "function",
      function: {
        name: tool.function.name,
        description: tool.function.description,
        parameters: toJsonValue(tool.function.parameters) ?? {},
        strict: tool.function.strict,
      },
    })),
    toolChoice: options.toolChoice,
    parallelToolCalls: options.parallelToolCalls,
    responseFormat: toJsonValue(options.responseFormat),
    reasoningEffort: compatibleReasoningModel
      ? options.reasoningEffort
      : undefined,
    thinkingEnabled: options.thinkingEnabled,
    thinkingBudget: options.thinkingBudget,
    modalities: options.modalities,
    audio: toJsonValue(options.audio),
    store,
    include,
    metadata: toJsonObject(options.metadata),
    extraBody,
    extensions,
  };
  applyResponsesDefaults(request, settings, options);
  return request;
}

function toCoreMessage(
  message: LlmMessage,
  videos: VideoSources,
  keepReasoning: boolean
): CoreLlmMessage {
  const replayItems =
    message.role === "assistant" ? getOpenAiResponsesReplayItems(message) : [];
  const metadata = toJsonObject(message.metadata) ?? {};
  const key = OPENAI_RESPONSES_REPLAY_ITEMS_METADATA_KEY;
  if (replayItems.length) metadata[key] = toJsonValue(replayItems) ?? [];
  const items = metadata[key];
  if (!keepReasoning && message.role === "assistant" && Array.isArray(items)) {
    const replay = items.filter(
      (item) =>
        !item ||
        typeof item !== "object" ||
        Array.isArray(item) ||
        item.type !== "reasoning"
    );
    if (replay.length) metadata[key] = replay;
    else delete metadata[key];
  }
  return {
    role: message.role,
    ...(message.sourceKeys ? { sourceKeys: message.sourceKeys } : {}),
    content:
      typeof message.content === "string"
        ? message.content
        : toCoreContents(message.content, videos),
    reasoningContent: message.reasoningContent,
    name: message.name,
    toolCallId: message.toolCallId,
    ...(Object.keys(metadata).length ? { metadata } : {}),
    prefix: message.prefix,
  };
}

function toCoreContents(
  contents: LlmMessageContent[],
  videos: VideoSources
): CoreLlmMessageContent[] {
  return contents.flatMap((content): CoreLlmMessageContent[] => {
    if (content.type === "text" || content.type === "reasoning")
      return content.text ? [{ type: content.type, text: content.text }] : [];
    if (content.type === "video") {
      const video_id = `video_${videos.size + 1}`;
      videos.set(video_id, content.source);
      return [{ type: "video", source: { video_id } }];
    }
    const parsed = parseMessageContents([content]);
    return [
      ...parsed.imageParts.map((part) => ({
        type: "image" as const,
        source: {
          type: "base64",
          media_type: part.mimeType ?? "image/png",
          data: toBase64(part.base64),
        },
      })),
      ...parsed.documentParts.map((part) => ({
        type: "document" as const,
        source: toJsonValue(part.source) ?? {},
      })),
      ...parsed.audioParts.map((part) => ({
        type: "audio" as const,
        source: toJsonValue(part.source) ?? {},
      })),
      ...parsed.toolUseParts.map((part) => ({
        type: "tool_use" as const,
        id: part.id,
        name: part.name,
        input: toJsonValue(part.input) ?? {},
        rawArguments: part.rawArguments,
      })),
      ...parsed.toolResultParts.map((part) => ({
        type: "tool_result" as const,
        toolUseId: part.id,
        name: part.name,
        content:
          typeof part.content === "string"
            ? part.content
            : (toJsonValue(part.content) ?? []),
        isError: part.isError,
      })),
    ];
  });
}

function buildImageGenerationTool(
  options: LlmRequestOptions,
  mediaOptions: {
    quality?: unknown;
    size?: unknown;
    style?: unknown;
    background?: unknown;
    moderation?: unknown;
    outputFormat?: unknown;
    outputCompression?: unknown;
    providerParams?: Record<string, JsonValue>;
  }
): JsonValue {
  const tool: Record<string, JsonValue> = { type: "image_generation" };
  assignJson(tool, "quality", mediaOptions.quality);
  assignJson(tool, "size", mediaOptions.size);
  assignJson(tool, "style", mediaOptions.style);
  assignJson(tool, "background", mediaOptions.background);
  assignJson(tool, "moderation", mediaOptions.moderation);
  const responseFormat =
    typeof options.responseFormat === "string"
      ? options.responseFormat
      : mediaOptions.outputFormat;
  assignJson(tool, "output_format", responseFormat);
  assignJson(tool, "output_compression", mediaOptions.outputCompression);
  assignJson(tool, "partial_images", options.partialImages);
  assignJson(tool, "input_fidelity", options.inputFidelity);
  if (mediaOptions.providerParams) {
    const error = imageParamError(mediaOptions.providerParams, false);
    if (error) throw new Error(error);
    Object.assign(tool, mediaOptions.providerParams);
  }
  return tool;
}

function mapStreamEvent(
  event: LlmStreamEvent,
  options: LlmRequestOptions
): void {
  dispatchMessageContentEvent(options, event);
  if (event.type === "partial-image") {
    const data = toPartialImageDataUrl(event.asset);
    if (!data) return;
    if (options.onPartialImage) {
      options.onPartialImage(data, event.index);
    } else {
      options.onStream?.(`__PARTIAL_IMAGE__:${data}`);
    }
  }
}

function mapCoreResponse(
  response: CoreLlmResponse,
  isStream: boolean
): LlmResponse {
  const metadata = response.metadata as Record<string, JsonValue> | undefined;
  const output =
    metadata?.[OPENAI_RESPONSES_REPLAY_ITEMS_METADATA_KEY] ??
    metadata?.[OPENAI_RESPONSES_OUTPUT_METADATA_KEY];
  const responseId = metadata?.[OPENAI_RESPONSES_ID_METADATA_KEY];
  const images = response.images?.map(mapImage);
  return {
    content: response.content,
    parts: response.parts,
    reasoningContent: response.reasoningContent,
    reasoningArtifacts: extractOpenAiResponsesReasoningArtifacts(
      output,
      typeof responseId === "string" ? responseId : undefined
    ),
    refusal: response.refusal,
    finishReason: response.finishReason as LlmResponse["finishReason"],
    ...(response.rawFinishReason !== undefined
      ? { rawFinishReason: response.rawFinishReason }
      : {}),
    toolCalls: response.toolCalls,
    annotations: response.annotations?.map(mapAnnotation),
    images,
    revisedPrompt: images?.[0]?.revisedPrompt,
    usage: response.usage,
    ...(response.reasoningRemovals && {
      reasoningRemovals: response.reasoningRemovals,
    }),
    ...(response.reasoningRemovalItems && {
      reasoningRemovalItems: response.reasoningRemovalItems,
    }),
    ...(isStream ? { isStream: true } : {}),
  };
}

function mapAnnotation(annotation: Record<string, JsonValue>) {
  if (annotation.type === "file_citation") {
    return {
      type: "file_citation" as const,
      fileCitation: {
        startIndex: readNumber(annotation.start_index) ?? 0,
        endIndex: readNumber(annotation.end_index) ?? 0,
        fileId: readString(annotation.file_id) ?? "",
        quote: readString(annotation.quote),
      },
    };
  }
  return {
    type: "url_citation" as const,
    urlCitation: {
      startIndex: readNumber(annotation.start_index) ?? 0,
      endIndex: readNumber(annotation.end_index) ?? 0,
      url: readString(annotation.url) ?? "",
      title: readString(annotation.title) ?? "",
    },
  };
}

function mapImage(image: MediaAssetRef) {
  if (image.kind === "inline-base64") {
    return { b64_json: image.data, revisedPrompt: image.revisedPrompt };
  }
  return {
    url: image.kind === "remote-url" ? image.url : image.id,
    revisedPrompt: image.revisedPrompt,
  };
}

function toPartialImageDataUrl(asset: MediaAssetRef): string | undefined {
  if (asset.kind === "inline-base64") {
    return `data:${asset.contentType};base64,${asset.data}`;
  }
  return asset.kind === "remote-url" ? asset.url : undefined;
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

function assignJson(
  target: Record<string, JsonValue>,
  key: string,
  value: unknown
): void {
  const json = toJsonValue(value);
  if (json !== undefined) target[key] = json;
}

function readString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function readNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

function createRequestId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `llm-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}
