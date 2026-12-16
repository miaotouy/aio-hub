// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { LlmModelInfo, LlmProfile } from "../types/llm-profiles";
import type { LlmRequestOptions, LlmResponse } from "./types";
import { llmResultErrorMessages } from "./error-diagnostics";

/** A workbench result submitted in a named string field. */
export interface TextResultContract {
  name: string;
  field: string;
  description: string;
  allowEmpty?: boolean;
  /** Summary requests can reuse the frozen chat prefix and append submission rules. */
  preserveMessagePrefix?: boolean;
  /** Reuse a declared function without changing tools, tool choice or response format. */
  existingTool?: string;
  /** Keep the provider's original output format; use an appended JSON instruction. */
  preserveResponseFormat?: boolean;
  /** Decode only on completion, with recovery if the expected result format is missing. */
  recoverText?: (response: LlmResponse) => string | undefined;
}

/** A structured workbench result; the consumer validates its domain values. */
export interface JsonResultContract {
  name: string;
  description: string;
  schema: Record<string, unknown>;
}

export function getStructuredOutputMode(options: {
  profileType?: string;
  modelProvider?: string;
  modelId: string;
  capabilities?: LlmModelInfo["capabilities"];
}): "json_schema" | "json_object" | null {
  const profile = options.profileType?.toLowerCase();
  const model = options.modelId.toLowerCase();
  if (
    ["gemini", "vertexai", "openai-responses", "azure"].includes(
      profile ?? ""
    ) ||
    (profile === "openai" &&
      (options.modelProvider?.toLowerCase() === "openai" ||
        model.startsWith("gpt-") ||
        model.startsWith("o")))
  )
    return "json_schema";
  return options.capabilities?.jsonOutput ? "json_object" : null;
}

function invalidResult(
  code: keyof typeof llmResultErrorMessages = "LLM_RESULT_INVALID"
): Error {
  return Object.assign(new Error(llmResultErrorMessages[code]), { code });
}

/** Extract a result field without rewriting any of its source text. */
export function parseTextResult(
  raw: string,
  contract: TextResultContract
): string {
  if (!raw.trim()) throw invalidResult("LLM_RESULT_EMPTY");
  let result: unknown;
  try {
    result = JSON.parse(
      raw.trim().replace(/^```(?:json)?\s*\n?([\s\S]*?)\n?```$/i, "$1")
    );
  } catch {
    throw invalidResult();
  }
  if (
    !result ||
    typeof result !== "object" ||
    Array.isArray(result) ||
    Object.keys(result).length !== 1 ||
    typeof (result as Record<string, unknown>)[contract.field] !== "string"
  )
    throw invalidResult();
  const text = (result as Record<string, string>)[contract.field];
  if (!contract.allowEmpty && !text.trim())
    throw invalidResult("LLM_RESULT_EMPTY");
  return text;
}

/** Decode the selected JSON string as it arrives, including split escapes. */
function createTextStream(field: string) {
  let prefix = "";
  let started = false;
  let ended = false;
  let escape = "";
  let highSurrogate = "";
  let value = "";
  const opening = new RegExp(
    `^\\s*(?:\x60\x60\x60(?:json)?\\s*)?\\{\\s*${JSON.stringify(field)}\\s*:\\s*"`,
    "i"
  );
  const escapes: Record<string, string> = {
    '"': '"',
    "\\": "\\",
    "/": "/",
    b: "\b",
    f: "\f",
    n: "\n",
    r: "\r",
    t: "\t",
  };
  return {
    get value() {
      return value;
    },
    push(chunk: string): string {
      if (ended) return "";
      if (!started) {
        prefix += chunk;
        const match = opening.exec(prefix);
        if (!match) return "";
        chunk = prefix.slice(match.index + match[0].length);
        prefix = "";
        started = true;
      }
      let decoded = "";
      for (const char of chunk) {
        if (escape) {
          escape += char;
          if (escape === "\\u") continue;
          if (escape.startsWith("\\u")) {
            if (!/^\\u[\da-f]{0,4}$/i.test(escape)) throw invalidResult();
            if (escape.length < 6) continue;
            decoded += String.fromCharCode(parseInt(escape.slice(2), 16));
          } else {
            if (!(char in escapes)) throw invalidResult();
            decoded += escapes[char];
          }
          escape = "";
        } else if (char === "\\") escape = "\\";
        else if (char === '"') {
          ended = true;
          break;
        } else decoded += char;
      }
      decoded = highSurrogate + decoded;
      highSurrogate = /[\uD800-\uDBFF]$/.test(decoded) ? decoded.slice(-1) : "";
      if (highSurrogate) decoded = decoded.slice(0, -1);
      value += decoded;
      return decoded;
    },
  };
}

/** Apply only after physical routing so each channel member uses its own capabilities. */
export function prepareResultContract(
  options: LlmRequestOptions,
  profile: Pick<LlmProfile, "type" | "toolHandling">,
  model: LlmModelInfo
): {
  request: LlmRequestOptions;
  complete(response: LlmResponse): LlmResponse;
} {
  const textContract = options.textResult;
  const contract = textContract ?? options.jsonResult!;
  if (
    (!textContract && !options.jsonResult) ||
    (textContract && options.jsonResult) ||
    (options.jsonResult && options.stream) ||
    !/^[a-z][a-z0-9_]{0,47}$/.test(contract.name) ||
    (textContract && !/^[a-z][a-z0-9_]{0,47}$/.test(textContract.field)) ||
    typeof contract.description !== "string" ||
    !contract.description.trim()
  )
    throw invalidResult("LLM_RESULT_CONFIGURATION");
  const { name, description } = contract;
  const field = textContract?.field ?? "";
  const schema = textContract
    ? {
        type: "object",
        additionalProperties: false,
        properties: { [field]: { type: "string", description } },
        required: [field],
      }
    : options.jsonResult!.schema;
  const toolName = textContract?.existingTool ?? `submit_${name}`;
  const existingTool = textContract?.existingTool;
  if (
    existingTool &&
    !options.tools?.some((tool) => tool.function.name === existingTool)
  )
    throw invalidResult("LLM_RESULT_CONFIGURATION");
  // Forcing a submission function on the first turn would prevent native video reads.
  const needsVideoRead =
    profile.type === "openai-responses" &&
    options.messages?.some(
      (message) =>
        Array.isArray(message.content) &&
        message.content.some((part) => part.type === "video")
    );
  const useTool =
    !!existingTool ||
    // Google function arguments are aggregated as objects; text JSON keeps
    // incremental output on Gemini and Vertex until string deltas are available.
    (!needsVideoRead &&
      !textContract?.preserveResponseFormat &&
      (!options.stream || !["gemini", "vertexai"].includes(profile.type)) &&
      model.capabilities?.toolUse === true &&
      !options.tools?.length &&
      !options.thinkingEnabled &&
      !options.thinkingBudget &&
      profile.toolHandling?.callConsumer !== "upstream");
  const mode = getStructuredOutputMode({
    profileType: profile.type,
    modelProvider: model.provider,
    modelId: model.id,
    capabilities: model.capabilities,
  });
  const instruction = useTool
    ? `提交结果时调用 ${toolName}，提交${description}。${textContract ? `正文写入 ${field} 字段。` : ""}其他发言不会作为结果。`
    : textContract
      ? `结果格式：返回 JSON 对象 ${JSON.stringify({ [field]: "..." })}，将${description}写入 ${field} 字符串。保留结果正文中的换行、Markdown 和代码；使用 JSON 字符串转义。对象仅包含此字段。`
      : `结果格式：返回符合此 JSON Schema 的 JSON 对象，提交${description}。JSON Schema：${JSON.stringify(schema)}。`;
  const submissionInstruction = `应用结果提交协议：任务中的纯文本或数组等输出要求用于约束结果字段内的内容，外层采用本协议。${instruction}`;
  const messages = [...(options.messages ?? [])];
  let systemIndex = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "system") {
      systemIndex = i;
      break;
    }
  }
  if (textContract?.preserveMessagePrefix) {
    messages.push({ role: "user", content: submissionInstruction });
  } else if (systemIndex >= 0) {
    const message = messages[systemIndex];
    messages[systemIndex] = {
      ...message,
      content:
        typeof message.content === "string"
          ? `${message.content}\n\n${submissionInstruction}`
          : [...message.content, { type: "text", text: submissionInstruction }],
    };
  } else messages.unshift({ role: "system", content: submissionInstruction });
  const stream = createTextStream(field);
  const frames = createTextStream(field);
  const decodeIncrementally = !textContract?.recoverText;
  let toolIndex: number | undefined;
  let streamedToolName = "";
  let pendingArguments = "";
  const request: LlmRequestOptions = {
    ...options,
    textResult: undefined,
    jsonResult: undefined,
    messages,
    // Result consumers use text callbacks. Provider parts would expose the JSON envelope.
    onMessagePart: undefined,
    onStream: options.onStream
      ? (chunk) => {
          if (decodeIncrementally && !useTool && textContract) {
            const text = stream.push(chunk);
            if (text) options.onStream!(text);
          }
        }
      : undefined,
    onResponseChunk:
      options.onResponseChunk ||
      (decodeIncrementally && useTool && options.onStream)
        ? (chunk) => {
            let content = "";
            if (decodeIncrementally && textContract && useTool) {
              for (const delta of chunk.toolCallDeltas ?? []) {
                if (toolIndex !== undefined && toolIndex !== delta.index)
                  throw invalidResult();
                toolIndex = delta.index;
                streamedToolName += delta.name ?? "";
                if (!toolName.startsWith(streamedToolName))
                  throw invalidResult();
                pendingArguments += delta.arguments ?? "";
                if (streamedToolName !== toolName) continue;
                if (options.onStream) {
                  const text = stream.push(pendingArguments);
                  if (text) options.onStream(text);
                }
                if (options.onResponseChunk)
                  content += frames.push(pendingArguments);
                pendingArguments = "";
              }
            } else if (decodeIncrementally && textContract && chunk.content) {
              content = frames.push(chunk.content);
            }
            options.onResponseChunk?.({
              ...chunk,
              content: content || undefined,
              toolCallDeltas: undefined,
              partEvents: undefined,
            });
          }
        : undefined,
  };
  // Existing functions are consumed by complete() without rewriting the cached declarations.
  if (useTool && !existingTool) {
    request.tools = [
      {
        type: "function",
        function: {
          name: toolName,
          description: `提交${description}`,
          parameters: schema,
        },
      },
    ];
    request.toolChoice = { type: "function", function: { name: toolName } };
    request.parallelToolCalls = false;
    request.responseFormat = undefined;
  } else if (!useTool && !textContract?.preserveResponseFormat) {
    request.responseFormat =
      mode === "json_schema"
        ? { type: "json_schema", json_schema: { name, strict: true, schema } }
        : mode === "json_object"
          ? { type: "json_object" }
          : undefined;
  }
  return {
    request,
    complete(response) {
      options.signal?.throwIfAborted();
      if (response.refusal) throw invalidResult("LLM_RESULT_REFUSED");
      if (["length", "max_tokens"].includes(response.finishReason ?? ""))
        throw invalidResult("LLM_RESULT_TRUNCATED");
      if (response.finishReason === "content_filter")
        throw invalidResult("LLM_RESULT_FILTERED");
      if (response.finishReason === "incomplete")
        throw invalidResult("LLM_RESULT_INCOMPLETE");
      const calls = response.toolCalls ?? [];
      if (
        calls.length &&
        (!useTool || calls.length !== 1 || calls[0].function.name !== toolName)
      )
        throw invalidResult();
      const raw = useTool
        ? (calls[0]?.function.arguments ?? "")
        : response.content;
      const missingResultCode =
        useTool && !calls.length && response.content.trim()
          ? "LLM_RESULT_INVALID"
          : "LLM_RESULT_EMPTY";
      let text: string;
      if (textContract) {
        try {
          if (!raw.trim()) throw invalidResult(missingResultCode);
          text = parseTextResult(raw, textContract);
        } catch (error) {
          const recovered = textContract.recoverText?.(response);
          if (!recovered) throw error;
          text = recovered;
        }
      } else {
        if (!raw.trim()) throw invalidResult(missingResultCode);
        try {
          const value: unknown = JSON.parse(
            raw.trim().replace(/^```(?:json)?\s*\n?([\s\S]*?)\n?```$/i, "$1")
          );
          if (!value || typeof value !== "object" || Array.isArray(value))
            throw invalidResult();
          text = JSON.stringify(value);
        } catch {
          throw invalidResult();
        }
      }
      if (
        (options.onStream && !text.startsWith(stream.value)) ||
        (options.onResponseChunk && !text.startsWith(frames.value))
      )
        throw invalidResult("LLM_RESULT_INCONSISTENT");
      if (options.onStream) {
        const tail = text.slice(stream.value.length);
        if (tail) options.onStream(tail);
      }
      if (options.onResponseChunk) {
        const tail = text.slice(frames.value.length);
        if (tail) options.onResponseChunk({ content: tail });
      }
      return {
        ...response,
        content: text,
        parts: undefined,
        toolCalls: undefined,
        finishReason: useTool ? "stop" : response.finishReason,
      };
    },
  };
}
