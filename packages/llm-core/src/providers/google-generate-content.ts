import { usageReport, mergeTokenUsage } from "../usage";
import { ContinuousResponseParts } from "../stream-parser/continuous-response-parts";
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
import type {
  LlmAnnotation,
  LlmResponse,
  LlmToolCall,
  MediaAssetRef,
  TokenUsage,
} from "../types/response";
import type { WireRequest, WireResponse } from "../types/transport";
import { GeminiFunctionCallStream } from "./gemini-function-call-stream";
import { prepareToolHistory } from "./tool-history";

type JsonObject = Record<string, JsonValue>;
export type GoogleGenerateContentBody = Record<string, WireJsonValue>;

const DEFAULT_SAFETY_SETTINGS: JsonValue[] = [
  { category: "HARM_CATEGORY_HARASSMENT", threshold: "OFF" },
  { category: "HARM_CATEGORY_HATE_SPEECH", threshold: "OFF" },
  { category: "HARM_CATEGORY_SEXUALLY_EXPLICIT", threshold: "OFF" },
  { category: "HARM_CATEGORY_DANGEROUS_CONTENT", threshold: "OFF" },
  { category: "HARM_CATEGORY_CIVIC_INTEGRITY", threshold: "BLOCK_NONE" },
];

export function buildGoogleGenerateContentRequest(
  profile: ProviderProfile,
  request: LlmRequest
): WireRequest {
  return {
    method: "POST",
    url: buildGoogleGenerateContentUrl(profile, request),
    headers: buildGoogleGenerateContentHeaders(profile, request),
    body: {
      kind: "json",
      value: buildGoogleGenerateContentBody(profile, request),
    },
    streaming: request.stream === true,
  };
}

export function buildGoogleGenerateContentUrl(
  profile: ProviderProfile,
  request: LlmRequest
): string {
  const customEndpoint =
    profile.endpoints?.geminiGenerateContent ??
    profile.endpoints?.chatCompletions;
  if (customEndpoint) {
    const endpoint = customEndpoint.split("{model}").join(request.model);
    const url = endpoint.startsWith("http")
      ? endpoint
      : `${ensureTrailingSlash(profile.baseUrl)}${endpoint.replace(/^\//, "")}`;
    return appendGoogleQuery(url, profile, request);
  }

  const action = request.stream ? "streamGenerateContent" : "generateContent";
  const style = readString(profile.options?.apiStyle) ?? "developer";
  let url: string;

  if (style === "vertex") {
    const host = ensureTrailingSlash(profile.baseUrl);
    const versionedHost = /\/v1(?:\/|$)/.test(host) ? host : `${host}v1/`;
    const projectId = readString(profile.options?.projectId);
    const location = readString(profile.options?.location) ?? "us-central1";
    const hasResourcePrefix = /\/projects\/[^/]+\/locations\/[^/]+\/?$/.test(
      versionedHost
    );
    const resourcePrefix =
      !hasResourcePrefix && projectId
        ? `projects/${encodeURIComponent(projectId)}/locations/${encodeURIComponent(location)}/`
        : "";
    url = `${versionedHost}${resourcePrefix}publishers/google/models/${encodeURIComponent(request.model)}:${action}`;
  } else {
    const host = ensureTrailingSlash(profile.baseUrl);
    const versionedHost = /\/v1(?:beta)?\/?$/.test(host)
      ? host
      : `${host}v1beta/`;
    url = `${versionedHost}models/${encodeURIComponent(request.model)}:${action}`;
  }

  return appendGoogleQuery(url, profile, request);
}

function appendGoogleQuery(
  url: string,
  profile: ProviderProfile,
  request: LlmRequest
): string {
  if (readString(profile.options?.apiStyle) === "vertex") return url;
  const separator = url.includes("?") ? "&" : "?";
  const query: string[] = [];
  if (profile.apiKey) query.push(`key=${encodeURIComponent(profile.apiKey)}`);
  if (request.stream) query.push("alt=sse");
  return query.length ? `${url}${separator}${query.join("&")}` : url;
}

function buildGoogleGenerateContentHeaders(
  profile: ProviderProfile,
  request: LlmRequest
): Record<string, string> {
  const vertex = readString(profile.options?.apiStyle) === "vertex";
  return {
    "Content-Type": "application/json",
    ...(vertex && profile.apiKey
      ? { Authorization: `Bearer ${profile.apiKey}` }
      : {}),
    ...(!vertex && profile.apiKey ? { "x-goog-api-key": profile.apiKey } : {}),
    ...(request.requestId ? { "X-Request-ID": request.requestId } : {}),
    ...profile.headers,
  };
}

export function buildGoogleGenerateContentBody(
  profile: ProviderProfile,
  request: LlmRequest
): GoogleGenerateContentBody {
  const body: GoogleGenerateContentBody = {
    contents: prepareToolHistory("google-generate-content", request.messages)
      .filter(
        (message) => message.role !== "system" && message.role !== "developer"
      )
      .flatMap(buildGoogleContents),
    generationConfig: buildGenerationConfig(request),
  };

  const system = request.messages
    .filter(
      (message) => message.role === "system" || message.role === "developer"
    )
    .map(messageToSystemText)
    .filter(Boolean)
    .join("\n\n");
  if (system) body.systemInstruction = { parts: [{ text: system }] };

  const tools = buildGoogleTools(request);
  if (tools) body.tools = tools;
  const toolConfig = buildGoogleToolConfig(request.toolChoice);
  if (toolConfig) body.toolConfig = toolConfig;
  if (
    request.stream &&
    request.tools?.length &&
    request.googleStreamFunctionCallArguments
  ) {
    body.toolConfig = {
      functionCallingConfig: {
        ...asObject(asObject(toolConfig)?.functionCallingConfig),
        streamFunctionCallArguments: true,
      },
    };
  }

  const customSafety = readArray(request.safetySettings);
  if (customSafety?.length) {
    body.safetySettings = mergeSafetySettings(customSafety);
  } else if (readString(profile.options?.apiStyle) !== "vertex") {
    body.safetySettings = DEFAULT_SAFETY_SETTINGS;
  }
  if (request.cachedContent) body.cachedContent = request.cachedContent;

  Object.assign(body, request.extraBody, request.extensions);
  return body;
}

function buildGoogleContents(message: LlmMessage): WireJsonValue[] {
  const replayParts = readArray(message.metadata?.geminiReplayParts);
  const parts = replayParts?.length
    ? replayParts
    : typeof message.content === "string"
      ? message.content
        ? [{ text: message.content }]
        : []
      : message.content.flatMap(buildGooglePart);
  return message.role === "assistant" && !parts.length
    ? []
    : [{ role: message.role === "assistant" ? "model" : "user", parts }];
}

function buildGooglePart(content: LlmMessageContent): WireJsonValue[] {
  switch (content.type) {
    case "reasoning":
      // Thoughts that require replay are supplied by the native signed parts.
      return [];
    case "text":
      return content.text ? [{ text: content.text }] : [];
    case "image":
    case "audio":
    case "document":
      return [buildMediaPart(content.source, content.mediaType)];
    case "video": {
      const part =
        asObject(buildMediaPart(content.source, content.mediaType)) ?? {};
      if (content.metadata !== undefined) part.videoMetadata = content.metadata;
      return [part];
    }
    case "tool_use":
      return [
        {
          functionCall: {
            ...(content.id ? { id: content.id } : {}),
            name: content.name,
            args: content.input,
          },
        },
      ];
    case "tool_result":
      return [
        {
          functionResponse: {
            ...(content.toolUseId ? { id: content.toolUseId } : {}),
            // Legacy callers may omit the name; retain the old fallback while
            // preserving the canonical function name whenever it is available.
            name: content.name ?? content.toolUseId,
            response: {
              result:
                typeof content.content === "string"
                  ? content.content
                  : JSON.stringify(content.content),
              ...(content.isError ? { isError: true } : {}),
            },
          },
        },
      ];
  }
}

function buildMediaPart(source: JsonValue, mediaType?: string): JsonObject {
  if (typeof source === "string") {
    const dataUrl = parseDataUrl(source);
    return dataUrl
      ? { inlineData: { mimeType: dataUrl.contentType, data: dataUrl.data } }
      : { fileData: { mimeType: inferMimeType(source), fileUri: source } };
  }

  const sourceObject = asObject(source);
  if (sourceObject?.kind === "managed-asset-ref") {
    return {
      inlineData: {
        mimeType: mediaType ?? "application/octet-stream",
        data: sourceObject,
      },
    };
  }
  const type = readString(sourceObject?.type);
  const contentType =
    readString(sourceObject?.media_type) ??
    readString(sourceObject?.mimeType) ??
    readString(sourceObject?.contentType) ??
    mediaType ??
    "application/octet-stream";
  const data = readString(sourceObject?.data);
  const uri =
    readString(sourceObject?.uri) ?? readString(sourceObject?.fileUri);
  if (type === "base64" || data) {
    const url = data && parseDataUrl(data);
    return {
      inlineData: url
        ? { mimeType: url.contentType, data: url.data }
        : { mimeType: contentType, data: data ?? "" },
    };
  }
  if (type === "uri" || uri) {
    return { fileData: { mimeType: contentType, fileUri: uri ?? "" } };
  }
  return { inlineData: { mimeType: contentType, data: "" } };
}

function buildGenerationConfig(request: LlmRequest): JsonObject {
  const config: JsonObject = {};
  assignDefined(
    config,
    "maxOutputTokens",
    request.maxCompletionTokens ?? request.maxTokens
  );
  assignDefined(config, "temperature", request.temperature);
  assignDefined(config, "topP", request.topP);
  assignDefined(config, "topK", request.topK);
  assignDefined(config, "presencePenalty", request.presencePenalty);
  assignDefined(config, "frequencyPenalty", request.frequencyPenalty);
  assignDefined(config, "seed", request.seed);
  if (request.stop) {
    config.stopSequences = Array.isArray(request.stop)
      ? request.stop
      : [request.stop];
  }

  const responseFormat = asObject(request.responseFormat);
  if (responseFormat?.type === "json_object") {
    config.responseMimeType = "application/json";
  } else if (responseFormat?.type === "json_schema") {
    const schemaContainer = asObject(responseFormat.json_schema);
    if (schemaContainer?.schema !== undefined) {
      config.responseMimeType = "application/json";
      config.responseSchema = convertGoogleSchema(schemaContainer.schema);
    }
  }
  if (request.logprobs) {
    config.responseLogprobs = true;
    assignDefined(config, "logprobs", request.topLogprobs);
  }

  const shouldIncludeThoughts =
    request.includeThoughts === true || request.thinkingEnabled === true;
  if (
    request.thinkingEnabled === false ||
    shouldIncludeThoughts ||
    request.thinkingBudget !== undefined ||
    request.thinkingLevel !== undefined ||
    request.reasoningEffort !== undefined
  ) {
    const thinkingConfig: JsonObject = {};
    if (shouldIncludeThoughts) thinkingConfig.includeThoughts = true;
    const level = (
      request.thinkingLevel ?? request.reasoningEffort
    )?.toLowerCase();
    if (request.thinkingEnabled === false) {
      thinkingConfig.thinkingBudget = 0;
    } else if (/gemini-[34](?:\.\d+)?(?:-|$)/i.test(request.model) && level) {
      thinkingConfig.thinkingLevel = normalizeThinkingLevel(level);
    } else if (request.thinkingBudget !== undefined) {
      thinkingConfig.thinkingBudget = request.thinkingBudget;
    } else if (level) {
      thinkingConfig.thinkingBudget =
        level === "high" || level === "max" ? -1 : 1024;
    }
    config.thinkingConfig = thinkingConfig;
  }

  if (request.speechConfig !== undefined)
    config.speechConfig = request.speechConfig;
  if (request.responseModalities)
    config.responseModalities = request.responseModalities;
  if (request.mediaResolution) config.mediaResolution = request.mediaResolution;
  if (request.enableEnhancedCivicAnswers !== undefined) {
    config.enableEnhancedCivicAnswers = request.enableEnhancedCivicAnswers;
  }
  return config;
}

function buildGoogleTools(request: LlmRequest): JsonValue[] | undefined {
  const tools: JsonValue[] = [];
  if (request.tools?.length) {
    tools.push({
      functionDeclarations: request.tools.map((tool) => ({
        name: tool.function.name,
        ...(tool.function.description
          ? { description: tool.function.description }
          : {}),
        ...(request.googleToolJsonSchema
          ? { parametersJsonSchema: tool.function.parameters }
          : { parameters: tool.function.parameters }),
      })),
    });
  }
  if (request.enableCodeExecution) tools.push({ codeExecution: {} });
  if (request.webSearchEnabled) tools.push({ googleSearch: {} });
  return tools.length ? tools : undefined;
}

function buildGoogleToolConfig(
  choice: LlmToolChoice | undefined
): JsonValue | undefined {
  if (!choice) return undefined;
  if (choice === "auto") return { functionCallingConfig: { mode: "AUTO" } };
  if (choice === "none") return { functionCallingConfig: { mode: "NONE" } };
  if (choice === "required") return { functionCallingConfig: { mode: "ANY" } };
  return {
    functionCallingConfig: {
      mode: "ANY",
      allowedFunctionNames: [choice.function.name],
    },
  };
}

function mergeSafetySettings(custom: JsonValue[]): JsonValue[] {
  const settings = new Map<string, JsonValue>();
  for (const item of DEFAULT_SAFETY_SETTINGS) {
    const object = asObject(item);
    const category = readString(object?.category);
    if (category) settings.set(category, item);
  }
  for (const item of custom) {
    const object = asObject(item);
    const category = readString(object?.category);
    if (category) settings.set(category, item);
  }
  return [...settings.values()];
}

export async function parseGoogleGenerateContentResponse(
  response: WireResponse
): Promise<LlmResponse> {
  const text = await readWireResponseText(response);
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error("Google GenerateContent response is not valid JSON");
  }
  return parseGoogleGenerateContentResponseValue(value);
}

export function parseGoogleGenerateContentResponseValue(
  value: unknown
): LlmResponse {
  const root = asObject(value);
  if (!root)
    throw new Error("Google GenerateContent response is not a JSON object");
  throwGoogleError(root);
  const candidate = asObject(readArray(root.candidates)?.[0]);
  if (!candidate) {
    throwIfGooglePromptBlocked(root);
    throw new Error("Google GenerateContent response has no candidate");
  }

  const finishReason = readString(candidate.finishReason);
  const parts = googleReplayParts(
    readArray(asObject(candidate.content)?.parts) ?? [],
    finishReason === undefined ||
      finishReason === "FINISH_REASON_UNSPECIFIED" ||
      finishReason === "STOP"
  );
  const ordered = new ContinuousResponseParts();
  const parsed = parseGoogleParts(parts, ordered);
  const visible = ordered.result();
  if (
    !visible.parts.length &&
    !parsed.toolCalls.length &&
    !parsed.images.length &&
    !parsed.audios.length &&
    !parts.some((part) => hasGoogleSignature(asObject(part)))
  ) {
    throw new Error("Google GenerateContent response has no supported content");
  }
  const annotations = parseGroundingAnnotations(candidate.groundingMetadata);
  const metadata = compactMetadata({
    geminiParts: parts.length ? parts : undefined,
    logprobs: parseGoogleLogprobs(candidate.logprobsResult),
  });

  return {
    ...visible,
    finishReason: mapGoogleFinishReason(finishReason),
    ...(parseGoogleUsage(root.usageMetadata)
      ? { usage: parseGoogleUsage(root.usageMetadata) }
      : {}),
    ...(parsed.toolCalls.length ? { toolCalls: parsed.toolCalls } : {}),
    ...(annotations.length ? { annotations } : {}),
    ...(parsed.images.length ? { images: parsed.images } : {}),
    ...(parsed.audios.length ? { audios: parsed.audios } : {}),
    ...(metadata ? { metadata } : {}),
  };
}

function googleReplayParts<T>(parts: T[], includeFunctionCalls: boolean): T[] {
  return parts.filter((value) => {
    const call = asObject(asObject(value)?.functionCall);
    return !call || (includeFunctionCalls && Boolean(readString(call.name)));
  });
}

interface ParsedGoogleParts {
  toolCalls: LlmToolCall[];
  images: MediaAssetRef[];
  audios: MediaAssetRef[];
}

function parseGoogleParts(
  parts: JsonValue[],
  ordered: ContinuousResponseParts,
  events?: LlmStreamEvent[],
  toolCallOffset = 0,
  previewIndexes?: Map<JsonObject, number>
): ParsedGoogleParts {
  const toolCalls: LlmToolCall[] = [];
  const images: MediaAssetRef[] = [];
  const audios: MediaAssetRef[] = [];

  for (const [index, rawPart] of parts.entries()) {
    const part = asObject(rawPart);
    // Only a first, plain text part can continue the preceding event's tail.
    // Within one event, distinct raw parts retain their explicit boundaries.
    const plainText =
      part &&
      typeof part.text === "string" &&
      !hasGoogleSignature(part) &&
      !part.functionCall &&
      !part.functionResponse &&
      !part.inlineData &&
      !part.fileData &&
      !part.executableCode &&
      !part.codeExecutionResult;
    if (index > 0 || !plainText) ordered.end(events);
    if (!part) continue;
    const text = readString(part.text);
    if (text)
      ordered.append(
        part.thought === true ? "reasoning" : "text",
        text,
        events
      );
    const functionCall = asObject(part.functionCall);
    const name = readString(functionCall?.name);
    if (functionCall && name) {
      const id = readString(functionCall.id);
      const previewIndex = previewIndexes?.get(part);
      const toolCall: LlmToolCall = {
        ...(previewIndex !== undefined && { previewIndex }),
        id: id ?? `call_${toolCallOffset + toolCalls.length}`,
        ...(id === undefined ? { syntheticId: true } : {}),
        type: "function",
        function: {
          name,
          arguments: JSON.stringify(functionCall.args ?? {}),
        },
      };
      toolCalls.push(toolCall);
      events?.push({ type: "tool-output" });
    }
    const executableCode = asObject(part.executableCode);
    const code = readString(executableCode?.code);
    if (code) {
      ordered.append(
        "text",
        `\n\`\`\`${(readString(executableCode?.language) ?? "").toLowerCase()}\n${code}\n\`\`\`\n`,
        events
      );
    }
    const executionResult = asObject(part.codeExecutionResult);
    const output = readString(executionResult?.output);
    if (output) ordered.append("text", `\n\`\`\`\n${output}\n\`\`\`\n`, events);

    const inlineData = asObject(part.inlineData);
    const data = readString(inlineData?.data);
    const contentType = readString(inlineData?.mimeType);
    if (data && contentType?.startsWith("image/")) {
      images.push({ kind: "inline-base64", data, contentType });
    } else if (data && contentType?.startsWith("audio/")) {
      audios.push({ kind: "inline-base64", data, contentType });
    }
    if (!plainText) ordered.end(events);
  }
  return { toolCalls, images, audios };
}

function hasGoogleSignature(part: JsonObject | undefined): boolean {
  return Boolean(
    part?.thoughtSignature || part?.thought_signature || part?.signature
  );
}

export function parseGoogleUsage(value: unknown): TokenUsage | undefined {
  const usage = asObject(value);
  if (!usage) return undefined;
  return {
    ...usageReport(usage, "promptTokenCount", "candidatesTokenCount", [
      "totalTokenCount",
      "cachedContentTokenCount",
      "thoughtsTokenCount",
    ]),
    promptTokens: readNumber(usage.promptTokenCount) ?? 0,
    completionTokens: readNumber(usage.candidatesTokenCount) ?? 0,
    totalTokens:
      (readNumber(usage.promptTokenCount) ?? 0) +
      (readNumber(usage.candidatesTokenCount) ?? 0),
    ...(readNumber(usage.cachedContentTokenCount) === undefined
      ? {}
      : {
          promptTokensDetails: {
            cachedTokens: readNumber(usage.cachedContentTokenCount),
          },
        }),
    ...(readNumber(usage.thoughtsTokenCount) === undefined
      ? {}
      : {
          completionTokensDetails: {
            reasoningTokens: readNumber(usage.thoughtsTokenCount),
          },
        }),
  };
}

export class GoogleGenerateContentStreamDecoder implements ProviderStreamDecoder {
  private readonly decoder = new SseDataLineDecoder();
  private readonly ordered = new ContinuousResponseParts();
  private readonly functionCalls = new GeminiFunctionCallStream();
  private previewIndex = 0;
  private previewPath?: string;
  private previewName?: string;
  constructor(private readonly previewTools = false) {}
  private terminalReason: string | undefined;
  private usage: TokenUsage | undefined;
  private readonly toolCalls: LlmToolCall[] = [];
  private readonly replayParts: JsonValue[] = [];
  private annotations: LlmAnnotation[] = [];
  private readonly images: MediaAssetRef[] = [];
  private readonly audios: MediaAssetRef[] = [];
  private completed = false;

  push(chunk: Uint8Array): LlmStreamEvent[] {
    return this.decoder.push(chunk).flatMap((data) => this.consume(data));
  }

  finish(): LlmStreamEvent[] {
    if (this.completed) return [];
    const events = this.decoder.finish().flatMap((data) => this.consume(data));
    this.ordered.end(events);
    this.completed = true;
    if (
      !this.terminalReason ||
      (this.functionCalls.hasPending && this.terminalReason === "STOP")
    ) {
      events.push({ type: "incomplete" });
    } else {
      const toolCalls = this.terminalReason === "STOP" ? this.toolCalls : [];
      for (const toolCall of toolCalls)
        events.push({ type: "tool-call", toolCall });
      events.push(this.complete(toolCalls));
    }
    return events;
  }

  private consume(data: string): LlmStreamEvent[] {
    if (!data || data === "[DONE]") return [];
    let value: unknown;
    try {
      value = JSON.parse(data);
    } catch {
      throw new Error("Google GenerateContent stream event is not valid JSON");
    }
    const root = asObject(value);
    if (!root) return [];
    throwGoogleError(root);
    const events: LlmStreamEvent[] = [];
    const usage = parseGoogleUsage(root.usageMetadata);
    if (usage) {
      this.usage = mergeTokenUsage(this.usage, usage);
      events.push({ type: "usage", usage: this.usage! });
    }
    const candidate = asObject(readArray(root.candidates)?.[0]);
    if (!candidate) {
      throwIfGooglePromptBlocked(root);
      return events;
    }
    const finishReason = readString(candidate.finishReason);
    if (finishReason && finishReason !== "FINISH_REASON_UNSPECIFIED")
      this.terminalReason = finishReason;
    const annotations = parseGroundingAnnotations(candidate.groundingMetadata);
    if (annotations.length) this.annotations = annotations;
    const previewIndexes = this.previewTools
      ? new Map<JsonObject, number>()
      : undefined;
    const parts = (readArray(asObject(candidate.content)?.parts) ?? []).flatMap(
      (value) => {
        const part = asObject(value);
        const call = asObject(part?.functionCall);
        if (!part || !call) return [value];
        const continuing = this.functionCalls.hasPending;
        let fields: JsonObject | undefined;
        let activeField: string | undefined;
        const complete = this.functionCalls.consume(
          part,
          call,
          this.previewTools
            ? (args, key) => {
                // A subsequent part in the same SSE read may extend nested values.
                fields = structuredClone(args);
                activeField = key;
              }
            : undefined
        );
        if (previewIndexes) {
          // Gemini sends typed values at JSON paths rather than JSON substrings.
          let argumentPreview = "";
          for (const value of readArray(call.partialArgs) ?? []) {
            const arg = asObject(value);
            const path = readString(arg?.jsonPath);
            if (path !== this.previewPath)
              argumentPreview += (this.previewPath ? "\n" : "") + path + ": ";
            this.previewPath = path;
            argumentPreview += String(
              arg?.stringValue ??
                arg?.numberValue ??
                arg?.boolValue ??
                (arg && "nullValue" in arg ? "null" : "")
            );
          }
          const name = readString(call.name);
          events.push({
            type: "tool-call-delta",
            delta: {
              index: this.previewIndex,
              id: readString(call.id),
              name: this.previewName ? undefined : name,
              ...(fields && { fields }),
              ...(!complete && activeField !== undefined && { activeField }),
              argumentPreview:
                argumentPreview ||
                (!continuing && call.args ? JSON.stringify(call.args) : ""),
            },
          });
          this.previewName ||= name;
          if (complete) {
            previewIndexes.set(complete, this.previewIndex++);
            this.previewName = undefined;
            this.previewPath = undefined;
          }
        }
        if (complete) return [complete];
        events.push({ type: "tool-output" });
        return [];
      }
    );
    this.replayParts.push(...parts);
    const parsed = parseGoogleParts(
      parts,
      this.ordered,
      events,
      this.toolCalls.length,
      previewIndexes
    );
    this.toolCalls.push(...parsed.toolCalls);
    this.images.push(...parsed.images);
    this.audios.push(...parsed.audios);
    return events;
  }

  private complete(toolCalls: LlmToolCall[]): LlmStreamEvent {
    const replayParts = googleReplayParts(
      this.replayParts,
      this.terminalReason === "STOP"
    );
    return {
      type: "completed",
      response: {
        ...this.ordered.result(),
        finishReason: mapGoogleFinishReason(this.terminalReason),
        ...(this.usage ? { usage: this.usage } : {}),
        ...(toolCalls.length ? { toolCalls } : {}),
        ...(this.annotations.length ? { annotations: this.annotations } : {}),
        ...(this.images.length ? { images: this.images } : {}),
        ...(this.audios.length ? { audios: this.audios } : {}),
        ...(replayParts.length
          ? { metadata: { geminiParts: replayParts } }
          : {}),
      },
    };
  }
}

function parseGroundingAnnotations(value: unknown): LlmAnnotation[] {
  const metadata = asObject(value);
  if (!metadata) return [];
  const chunks = readArray(metadata.groundingChunks) ?? [];
  const supports = readArray(metadata.groundingSupports) ?? [];
  const annotations: LlmAnnotation[] = [];

  if (supports.length) {
    for (const rawSupport of supports) {
      const support = asObject(rawSupport);
      const segment = asObject(support?.segment);
      for (const index of readNumberArray(support?.groundingChunkIndices)) {
        const web = asObject(asObject(chunks[index])?.web);
        const url = readString(web?.uri);
        if (!url) continue;
        annotations.push({
          type: "url_citation",
          url_citation: {
            start_index: readNumber(segment?.startIndex) ?? 0,
            end_index: readNumber(segment?.endIndex) ?? 0,
            url,
            title: readString(web?.title) ?? url,
          },
        });
      }
    }
  } else {
    for (const chunk of chunks) {
      const web = asObject(asObject(chunk)?.web);
      const url = readString(web?.uri);
      if (!url) continue;
      annotations.push({
        type: "url_citation",
        url_citation: {
          start_index: 0,
          end_index: 0,
          url,
          title: readString(web?.title) ?? url,
        },
      });
    }
  }
  return annotations;
}

function parseGoogleLogprobs(value: unknown): JsonValue | undefined {
  const root = asObject(value);
  const topCandidates = readArray(root?.topCandidates);
  if (!topCandidates?.length) return undefined;
  const content: JsonValue[] = [];
  for (const rawTopCandidate of topCandidates) {
    const candidates = readArray(asObject(rawTopCandidate)?.candidates) ?? [];
    const first = asObject(candidates[0]);
    if (!first) continue;
    content.push({
      token: readString(first.token) ?? "",
      logprob: readNumber(first.logProbability) ?? 0,
      bytes: null,
      topLogprobs: candidates.slice(0, 5).map((rawCandidate) => {
        const candidate = asObject(rawCandidate);
        return {
          token: readString(candidate?.token) ?? "",
          logprob: readNumber(candidate?.logProbability) ?? 0,
          bytes: null,
        };
      }),
    });
  }
  return content.length ? { content } : undefined;
}

function mapGoogleFinishReason(reason: string | undefined) {
  if (!reason) return null;
  const map: Record<string, LlmResponse["finishReason"]> = {
    STOP: "stop",
    MAX_TOKENS: "max_tokens",
    SAFETY: "content_filter",
    RECITATION: "content_filter",
    LANGUAGE: "content_filter",
    BLOCKLIST: "content_filter",
    PROHIBITED_CONTENT: "content_filter",
    SPII: "content_filter",
    IMAGE_SAFETY: "content_filter",
    MALFORMED_FUNCTION_CALL: "stop",
    OTHER: "stop",
  };
  return map[reason] ?? "stop";
}

function throwIfGooglePromptBlocked(root: JsonObject): void {
  const reason = readString(asObject(root.promptFeedback)?.blockReason);
  if (reason) throw new Error(`Google GenerateContent blocked: ${reason}`);
}

function throwGoogleError(root: JsonObject): void {
  const error = asObject(root.error);
  if (error) {
    throw new Error(
      `Google GenerateContent Error: ${readString(error.message) ?? JSON.stringify(error)}`
    );
  }
}

function convertGoogleSchema(value: JsonValue): JsonValue {
  if (Array.isArray(value)) return value.map(convertGoogleSchema);
  const object = asObject(value);
  if (!object) return value;
  const result: JsonObject = {};
  for (const [key, item] of Object.entries(object)) {
    if (key === "type" && typeof item === "string") {
      result.type = item.toUpperCase();
    } else if (key === "properties" && asObject(item)) {
      const properties: JsonObject = {};
      for (const [property, schema] of Object.entries(asObject(item)!)) {
        properties[property] = convertGoogleSchema(schema);
      }
      result.properties = properties;
    } else {
      result[key] = convertGoogleSchema(item);
    }
  }
  return result;
}

function messageToSystemText(message: LlmMessage): string {
  if (typeof message.content === "string") return message.content;
  return message.content
    .filter((content) => content.type === "text")
    .map((content) => (content.type === "text" ? content.text : ""))
    .join("");
}

function normalizeThinkingLevel(level: string): string {
  if (["minimal", "low", "medium", "high"].includes(level)) return level;
  return level === "max" ? "high" : "low";
}

function parseDataUrl(value: string) {
  const match = /^data:([^;,]+)(?:;[^,]*)?;base64,(.*)$/is.exec(value);
  return match ? { contentType: match[1], data: match[2] } : undefined;
}

function inferMimeType(value: string): string {
  const lower = value.toLowerCase();
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".pdf")) return "application/pdf";
  if (lower.endsWith(".mp3")) return "audio/mpeg";
  if (lower.endsWith(".mp4")) return "video/mp4";
  return "application/octet-stream";
}

function ensureTrailingSlash(value: string): string {
  return value.endsWith("/") ? value : `${value}/`;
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
  target: JsonObject,
  key: string,
  value: JsonValue | undefined
): void {
  if (value !== undefined) target[key] = value;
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

function readNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

function readNumberArray(value: unknown): number[] {
  return Array.isArray(value)
    ? value.filter(
        (item): item is number =>
          typeof item === "number" && Number.isInteger(item) && item >= 0
      )
    : [];
}

export const googleGenerateContentAdapter: ProviderAdapter = {
  id: "google-generate-content",
  buildRequest: buildGoogleGenerateContentRequest,
  parseResponse: parseGoogleGenerateContentResponse,
  createStreamDecoder: ({ request }) =>
    new GoogleGenerateContentStreamDecoder(request.googleToolJsonSchema),
};
