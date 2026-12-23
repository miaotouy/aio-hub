import { usageReport } from "../usage";
import {
  usesOpenAiReasoning,
  usesAnthropicThinking,
} from "./sampling-compatibility";
import { IndexedResponseParts } from "../stream-parser/indexed-response-parts";
import { responsePartProjection } from "../stream-parser/response-part-projection";
import type { MessagePart } from "../types/content";
import { SseDataLineDecoder } from "../stream-parser/sse";
import type { JsonValue, WireJsonValue } from "../types/json";
import type {
  LlmStreamEvent,
  ProviderAdapter,
  ProviderProfile,
  ProviderStreamDecoder,
} from "../types/provider";
import type {
  LlmMessage,
  LlmMessageContent,
  LlmRequest,
  LlmToolChoice,
  LlmToolDefinition,
} from "../types/request";
import type {
  LlmAnnotation,
  LlmResponse,
  LlmToolCall,
  MediaAssetRef,
  TokenUsage,
} from "../types/response";
import type { WireRequest, WireResponse } from "../types/transport";
import {
  audioInputFormat,
  base64FromDataUrl,
  documentFilename,
  readStringField,
} from "./media-input";

import { prepareToolHistory } from "./tool-history";

type JsonObject = Record<string, JsonValue>;
export type OpenAiResponsesBody = Record<string, WireJsonValue>;

export const OPENAI_RESPONSES_REPLAY_ITEMS_METADATA_KEY =
  "openaiResponsesReplayItems";
export const OPENAI_RESPONSES_OUTPUT_METADATA_KEY = "openaiResponsesOutput";
export const OPENAI_RESPONSES_ID_METADATA_KEY = "openaiResponsesId";

export function buildOpenAiResponsesUrl(profile: ProviderProfile): string {
  const customEndpoint =
    profile.endpoints?.responses ?? profile.endpoints?.chatCompletions;
  if (customEndpoint?.startsWith("http")) return customEndpoint;

  const host = profile.baseUrl.endsWith("/")
    ? profile.baseUrl
    : `${profile.baseUrl}/`;
  if (customEndpoint) {
    return `${host}${customEndpoint.replace(/^\//, "")}`;
  }

  const versionedHost =
    host.includes("/v1") ||
    host.includes("/v2") ||
    host.includes("/v3") ||
    host.includes("/api/v")
      ? host
      : `${host}v1/`;
  return `${versionedHost}responses`;
}

export function buildOpenAiResponsesRequest(
  profile: ProviderProfile,
  request: LlmRequest
): WireRequest {
  return {
    method: "POST",
    url: buildOpenAiResponsesUrl(profile),
    headers: {
      "Content-Type": "application/json",
      ...(profile.apiKey ? { Authorization: `Bearer ${profile.apiKey}` } : {}),
      ...profile.headers,
    },
    body: { kind: "json", value: buildOpenAiResponsesBody(request) },
    streaming: request.stream === true,
  };
}

/** Starting at GPT-6.2 the API places top-level instructions after input. */
export function usesTrailingInstructions(model: string): boolean {
  const version = /(?:^|\/)gpt-6\.(\d+)(?:-|$)/i.exec(model);
  return !!version && Number(version[1]) >= 2;
}

export function buildOpenAiResponsesBody(
  request: LlmRequest,
  options: { systemMessages?: "instructions" | "input" } = {}
): OpenAiResponsesBody {
  const preserveSystem = options.systemMessages === "input";
  const trailing = usesTrailingInstructions(request.model);
  const asInstruction = (message: LlmMessage) =>
    !preserveSystem &&
    (message.role === "system" || message.role === "developer") &&
    (!trailing || message.turnScopedSystem === true);
  const inputItems = prepareToolHistory("openai-responses", request.messages)
    .filter((message) => !asInstruction(message))
    .flatMap(buildResponsesInputItems);
  const instructions = request.messages
    .filter(asInstruction)
    .map(messageToInstruction)
    .filter(Boolean)
    .join("\n\n");
  const input =
    inputItems.length === 1 &&
    isObject(inputItems[0]) &&
    inputItems[0].role === "user" &&
    typeof inputItems[0].content === "string"
      ? inputItems[0].content
      : inputItems;

  const body: OpenAiResponsesBody = {
    model: request.model,
    input,
  };
  assignDefined(body, "temperature", request.temperature);
  if (instructions) body.instructions = instructions;

  assignDefined(
    body,
    "max_output_tokens",
    request.maxCompletionTokens ?? request.maxTokens
  );
  assignDefined(body, "top_p", request.topP);
  if (request.tools?.length) body.tools = request.tools.map(buildResponsesTool);
  if (request.toolChoice !== undefined) {
    body.tool_choice = buildResponsesToolChoice(request.toolChoice);
  }
  assignDefined(body, "parallel_tool_calls", request.parallelToolCalls);
  if (request.responseFormat !== undefined) {
    const format = asObject(request.responseFormat);
    const schema =
      format?.type === "json_schema" && asObject(format.json_schema);
    body.text = {
      format: schema
        ? { ...schema, type: "json_schema" }
        : request.responseFormat,
    };
  }
  if (request.reasoningEffort) {
    body.reasoning = { effort: request.reasoningEffort };
  }
  if (request.thinkingEnabled !== undefined) {
    body.thinking = {
      type: request.thinkingEnabled ? "enabled" : "disabled",
      ...(request.thinkingBudget !== undefined
        ? { budget_tokens: request.thinkingBudget }
        : {}),
    };
  }
  assignDefined(body, "modalities", request.modalities);
  assignDefined(body, "audio", request.audio);
  const include = new Set(request.include ?? []);
  if (request.store === false) include.add("reasoning.encrypted_content");
  if (include.size > 0) body.include = [...include];
  assignDefined(body, "store", request.store);
  assignDefined(body, "metadata", request.metadata);

  Object.assign(body, request.extraBody, request.extensions);
  if (
    request.messages.some(
      (message) =>
        Array.isArray(message.content) &&
        message.content.some((part) => part.type === "video")
    )
  ) {
    // Keep local references paired with the inputs actually sent to the model.
    body.input = input;
    const tools = Array.isArray(body.tools) ? body.tools : [];
    // A function exchange belongs to the outer chat loop, a read to the client.
    if (tools.some((tool) => isObject(tool) && tool.type === "function"))
      body.parallel_tool_calls = false;
    body.tools = [
      ...tools.filter((tool) => !isObject(tool) || tool.type !== "video_read"),
      { type: "video_read", execution: "client" },
    ];
    if (body.store !== true) {
      body.store = false;
      body.include = [
        ...new Set([
          ...(Array.isArray(body.include) ? body.include : []),
          "reasoning.encrypted_content",
        ]),
      ];
    }
  }

  if (usesOpenAiReasoning(request)) {
    delete body.temperature;
    delete body.top_p;
    delete body.top_logprobs;
    const filteredInclude = (
      Array.isArray(body.include) ? body.include : []
    ).filter((item) => item !== "message.output_text.logprobs");
    if (filteredInclude.length) body.include = filteredInclude;
    else delete body.include;
  }

  if (usesAnthropicThinking(request)) {
    delete body.temperature;
    delete body.top_p;
    delete body.top_k;
  }
  if (request.stream) body.stream = true;
  return body;
}

export async function parseOpenAiResponsesResponse(
  response: WireResponse
): Promise<LlmResponse> {
  const text = await readWireResponseText(response);
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error("OpenAI Responses response is not valid JSON");
  }
  return parseOpenAiResponsesResponseValue(value);
}

function countReasoningRemovals(value: unknown) {
  if (!Array.isArray(value)) return {};
  const counts: NonNullable<LlmResponse["reasoningRemovals"]> = {};
  const items: NonNullable<LlmResponse["reasoningRemovalItems"]> = [];
  for (const item of value) {
    const change = asObject(item);
    if (change?.type !== "reasoning" || change.action !== "removed") continue;
    const reason = change.reason;
    const key =
      reason === "prefix_mismatch" ||
      reason === "model_mismatch" ||
      reason === "organization_mismatch" ||
      reason === "end_user_mismatch" ||
      reason === "turn_boundary"
        ? reason
        : "other";
    counts[key] = (counts[key] ?? 0) + 1;
    const id = readString(change.id);
    if (id?.trim()) items.push({ id, reason: key });
  }
  return {
    ...(Object.keys(counts).length && { reasoningRemovals: counts }),
    reasoningRemovalItems: items,
  };
}

export function parseOpenAiResponsesResponseValue(
  value: unknown,
  previewIndexFor?: (
    item: JsonObject,
    outputIndex: number
  ) => number | undefined
): LlmResponse {
  const root = asObject(value);
  if (!root) throw new Error("OpenAI Responses response is not a JSON object");

  const error = asObject(root.error);
  if (error) {
    throw new Error(
      `OpenAI Responses Error: ${readString(error.message) ?? JSON.stringify(error)}`
    );
  }

  let refusal: string | null = null;
  const toolCalls: LlmToolCall[] = [];
  const annotations: LlmAnnotation[] = [];
  const images: MediaAssetRef[] = [];
  const output = readArray(root.output) ?? [];
  const unreplayableCalls = new Set<unknown>();
  const status = readString(root.status);
  const incompleteReason =
    status === "incomplete"
      ? readString(asObject(root.incomplete_details)?.reason)
      : undefined;

  for (const [outputIndex, rawItem] of output.entries()) {
    const item = asObject(rawItem);
    if (!item) continue;

    if (item.type === "image_generation_call") {
      const data = readString(item.result);
      if (data) {
        images.push({
          kind: "inline-base64",
          data,
          contentType: "image/png",
          revisedPrompt: readString(item.revised_prompt),
        });
      }
      continue;
    }

    if (item.type === "function_call") {
      if (
        (status === undefined || status === "completed") &&
        (item.status === undefined || item.status === "completed")
      ) {
        const toolCall = parseResponsesToolCall(item);
        if (toolCall) {
          const index = previewIndexFor?.(item, outputIndex);
          if (index !== undefined) toolCall.previewIndex = index;
          toolCalls.push(toolCall);
          continue;
        }
      }
      unreplayableCalls.add(rawItem);
      continue;
    }

    for (const rawContent of readArray(item.content) ?? []) {
      const contentItem = asObject(rawContent);
      if (!contentItem) continue;
      if (contentItem.type === "output_text") {
        annotations.push(...parseResponsesAnnotations(contentItem.annotations));
      } else if (contentItem.type === "refusal") {
        refusal = readString(contentItem.refusal) ?? "";
      }
    }
  }

  const parts = output.flatMap((item, index) =>
    responsesItemParts(asObject(item), index).map(({ part }) => part)
  );
  const fallbackText =
    readString(root.output_text) ||
    (images.length ? `Generated ${images.length} images.` : "");
  if (
    fallbackText &&
    !parts.some((part) => part.type === "text" && part.text)
  ) {
    parts.push({
      id: "responses-fallback-text",
      type: "text",
      text: fallbackText,
    });
  }

  const metadata: Record<string, JsonValue> = {};
  const responseId = readString(root.id);
  if (responseId) metadata[OPENAI_RESPONSES_ID_METADATA_KEY] = responseId;
  if (isJsonValue(output)) {
    metadata[OPENAI_RESPONSES_OUTPUT_METADATA_KEY] = output;
    if (unreplayableCalls.size) {
      metadata[OPENAI_RESPONSES_REPLAY_ITEMS_METADATA_KEY] = output.filter(
        (item) => !unreplayableCalls.has(item)
      );
    }
  }

  return {
    ...projectResponsesParts(parts, refusal),
    ...countReasoningRemovals(root.input_transformations),
    refusal,
    finishReason:
      status === "incomplete"
        ? incompleteReason === "max_output_tokens"
          ? "length"
          : incompleteReason === "content_filter"
            ? "content_filter"
            : "incomplete"
        : toolCalls.length
          ? "tool_calls"
          : status === "completed"
            ? "stop"
            : (status ?? null),
    ...(incompleteReason ? { rawFinishReason: incompleteReason } : {}),
    ...(parseResponsesUsage(root.usage)
      ? { usage: parseResponsesUsage(root.usage) }
      : {}),
    ...(toolCalls.length ? { toolCalls } : {}),
    ...(annotations.length ? { annotations } : {}),
    ...(images.length ? { images } : {}),
    ...(Object.keys(metadata).length ? { metadata } : {}),
  };
}

export function parseResponsesUsage(value: unknown): TokenUsage | undefined {
  const usage = asObject(value);
  if (!usage) return undefined;
  const inputDetails = asObject(usage.input_tokens_details);
  const writes = asObject(inputDetails?.cache_write_tokens_details);
  const outputDetails = asObject(usage.output_tokens_details);
  return {
    ...usageReport(usage, "input_tokens", "output_tokens", [
      "total_tokens",
      "input_tokens_details.cached_tokens",
      "input_tokens_details.cache_write_tokens",
      "input_tokens_details.cache_write_tokens_details.ttl_30m_tokens",
      "input_tokens_details.cache_write_tokens_details.ttl_12h_tokens",
      "output_tokens_details.reasoning_tokens",
    ]),
    promptTokens: readNumber(usage.input_tokens) ?? 0,
    completionTokens: readNumber(usage.output_tokens) ?? 0,
    totalTokens:
      (readNumber(usage.input_tokens) ?? 0) +
      (readNumber(usage.output_tokens) ?? 0),
    ...(inputDetails
      ? {
          promptTokensDetails: {
            cachedTokens: readNumber(inputDetails.cached_tokens),
            cacheWriteTokens: readNumber(inputDetails.cache_write_tokens),
            cacheWrite30mTokens: readNumber(writes?.ttl_30m_tokens),
            cacheWrite12hTokens: readNumber(writes?.ttl_12h_tokens),
          },
        }
      : {}),
    ...(outputDetails
      ? {
          completionTokensDetails: {
            reasoningTokens: readNumber(outputDetails.reasoning_tokens),
          },
        }
      : {}),
  };
}

export class OpenAiResponsesStreamDecoder implements ProviderStreamDecoder {
  private readonly decoder = new SseDataLineDecoder();
  private readonly ordered = new IndexedResponseParts(false);
  private legacyPart: { id: string; type: MessagePart["type"] } | undefined;
  private nextLegacyPart = 0;
  private readonly previewIndexes = new Map<
    number,
    { callId?: string; itemId?: string }
  >();
  private readonly callIndexes = new Map<string, number>();
  private readonly outputIndexes = new Map<string, number>();
  private legacyReasoning = "";
  private reasoningPartKey: string | undefined;
  private refusal: string | null = null;
  private completed = false;

  push(chunk: Uint8Array): LlmStreamEvent[] {
    if (this.completed) return [];
    return this.decodeLines(this.decoder.push(chunk));
  }

  finish(): LlmStreamEvent[] {
    if (this.completed) return [];
    const events = this.decodeLines(this.decoder.finish());
    if (!this.completed) {
      this.completed = true;
      this.ordered.endAll(events);
      events.push({ type: "incomplete" });
    }
    return events;
  }

  private decodeLines(lines: string[]): LlmStreamEvent[] {
    const events: LlmStreamEvent[] = [];
    for (const line of lines) {
      if (line === "[DONE]") continue;

      let value: unknown;
      try {
        value = JSON.parse(line);
      } catch {
        continue;
      }
      const event = asObject(value);
      if (!event) continue;
      const type = readString(event.type);

      if (type === "error" || type === "response.failed") {
        const error =
          asObject(event.error) ?? asObject(asObject(event.response)?.error);
        throw new Error(
          `OpenAI Responses Error: ${readString(error?.message) ?? JSON.stringify(error ?? event)}`
        );
      }
      const partEvent = this.getPartEvent(event);
      if (partEvent) {
        this.applyPartEvent(partEvent, events);
      } else if (
        type === "response.output_item.added" ||
        type === "response.output_item.done"
      ) {
        const item = asObject(event.item);
        if (
          item?.type === "function_call" &&
          (readString(item.name) || readString(item.arguments))
        )
          events.push({ type: "tool-output" });
        const index = this.outputIndex(event, item);
        if (index !== undefined) {
          if (item?.type === "function_call" && type.endsWith(".added")) {
            const callId = readString(item.call_id);
            this.previewIndexes.set(index, {
              callId,
              itemId: readString(item.id),
            });
            if (callId) this.callIndexes.set(callId, index);
            events.push({
              type: "tool-call-delta",
              delta: {
                index,
                id: readString(item.call_id),
                name: readString(item.name),
                arguments: readString(item.arguments),
              },
            });
          }
          for (const definition of responsesItemParts(item, index)) {
            this.applyNativePart(definition, type.endsWith(".done"), events);
          }
        }
      } else if (
        type === "response.function_call_arguments.delta" &&
        readString(event.delta)
      ) {
        events.push({ type: "tool-output" });
        const index = this.outputIndex(event);
        if (index !== undefined) {
          if (!this.previewIndexes.has(index))
            this.previewIndexes.set(index, {
              itemId: readString(event.item_id),
            });
          events.push({
            type: "tool-call-delta",
            delta: { index, arguments: readString(event.delta) },
          });
        }
      } else if (type === "response.refusal.delta") {
        this.refusal = `${this.refusal ?? ""}${readString(event.delta) ?? ""}`;
      } else if (
        type === "response.image_generation_call.partial_image" &&
        readString(event.partial_image_b64)
      ) {
        events.push({
          type: "partial-image",
          index: readNumber(event.partial_image_index) ?? 0,
          asset: {
            kind: "inline-base64",
            data: readString(event.partial_image_b64)!,
            contentType: "image/png",
          },
        });
      } else if (
        type === "response.completed" ||
        type === "response.incomplete"
      ) {
        const body = asObject(event.response);
        if (!body) continue;
        const response = parseOpenAiResponsesResponseValue(
          type === "response.incomplete"
            ? { ...body, status: "incomplete" }
            : body,
          (item, position) => {
            const callId = readString(item.call_id);
            const itemId = readString(item.id);
            const index =
              this.callIndexes.get(callId ?? "") ??
              this.outputIndexes.get(itemId ?? "") ??
              position;
            const slot = this.previewIndexes.get(index);
            if (
              !slot ||
              (slot.callId && callId && slot.callId !== callId) ||
              (slot.itemId && itemId && slot.itemId !== itemId)
            )
              return undefined;
            return index;
          }
        );
        const output =
          readArray(
            response.metadata?.[OPENAI_RESPONSES_OUTPUT_METADATA_KEY]
          ) ?? [];
        for (const [index, item] of output.entries()) {
          for (const definition of responsesItemParts(asObject(item), index)) {
            this.applyNativePart(definition, true, events);
          }
        }
        events.push(...this.complete(response));
        break;
      }
    }
    return events;
  }

  private outputIndex(
    event: JsonObject,
    item?: JsonObject
  ): number | undefined {
    const itemId = readString(event.item_id) ?? readString(item?.id);
    const index =
      readNumber(event.output_index) ??
      (itemId ? this.outputIndexes.get(itemId) : undefined);
    if (itemId && index !== undefined) this.outputIndexes.set(itemId, index);
    return index;
  }

  private getPartEvent(event: JsonObject) {
    const eventType = readString(event.type);
    const nativePart = asObject(event.part);
    const scope = eventType?.startsWith("response.reasoning_summary_")
      ? "summary"
      : "content";
    const type =
      eventType?.startsWith("response.reasoning_text.") ||
      scope === "summary" ||
      nativePart?.type === "reasoning_text" ||
      nativePart?.type === "summary_text"
        ? "reasoning"
        : eventType?.startsWith("response.output_text.") ||
            nativePart?.type === "output_text"
          ? "text"
          : undefined;
    if (!type || !eventType) return undefined;
    const index = this.outputIndex(event);
    const partIndex = readNumber(
      scope === "summary" ? event.summary_index : event.content_index
    );
    const mode = eventType.endsWith(".delta")
      ? "delta"
      : eventType.endsWith(".done")
        ? "done"
        : "added";
    const value = readString(
      mode === "delta" ? event.delta : (event.text ?? nativePart?.text)
    );
    const definition =
      index !== undefined && partIndex !== undefined
        ? responsesPartDefinition(index, scope, partIndex, type, value ?? "")
        : undefined;
    return { definition, type, mode, value } as const;
  }

  private applyPartEvent(
    event: NonNullable<
      ReturnType<OpenAiResponsesStreamDecoder["getPartEvent"]>
    >,
    events: LlmStreamEvent[]
  ): void {
    const { definition, type, mode, value } = event;
    if (mode !== "delta") {
      if (definition) this.applyNativePart(definition, mode === "done", events);
      return;
    }
    if (!value) return;
    if (definition) {
      this.endLegacyPart(events);
      this.ordered.start(definition.part.id, type, definition.order, events);
      this.ordered.append(definition.part.id, value, events);
    } else {
      if (this.legacyPart?.type !== type) {
        this.endLegacyPart(events);
        const index = this.nextLegacyPart++;
        const id = `responses-legacy-${index}`;
        this.ordered.start(id, type, [Number.POSITIVE_INFINITY, index], events);
        this.legacyPart = { id, type };
      }
      this.ordered.append(this.legacyPart.id, value, events);
    }
    if (type === "reasoning") {
      const partKey = definition?.part.id;
      if (
        partKey &&
        this.reasoningPartKey &&
        partKey !== this.reasoningPartKey
      ) {
        const separator = reasoningSeparator(this.legacyReasoning, value);
        if (separator) {
          this.legacyReasoning += separator;
          events.push({ type: "reasoning-delta", delta: separator });
        }
      }
      this.reasoningPartKey = partKey ?? this.reasoningPartKey;
      this.legacyReasoning += value;
    }
    events.push({
      type: type === "text" ? "text-delta" : "reasoning-delta",
      delta: value,
    });
  }

  private endLegacyPart(events: LlmStreamEvent[]): void {
    if (!this.legacyPart) return;
    this.ordered.end(this.legacyPart.id, events);
    this.legacyPart = undefined;
  }

  private applyNativePart(
    { part, order }: ResponsesPartDefinition,
    done: boolean,
    events: LlmStreamEvent[]
  ): void {
    this.endLegacyPart(events);
    this.ordered.start(part.id, part.type, order, events);
    if (done || part.text) this.ordered.reconcile(part.id, part.text, events);
    if (done) this.ordered.end(part.id, events);
  }

  private complete(final: LlmResponse): LlmStreamEvent[] {
    this.completed = true;
    const refusal = final.refusal ?? this.refusal;
    const allParts = this.ordered.result().parts;
    const indexed = new Set(
      allParts
        .filter((part) => !part.id.startsWith("responses-legacy-") && part.text)
        .map((part) => part.type)
    );
    const parts = allParts.filter(
      (part) =>
        !part.id.startsWith("responses-legacy-") || !indexed.has(part.type)
    );
    const fallback = final.parts?.find(
      (part) => part.id === "responses-fallback-text"
    );
    if (fallback && !parts.some((part) => part.type === "text" && part.text))
      parts.push(fallback);
    const response = {
      ...final,
      refusal,
      ...projectResponsesParts(parts, refusal),
    };
    const events: LlmStreamEvent[] = [];
    this.ordered.endAll(events);
    if (response.usage) events.push({ type: "usage", usage: response.usage });
    for (const toolCall of response.toolCalls ?? []) {
      events.push({ type: "tool-call", toolCall });
    }
    events.push({ type: "completed", response });
    return events;
  }
}

function appendReasoningPart(current: string, next: string): string {
  if (!next) return current;
  if (!current) return next;
  return current + reasoningSeparator(current, next) + next;
}

function reasoningSeparator(current: string, next: string): string {
  if (!current || !next || current.endsWith("\n") || next.startsWith("\n")) {
    return "";
  }
  return "\n\n";
}

interface ResponsesPartDefinition {
  part: MessagePart;
  order: readonly number[];
}

function responsesPartDefinition(
  outputIndex: number,
  scope: "content" | "summary",
  partIndex: number,
  type: MessagePart["type"],
  text: string
): ResponsesPartDefinition {
  return {
    part: { id: `responses-${outputIndex}-${scope}-${partIndex}`, type, text },
    order: [outputIndex, scope === "summary" ? 0 : 1, partIndex],
  };
}

function responsesItemParts(
  item: JsonObject | undefined,
  outputIndex: number
): ResponsesPartDefinition[] {
  const parts: ResponsesPartDefinition[] = [];
  for (const [index, raw] of (readArray(item?.summary) ?? []).entries()) {
    const text = readString(asObject(raw)?.text);
    if (text !== undefined)
      parts.push(
        responsesPartDefinition(
          outputIndex,
          "summary",
          index,
          "reasoning",
          text
        )
      );
  }
  for (const [index, raw] of (readArray(item?.content) ?? []).entries()) {
    const value = asObject(raw);
    const type =
      value?.type === "output_text"
        ? "text"
        : value?.type === "reasoning_text" || value?.type === "summary_text"
          ? "reasoning"
          : undefined;
    const text = readString(value?.text);
    if (type && text !== undefined)
      parts.push(
        responsesPartDefinition(outputIndex, "content", index, type, text)
      );
  }
  return parts;
}

function projectResponsesParts(parts: MessagePart[], refusal: string | null) {
  const result = responsePartProjection(
    refusal ? parts.filter((part) => part.type !== "text") : parts
  );
  let reasoning = "";
  for (const part of result.parts) {
    if (part.type === "reasoning")
      reasoning = appendReasoningPart(reasoning, part.text);
  }
  return { ...result, reasoningContent: reasoning || undefined };
}

export const openAiResponsesAdapter: ProviderAdapter = {
  id: "openai-responses",
  buildRequest: buildOpenAiResponsesRequest,
  parseResponse: parseOpenAiResponsesResponse,
  createStreamDecoder: () => new OpenAiResponsesStreamDecoder(),
};

function buildResponsesInputItems(message: LlmMessage): WireJsonValue[] {
  const replayItems =
    message.metadata?.[OPENAI_RESPONSES_REPLAY_ITEMS_METADATA_KEY];
  if (message.role === "assistant" && Array.isArray(replayItems)) {
    return replayItems as WireJsonValue[];
  }

  if (typeof message.content === "string") {
    if (message.role === "tool" && message.toolCallId) {
      return [
        {
          type: "function_call_output",
          call_id: message.toolCallId,
          output: message.content,
        },
      ];
    }
    if (message.role === "assistant" && !message.content) return [];
    return [{ role: message.role, content: message.content }];
  }

  const messageContent: WireJsonValue[] = [];
  const standaloneItems: WireJsonValue[] = [];
  for (const content of message.content) {
    if (content.type === "tool_use") {
      standaloneItems.push({
        type: "function_call",
        call_id: content.id,
        name: content.name,
        arguments: content.rawArguments ?? JSON.stringify(content.input),
      });
    } else if (content.type === "tool_result") {
      standaloneItems.push({
        type: "function_call_output",
        call_id: content.toolUseId,
        output:
          typeof content.content === "string"
            ? content.content
            : JSON.stringify(content.content),
      });
    } else {
      const part = buildResponsesContentPart(content);
      if (part !== undefined) messageContent.push(part);
    }
  }

  return [
    ...(messageContent.length
      ? [{ role: message.role, content: messageContent }]
      : []),
    ...standaloneItems,
  ];
}

function buildResponsesContentPart(
  content: Exclude<LlmMessageContent, { type: "tool_use" | "tool_result" }>
): WireJsonValue | undefined {
  if (content.type === "reasoning") return undefined;
  if (content.type === "text") {
    return content.text
      ? { type: "input_text", text: content.text }
      : undefined;
  }
  if (content.type === "image") {
    const imageUrl = sourceToDataUrl(content.source);
    return imageUrl ? { type: "input_image", image_url: imageUrl } : undefined;
  }
  if (content.type === "document") {
    return buildResponsesFilePart(content.source);
  }
  if (content.type === "audio") {
    const source = asObject(content.source);
    const fileId = readStringField(source, "file_id");
    if (fileId) return { type: "input_audio", file_id: fileId };

    const data =
      typeof content.source === "string"
        ? content.source
        : readString(source?.data);
    if (!data) return undefined;
    const isDataUrl = data.startsWith("data:");
    const raw = isDataUrl ? base64FromDataUrl(data) : data;
    if (!raw) return undefined;
    const mediaType = isDataUrl
      ? data.slice(5, data.indexOf(";"))
      : (content.mediaType ?? readMediaType(source));
    const format = audioInputFormat(mediaType);
    let mime = `audio/${format}`;
    if (format === "mp3") mime = "audio/mpeg";
    if (format === "m4a" || format === "x-m4a") mime = "audio/mp4";
    return { type: "input_audio", audio_url: `data:${mime};base64,${raw}` };
  }
  const videoId = readStringField(asObject(content.source), "video_id");
  if (!videoId) throw new Error("Responses 视频需要绑定本轮的本地视频引用");
  return {
    type: "input_video_reference",
    execution: "client",
    video_id: videoId,
  };
}

function readMediaType(source: JsonObject | undefined): string | undefined {
  return (
    readStringField(source, "contentType") ??
    readStringField(source, "mediaType") ??
    readStringField(source, "media_type") ??
    readStringField(source, "mime_type")
  );
}

function buildResponsesFilePart(source: JsonValue): WireJsonValue | undefined {
  const value = asObject(source);
  if (!value) return undefined;
  if (typeof value.file_url === "string") {
    return { type: "input_file", file_url: value.file_url };
  }
  if (typeof value.file_id === "string") {
    return { type: "input_file", file_id: value.file_id };
  }
  const mediaType =
    readMediaType(value) ??
    (typeof value.file_data === "string" && value.file_data.startsWith("data:")
      ? value.file_data.slice(5, value.file_data.indexOf(";"))
      : undefined) ??
    "application/pdf";
  if (typeof value.file_data === "string") {
    return {
      type: "input_file",
      filename: documentFilename(value, mediaType),
      file_data: value.file_data.startsWith("data:")
        ? value.file_data
        : (sourceToDataUrl(value) ?? value.file_data),
    };
  }
  const dataUrl = sourceToDataUrl(value);
  return dataUrl
    ? {
        type: "input_file",
        filename: documentFilename(value, mediaType),
        file_data: dataUrl,
      }
    : undefined;
}

function buildResponsesTool(tool: LlmToolDefinition): WireJsonValue {
  return {
    type: "function",
    name: tool.function.name,
    ...(tool.function.description
      ? { description: tool.function.description }
      : {}),
    parameters: tool.function.parameters,
    ...(tool.function.strict !== undefined
      ? { strict: tool.function.strict }
      : {}),
  };
}

function buildResponsesToolChoice(choice: LlmToolChoice): WireJsonValue {
  if (typeof choice === "string") return choice;
  return { type: "function", name: choice.function.name };
}

function messageToInstruction(message: LlmMessage): string {
  if (typeof message.content === "string") return message.content;
  return message.content
    .filter((content) => content.type !== "reasoning")
    .map((content) =>
      content.type === "text" ? content.text : JSON.stringify(content)
    )
    .join("");
}

function sourceToDataUrl(source: JsonValue): string | undefined {
  if (typeof source === "string") return source;
  const value = asObject(source);
  if (!value) return undefined;
  const url = readString(value.url) ?? readString(value.file_url);
  if (url) return url;
  const data = readString(value.data) ?? readString(value.file_data);
  if (!data) return undefined;
  if (data.startsWith("data:")) return data;
  const mediaType =
    readString(value.contentType) ??
    readString(value.mediaType) ??
    readString(value.media_type) ??
    readString(value.mime_type) ??
    "application/octet-stream";
  return `data:${mediaType};base64,${data}`;
}

function parseResponsesToolCall(item: JsonObject): LlmToolCall | undefined {
  const name = readString(item.name);
  if (!name) return undefined;
  return {
    id: readString(item.call_id) ?? "",
    type: "function",
    function: {
      name,
      arguments: readString(item.arguments) ?? "",
    },
  };
}

function parseResponsesAnnotations(value: unknown): LlmAnnotation[] {
  const result: LlmAnnotation[] = [];
  for (const rawAnnotation of readArray(value) ?? []) {
    const annotation = asObject(rawAnnotation);
    const type = readString(annotation?.type);
    if (!annotation || !type || !isJsonValue(annotation)) continue;
    result.push({ type, ...annotation });
  }
  return result;
}

async function readWireResponseText(response: WireResponse): Promise<string> {
  const decoder = new TextDecoder();
  let text = "";
  for await (const chunk of response.body) {
    text += decoder.decode(chunk, { stream: true });
  }
  return text + decoder.decode();
}

function assignDefined(
  target: OpenAiResponsesBody,
  key: string,
  value: JsonValue | undefined
): void {
  if (value !== undefined) target[key] = value;
}

function asObject(value: unknown): JsonObject | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as JsonObject)
    : undefined;
}

function isObject(value: unknown): value is JsonObject {
  return asObject(value) !== undefined;
}

function readArray(value: unknown): JsonValue[] | undefined {
  return Array.isArray(value) ? (value as JsonValue[]) : undefined;
}

function readString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function readNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

function isJsonValue(value: unknown): value is JsonValue {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  ) {
    return true;
  }
  if (Array.isArray(value)) return value.every(isJsonValue);
  return (
    typeof value === "object" &&
    value !== null &&
    Object.values(value).every(isJsonValue)
  );
}
