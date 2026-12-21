import { usageReport } from "../usage";
import { DEFAULT_MAX_OUTPUT_TOKENS } from "../output-tokens";
import { IndexedResponseParts } from "../stream-parser/indexed-response-parts";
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
} from "../types/request";
import type { LlmResponse, LlmToolCall, TokenUsage } from "../types/response";
import type { WireRequest, WireResponse } from "../types/transport";

import { prepareToolHistory } from "./tool-history";

type JsonObject = Record<string, JsonValue>;
export type AnthropicMessagesBody = Record<string, WireJsonValue>;

const DEFAULT_ANTHROPIC_VERSION = "2023-06-01";
const FILES_API_BETA = "files-api-2025-04-14";
const THINKING_BETA = "thinking-2025-12-05";

function usesAdaptiveThinking(request: LlmRequest): boolean {
  if (request.thinkingConfigType !== undefined)
    return request.thinkingConfigType === "effort";
  return (
    request.reasoningEffort !== undefined ||
    /(?:^|[./])claude-opus-5-5(?:[-@:]|$)/i.test(request.model)
  );
}

export function buildAnthropicMessagesUrl(profile: ProviderProfile): string {
  const customEndpoint = profile.endpoints?.messages;
  if (customEndpoint?.startsWith("http")) return customEndpoint;

  const host = profile.baseUrl.endsWith("/")
    ? profile.baseUrl
    : `${profile.baseUrl}/`;
  if (customEndpoint) {
    return `${host}${customEndpoint.replace(/^\//, "")}`;
  }
  const versionedHost = host.includes("/v1") ? host : `${host}v1/`;
  return `${versionedHost}messages`;
}

export function buildAnthropicMessagesRequest(
  profile: ProviderProfile,
  request: LlmRequest
): WireRequest {
  const betas = new Set<string>([FILES_API_BETA]);
  if (request.thinkingEnabled && !usesAdaptiveThinking(request)) {
    betas.add(THINKING_BETA);
  }
  for (const beta of readStringArray(profile.options?.anthropicBetas)) {
    betas.add(beta);
  }

  return {
    method: "POST",
    url: buildAnthropicMessagesUrl(profile),
    headers: {
      "Content-Type": "application/json",
      ...(profile.apiKey ? { "x-api-key": profile.apiKey } : {}),
      "anthropic-version":
        readString(profile.options?.anthropicVersion) ??
        DEFAULT_ANTHROPIC_VERSION,
      "anthropic-beta": [...betas].join(","),
      ...(request.requestId ? { "X-Request-ID": request.requestId } : {}),
      ...profile.headers,
    },
    body: { kind: "json", value: buildAnthropicMessagesBody(request) },
    streaming: request.stream === true,
  };
}

export function buildAnthropicMessagesBody(
  request: LlmRequest
): AnthropicMessagesBody {
  const isTopLevel = (message: LlmMessage) =>
    (message.role === "system" && !message.turnScopedSystem) ||
    message.role === "developer";
  const system = request.messages
    .filter(isTopLevel)
    .map(messageToSystemText)
    .filter(Boolean)
    .join("\n\n");
  const body: AnthropicMessagesBody = {
    model: request.model,
    messages: prepareToolHistory("anthropic-messages", request.messages)
      .filter((message) => !isTopLevel(message))
      .flatMap(buildAnthropicMessages),
    max_tokens:
      request.maxCompletionTokens ??
      request.maxTokens ??
      DEFAULT_MAX_OUTPUT_TOKENS,
  };

  if (system) body.system = system;
  assignDefined(body, "temperature", request.temperature);
  assignDefined(body, "top_k", request.topK);
  assignDefined(body, "top_p", request.topP);
  const stopSequences = toStopSequences(request.stop);
  if (stopSequences?.length) body.stop_sequences = stopSequences;
  if (request.metadata) body.metadata = request.metadata;

  if (usesAdaptiveThinking(request)) {
    body.thinking = { type: "adaptive" };
    if (request.reasoningEffort !== undefined) {
      body.output_config = { effort: request.reasoningEffort };
    }
    delete body.temperature;
  } else if (request.thinkingEnabled) {
    body.thinking = {
      type: "enabled",
      budget_tokens: request.thinkingBudget ?? 4096,
    };
    delete body.temperature;
  }

  if (request.tools?.length) {
    body.tools = request.tools.map((tool) => ({
      type: "custom",
      name: tool.function.name,
      ...(tool.function.description
        ? { description: tool.function.description }
        : {}),
      input_schema: tool.function.parameters,
    }));
  }
  if (request.webSearchEnabled) {
    const webSearchTool = {
      type: "web_search_20250305",
      name: "web_search",
      max_uses: 5,
    };
    body.tools = Array.isArray(body.tools)
      ? [...body.tools, webSearchTool]
      : [webSearchTool];
  }
  const toolChoice = buildAnthropicToolChoice(
    request.toolChoice ??
      (body.tools && request.parallelToolCalls === false ? "auto" : undefined),
    request.parallelToolCalls
  );
  if (toolChoice) body.tool_choice = toolChoice;

  Object.assign(body, request.extraBody, request.extensions);
  // Thinking models accept client tools, but reject forced tool selection.
  // Normalize the final body so extra parameters follow the same compatibility rule.
  const thinking = asObject(body.thinking);
  const finalToolChoice = asObject(body.tool_choice);
  if (
    (usesAdaptiveThinking(request) ||
      thinking?.type === "enabled" ||
      thinking?.type === "adaptive") &&
    (finalToolChoice?.type === "tool" || finalToolChoice?.type === "any")
  ) {
    const automatic: JsonObject = { ...finalToolChoice, type: "auto" };
    delete automatic.name;
    body.tool_choice = automatic;
  }
  if (usesAdaptiveThinking(request) || request.thinkingEnabled) {
    delete body.temperature;
    delete body.top_p;
    delete body.top_k;
  }
  if (request.stream) body.stream = true;
  return body;
}

export async function parseAnthropicMessagesResponse(
  response: WireResponse
): Promise<LlmResponse> {
  const text = await readWireResponseText(response);
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error("Anthropic Messages response is not valid JSON");
  }
  return parseAnthropicMessagesResponseValue(value);
}

export function parseAnthropicMessagesResponseValue(
  value: unknown
): LlmResponse {
  const root = asObject(value);
  if (!root)
    throw new Error("Anthropic Messages response is not a JSON object");
  if (root.type === "error" || asObject(root.error)) {
    const error = asObject(root.error);
    throw new Error(
      `Anthropic Messages Error: ${readString(error?.message) ?? JSON.stringify(error ?? root)}`
    );
  }

  const ordered = new IndexedResponseParts();
  const toolCalls: LlmToolCall[] = [];
  const rawBlocks = readArray(root.content) ?? [];
  for (const [index, rawBlock] of rawBlocks.entries()) {
    const block = asObject(rawBlock);
    if (!block) continue;
    if (block.type === "text" || block.type === "thinking") {
      const id = anthropicPartId(index);
      ordered.start(id, block.type === "text" ? "text" : "reasoning", [index]);
      ordered.append(
        id,
        readString(block.type === "text" ? block.text : block.thinking) ?? ""
      );
    } else if (block.type === "tool_use") {
      const toolCall = parseAnthropicToolCall(block);
      if (toolCall) toolCalls.push(toolCall);
    }
  }

  return {
    ...ordered.result(),
    finishReason: readString(root.stop_reason) ?? null,
    stopSequence: readNullableString(root.stop_sequence),
    ...(parseAnthropicUsage(root.usage)
      ? { usage: parseAnthropicUsage(root.usage) }
      : {}),
    ...(toolCalls.length ? { toolCalls } : {}),
    metadata: compactMetadata({
      anthropicMessageId: readString(root.id),
      anthropicModel: readString(root.model),
      anthropicReplayBlocks: replayableAnthropicBlocks(rawBlocks),
    }),
  };
}

export function parseAnthropicUsage(value: unknown): TokenUsage | undefined {
  const usage = asObject(value);
  if (!usage) return undefined;
  const inputTokens = readNumber(usage.input_tokens) ?? 0;
  const outputTokens = readNumber(usage.output_tokens) ?? 0;
  const cachedTokens = readNumber(usage.cache_read_input_tokens);
  const cacheWriteTokens = readNumber(usage.cache_creation_input_tokens);
  const creation = asObject(usage.cache_creation);
  const details = Object.fromEntries(
    Object.entries({
      cachedTokens,
      cacheWriteTokens,
      cacheWrite5mTokens: readNumber(creation?.ephemeral_5m_input_tokens),
      cacheWrite1hTokens: readNumber(creation?.ephemeral_1h_input_tokens),
    }).filter(([, value]) => value !== undefined)
  );
  const promptTokens =
    inputTokens + (cachedTokens ?? 0) + (cacheWriteTokens ?? 0);
  return {
    promptTokens,
    completionTokens: outputTokens,
    totalTokens: promptTokens + outputTokens,
    ...(Object.keys(details).length ? { promptTokensDetails: details } : {}),
    ...usageReport(usage, "input_tokens", "output_tokens", [
      "cache_read_input_tokens",
      "cache_creation_input_tokens",
      "cache_creation.ephemeral_5m_input_tokens",
      "cache_creation.ephemeral_1h_input_tokens",
    ]),
  };
}

interface PendingToolCall {
  id: string;
  name: string;
  input: string;
}

export class AnthropicMessagesStreamDecoder implements ProviderStreamDecoder {
  private readonly decoder = new SseDataLineDecoder();
  private readonly pendingTools = new Map<number, PendingToolCall>();
  private readonly toolCalls: LlmToolCall[] = [];
  private readonly ordered = new IndexedResponseParts();
  private readonly blocks = new Map<number, JsonObject>();
  private stopReason: string | null = null;
  private stopSequence: string | null = null;
  private rawUsage: JsonObject | undefined;
  private completed = false;

  constructor(private readonly onUsage?: (usage: TokenUsage) => void) {}

  push(chunk: Uint8Array): LlmStreamEvent[] {
    if (this.completed) return [];
    return this.decodeLines(this.decoder.push(chunk));
  }

  finish(): LlmStreamEvent[] {
    if (this.completed) return [];
    const events = this.decodeLines(this.decoder.finish());
    if (!this.completed) this.endIncomplete(events);
    return events;
  }

  private endIncomplete(events: LlmStreamEvent[]): void {
    this.completed = true;
    this.ordered.endAll(events);
    events.push({ type: "incomplete" });
  }

  private decodeLines(lines: string[]): LlmStreamEvent[] {
    const events: LlmStreamEvent[] = [];
    for (const line of lines) {
      if (!line || line === "[DONE]") continue;

      let value: unknown;
      try {
        value = JSON.parse(line);
      } catch {
        continue;
      }
      const event = asObject(value);
      if (!event) continue;
      const type = readString(event.type);
      if (type === "error") {
        const error = asObject(event.error);
        throw new Error(
          `Anthropic Messages Error: ${readString(error?.message) ?? JSON.stringify(error ?? event)}`
        );
      }

      if (type === "message_start") {
        this.mergeUsage(asObject(event.message)?.usage);
      } else if (type === "content_block_start") {
        events.push(...this.startContentBlock(event));
      } else if (type === "content_block_delta") {
        events.push(...this.applyContentDelta(event));
      } else if (type === "content_block_stop") {
        const index = readNumber(event.index) ?? 0;
        this.ordered.end(anthropicPartId(index), events);
        this.finishToolCall(index);
      } else if (type === "message_delta") {
        const delta = asObject(event.delta);
        if (delta) {
          this.stopReason = readString(delta.stop_reason) ?? this.stopReason;
          if (delta.stop_sequence !== undefined) {
            this.stopSequence = readNullableString(delta.stop_sequence);
          }
        }
        this.mergeUsage(event.usage);
      } else if (type === "message_stop") {
        if (this.pendingTools.size) this.endIncomplete(events);
        else events.push(...this.complete());
        break;
      }
    }
    return events;
  }

  private startContentBlock(event: JsonObject): LlmStreamEvent[] {
    const block = asObject(event.content_block);
    if (!block) return [];
    const index = readNumber(event.index) ?? 0;
    this.blocks.set(index, block);
    if (block.type === "tool_use" || block.type === "server_tool_use") {
      this.pendingTools.set(index, {
        id: readString(block.id) ?? "",
        name: readString(block.name) ?? "",
        input: initialToolInput(block.input),
      });
      const input = asObject(block.input);
      const events: LlmStreamEvent[] =
        readString(block.name) || (input && Object.keys(input).length)
          ? [{ type: "tool-output" }]
          : [];
      if (block.type === "tool_use")
        events.push({
          type: "tool-call-delta",
          delta: {
            index,
            id: readString(block.id),
            name: readString(block.name),
            arguments: initialToolInput(block.input),
          },
        });
      return events;
    }
    const events: LlmStreamEvent[] = [];
    if (block.type === "text" || block.type === "thinking") {
      const id = anthropicPartId(index);
      this.ordered.start(
        id,
        block.type === "text" ? "text" : "reasoning",
        [index],
        events
      );
      this.ordered.append(
        id,
        readString(block.type === "text" ? block.text : block.thinking) ?? "",
        events
      );
    }
    return events;
  }

  private applyContentDelta(event: JsonObject): LlmStreamEvent[] {
    const delta = asObject(event.delta);
    if (!delta) return [];
    const index = readNumber(event.index) ?? 0;
    const type = readString(delta.type);
    if (type === "input_json_delta") {
      const tool = this.pendingTools.get(index);
      const fragment = readString(delta.partial_json);
      if (!tool || !fragment) return [];
      tool.input += fragment;
      return [
        { type: "tool-output" },
        ...(this.blocks.get(index)?.type === "tool_use"
          ? [
              {
                type: "tool-call-delta" as const,
                delta: { index, arguments: fragment },
              },
            ]
          : []),
      ];
    }
    if (
      type !== "text_delta" &&
      type !== "thinking_delta" &&
      type !== "signature_delta"
    )
      return [];
    const textBlock = type === "text_delta";
    const field = textBlock
      ? "text"
      : type === "thinking_delta"
        ? "thinking"
        : "signature";
    const text = readString(delta[field]);
    if (!text) return [];
    const block = this.blocks.get(index) ?? {
      type: textBlock ? "text" : "thinking",
    };
    if (block.type !== (textBlock ? "text" : "thinking")) return [];
    this.blocks.set(index, block);
    block[field] = (readString(block[field]) ?? "") + text;
    const events: LlmStreamEvent[] = [];
    if (field !== "signature") {
      const id = anthropicPartId(index);
      // Some compatible endpoints omit start events.
      this.ordered.start(id, textBlock ? "text" : "reasoning", [index], events);
      this.ordered.append(id, text, events);
    }
    return events;
  }

  private finishToolCall(index: number): void {
    const pending = this.pendingTools.get(index);
    if (!pending) return;
    this.pendingTools.delete(index);
    const block = this.blocks.get(index);
    if (block) {
      try {
        block.input = JSON.parse(pending.input || "{}");
      } catch {
        // Preserve the existing tool-call error path for malformed arguments.
        // Such a block is not a complete native replay candidate.
        delete block.input;
      }
    }
    if (block?.type === "server_tool_use") return;
    this.toolCalls.push({
      previewIndex: index,
      id: pending.id,
      type: "function",
      function: { name: pending.name, arguments: pending.input || "{}" },
    });
  }

  private mergeUsage(value: unknown): void {
    const usage = asObject(value);
    if (!usage) return;
    this.rawUsage = {
      ...this.rawUsage,
      ...usage,
      ...(asObject(usage.cache_creation)
        ? {
            cache_creation: {
              ...asObject(this.rawUsage?.cache_creation),
              ...asObject(usage.cache_creation),
            },
          }
        : {}),
    };
    const reported = parseAnthropicUsage(this.rawUsage);
    if (reported) this.onUsage?.(reported);
  }

  private complete(): LlmStreamEvent[] {
    if (this.completed) return [];
    const events: LlmStreamEvent[] = [];
    this.ordered.endAll(events);
    this.completed = true;
    const rawBlocks = [...this.blocks.entries()]
      .sort(([left], [right]) => left - right)
      .map(([, block]) => block);
    const replayBlocks = replayableAnthropicBlocks(rawBlocks);
    const usage = parseAnthropicUsage(this.rawUsage);
    const toolCalls =
      this.stopReason === "max_tokens" || this.stopReason === "refusal"
        ? []
        : this.toolCalls;
    for (const toolCall of toolCalls)
      events.push({ type: "tool-call", toolCall });
    if (usage) events.push({ type: "usage", usage });
    events.push({
      type: "completed",
      response: {
        ...this.ordered.result(),
        ...(replayBlocks
          ? { metadata: { anthropicReplayBlocks: replayBlocks } }
          : {}),
        finishReason:
          this.stopReason ?? (this.toolCalls.length ? "tool_use" : null),
        stopSequence: this.stopSequence,
        ...(usage ? { usage } : {}),
        ...(toolCalls.length ? { toolCalls } : {}),
      },
    });
    return events;
  }
}

export const anthropicMessagesAdapter: ProviderAdapter = {
  id: "anthropic-messages",
  buildRequest: buildAnthropicMessagesRequest,
  parseResponse: parseAnthropicMessagesResponse,
  createStreamDecoder: (context) =>
    new AnthropicMessagesStreamDecoder(context.onUsage),
};

function anthropicPartId(index: number): string {
  return `anthropic-${index}`;
}

function replayableAnthropicBlocks(
  blocks: JsonValue[]
): JsonValue[] | undefined {
  const nativeBlocks = blocks.map(asObject);
  if (
    nativeBlocks.some(
      (block) =>
        !block ||
        ((block.type === "tool_use" || block.type === "server_tool_use") &&
          block.input === undefined) ||
        (block.type === "thinking" && !readString(block.signature))
    )
  )
    return undefined;
  return nativeBlocks.some(
    (block) =>
      block?.type === "thinking" ||
      block?.type === "redacted_thinking" ||
      block?.type === "tool_use"
  )
    ? blocks
    : undefined;
}

function buildAnthropicMessages(message: LlmMessage): WireJsonValue[] {
  if (message.role === "system" && message.turnScopedSystem)
    return [{ role: "system", content: messageToSystemText(message) }];
  const replay =
    message.role === "assistant"
      ? replayableAnthropicBlocks(
          readArray(message.metadata?.anthropicReplayBlocks) ?? []
        )
      : undefined;
  const canonical = message.content;
  const content =
    replay && matchesAnthropicReplay(message, replay)
      ? replay
      : typeof canonical === "string"
        ? canonical
        : canonical
            .map(buildAnthropicContentBlock)
            .filter((value): value is WireJsonValue => value !== undefined);
  return message.role === "assistant" &&
    (content === "" || (Array.isArray(content) && !content.length))
    ? []
    : [{ role: message.role === "assistant" ? "assistant" : "user", content }];
}

/** An edit or request transform can leave a stale artifact on the message. */
function matchesAnthropicReplay(
  { content, reasoningContent }: LlmMessage,
  replay: JsonValue[]
): boolean {
  const blocks = replay.map(asObject);
  if (reasoningContent !== undefined) {
    const replayReasoning = blocks
      .filter((block) => block?.type === "thinking")
      .map((block) => readString(block?.thinking) ?? "")
      .join("");
    if (reasoningContent !== replayReasoning) return false;
  }
  const calls = blocks.filter((block) => block?.type === "tool_use");
  const replayText = blocks
    .filter((block) => block?.type === "text")
    .map((block) => readString(block?.text) ?? "")
    .join("");
  if (typeof content === "string")
    return content === replayText && calls.length === 0;

  let text = "";
  const remainingCalls = new Map(
    calls.map((block) => [readString(block?.id), block])
  );
  for (const part of content) {
    if (part.type === "text" && !part.cacheControl) text += part.text;
    else if (part.type === "tool_use") {
      const raw = remainingCalls.get(part.id);
      if (
        raw?.name !== part.name ||
        JSON.stringify(raw.input) !== JSON.stringify(part.input)
      )
        return false;
      remainingCalls.delete(part.id);
    } else if (part.type !== "reasoning") return false;
  }
  return remainingCalls.size === 0 && text === replayText;
}

function buildAnthropicContentBlock(
  content: LlmMessageContent
): WireJsonValue | undefined {
  if (content.type === "reasoning") return undefined;
  if (content.type === "text") {
    if (!content.text) return undefined;
    return {
      type: "text",
      text: content.text,
      ...(content.cacheControl ? { cache_control: content.cacheControl } : {}),
    };
  }
  if (content.type === "image") {
    const source = normalizeAnthropicSource(
      content.source,
      content.mediaType ?? "image/png"
    );
    return source
      ? {
          type: "image",
          source,
          ...(content.cacheControl
            ? { cache_control: content.cacheControl }
            : {}),
        }
      : undefined;
  }
  if (content.type === "document") {
    const source = normalizeAnthropicDocumentSource(
      content.source,
      content.mediaType
    );
    return source
      ? {
          type: "document",
          source,
          ...(content.cacheControl
            ? { cache_control: content.cacheControl }
            : {}),
        }
      : undefined;
  }
  if (content.type === "tool_use") {
    return {
      type: "tool_use",
      id: content.id,
      name: content.name,
      input: content.input,
    };
  }
  if (content.type === "tool_result") {
    return {
      type: "tool_result",
      tool_use_id: content.toolUseId,
      content: normalizeToolResultContent(content.content),
      ...(content.isError === undefined ? {} : { is_error: content.isError }),
    };
  }
  if (content.type === "audio" || content.type === "video") {
    // Anthropic Messages has no audio or video content block; emitting an
    // explicit text marker beats silently dropping the part.
    const mediaType = content.mediaType ?? content.type;
    return {
      type: "text",
      text: `[content omitted: ${content.type} input (${mediaType}) is not supported by anthropic-messages]`,
    };
  }
  return undefined;
}

function normalizeToolResultContent(value: string | JsonValue): WireJsonValue {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return value;
  return value.map((item) => {
    const content = asObject(item);
    if (content?.type === "text" && typeof content.text === "string") {
      return { type: "text", text: content.text };
    }
    if (content?.type === "image") {
      const source = normalizeAnthropicSource(content.source, "image/png");
      if (source) return { type: "image", source };
    }
    return item;
  });
}

function normalizeAnthropicSource(
  source: JsonValue,
  fallbackMediaType: string
): WireJsonValue | undefined {
  if (typeof source === "string") {
    if (source.startsWith("data:")) return parseDataUrl(source);
    if (/^https?:\/\//.test(source)) return { type: "url", url: source };
    return { type: "base64", media_type: fallbackMediaType, data: source };
  }
  const value = asObject(source);
  if (!value) return undefined;
  if (value.kind === "managed-asset-ref") {
    return {
      type: "base64",
      media_type: fallbackMediaType,
      data: value,
    };
  }
  const url = readString(value.url);
  if (url) return { type: "url", url };
  const data = readString(value.data) ?? readString(value.base64);
  if (!data) return isJsonValue(value) ? value : undefined;
  if (data.startsWith("data:")) return parseDataUrl(data);
  return {
    type: "base64",
    media_type:
      readString(value.media_type) ??
      readString(value.mimeType) ??
      readString(value.mime_type) ??
      fallbackMediaType,
    data,
  };
}

function normalizeAnthropicDocumentSource(
  source: JsonValue,
  mediaType?: string
): WireJsonValue | undefined {
  const value = asObject(source);
  if (value?.type === "file" && typeof value.file_id === "string") {
    return { type: "file", file_id: value.file_id };
  }
  if (value?.type === "url" && typeof value.url === "string") {
    return { type: "url", url: value.url };
  }
  return normalizeAnthropicSource(source, mediaType ?? "application/pdf");
}

function parseDataUrl(value: string): WireJsonValue | undefined {
  const match = /^data:([^;,]+);base64,(.+)$/s.exec(value);
  return match
    ? { type: "base64", media_type: match[1], data: match[2] }
    : undefined;
}

function buildAnthropicToolChoice(
  choice: LlmToolChoice | undefined,
  parallelToolCalls: boolean | undefined
): WireJsonValue | undefined {
  if (!choice) return undefined;
  if (choice === "none") return { type: "none" };
  const disableParallel = parallelToolCalls === false;
  if (choice === "auto") {
    return { type: "auto", disable_parallel_tool_use: disableParallel };
  }
  if (choice === "required") {
    return { type: "any", disable_parallel_tool_use: disableParallel };
  }
  return {
    type: "tool",
    name: choice.function.name,
    disable_parallel_tool_use: disableParallel,
  };
}

function messageToSystemText(message: LlmMessage): string {
  if (typeof message.content === "string") return message.content;
  return message.content
    .filter((content) => content.type !== "reasoning")
    .map((content) =>
      content.type === "text" ? content.text : JSON.stringify(content)
    )
    .join("");
}

function toStopSequences(value: LlmRequest["stop"]): string[] | undefined {
  if (typeof value === "string") return [value];
  return value;
}

function parseAnthropicToolCall(item: JsonObject): LlmToolCall | undefined {
  const name = readString(item.name);
  if (!name) return undefined;
  return {
    id: readString(item.id) ?? "",
    type: "function",
    function: {
      name,
      arguments: JSON.stringify(item.input ?? {}),
    },
  };
}

function initialToolInput(value: unknown): string {
  const input = asObject(value);
  return input && Object.keys(input).length > 0 ? JSON.stringify(input) : "";
}

function compactMetadata(
  value: Record<string, JsonValue | undefined>
): Record<string, JsonValue> | undefined {
  const result: Record<string, JsonValue> = {};
  for (const [key, item] of Object.entries(value)) {
    if (item !== undefined) result[key] = item;
  }
  return Object.keys(result).length ? result : undefined;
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
  target: AnthropicMessagesBody,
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

function readArray(value: unknown): JsonValue[] | undefined {
  return Array.isArray(value) ? (value as JsonValue[]) : undefined;
}

function readString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function readNullableString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function readStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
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
