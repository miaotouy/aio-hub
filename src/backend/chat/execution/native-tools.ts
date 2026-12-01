// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { createHash } from "node:crypto";
import { resolveModelExecution } from "@aiohub/llm-core";
import type {
  LlmMessage,
  LlmRequestOptions,
  LlmResponse,
} from "../../../llm-apis/types";
import { getRequestOperation } from "../../../llm-apis/execution/channelRequestExecutor";
import type { ToolArguments } from "../../../shared/runtime/tools";
import type { ToolDefinitionInput } from "../../../shared/tool-calling/protocol";
import type {
  ParsedToolRequest,
  ToolExecutionResult,
} from "../../../shared/tool-calling/types";
import type { LlmProfile } from "../../../types/llm-profiles";
import type { MethodMetadata } from "../../../services/types";
import { COMPACTION_TOOL_ID, COMPACTION_METHOD } from "./agent-compaction";

type NativeCall = NonNullable<LlmResponse["toolCalls"]>[number];
type NativeDefinitions = NonNullable<LlmRequestOptions["tools"]>;

export interface NativeToolPlan {
  adapterId: NonNullable<LlmRequestOptions["managedNativeTools"]>;
  declarations: NativeDefinitions;
  parseCalls(calls: readonly NativeCall[]): ParsedToolRequest[];
}

/** Bind the loop to the adapter that will encode the declarations and replay. */
export function resolveNativeToolAdapter(
  profile: LlmProfile,
  modelId: string
): NativeToolPlan["adapterId"] | undefined {
  const model = profile.models.find((entry) => entry.id === modelId);
  const operation = getRequestOperation(
    { profileId: profile.id, modelId },
    profile
  );
  if (!model || profile.type === "virtual" || operation !== "chat")
    return undefined;
  const { adapterId } = resolveModelExecution({ profile, model, operation });
  switch (adapterId) {
    case "openai-chat-completions":
    case "openai-responses":
    case "anthropic-messages":
    case "gemini-generate-content":
      return adapterId;
  }
}

function parameterSchema(parameter: MethodMetadata["parameters"][number]) {
  const { type, description } = parameter;
  // The tool catalogue also uses quoted literal unions for named choices.
  const literals = type
    .split("|")
    .map((part) => /^'([^']+)'$/.exec(part.trim())?.[1]);
  if (literals.length > 1 && literals.every((value) => value !== undefined))
    return { type: "string", enum: literals, description };
  return {
    ...(["string", "number", "integer", "boolean", "object", "array"].includes(
      type
    )
      ? { type }
      : {}),
    ...(type === "array" ? { items: {} } : {}),
    ...(description ? { description } : {}),
  };
}

function functionName(toolId: string, method: string): string {
  if (toolId === COMPACTION_TOOL_ID && method === COMPACTION_METHOD)
    return COMPACTION_METHOD;
  const readable = `${toolId}__${method}`.replace(/[^a-zA-Z0-9_-]/g, "_");
  const hash = createHash("sha256")
    .update(JSON.stringify([toolId, method]))
    .digest("hex")
    .slice(0, 12);
  return `${readable.slice(0, 51)}_${hash}`;
}

export function createNativeToolPlan(
  adapterId: NativeToolPlan["adapterId"],
  definitions: ToolDefinitionInput[]
): NativeToolPlan {
  const targets = new Map<
    string,
    { toolId: string; label: string; method: MethodMetadata }
  >();
  const declarations: NativeDefinitions = [];
  for (const tool of definitions) {
    for (const method of tool.methods) {
      const name = functionName(tool.toolId, method.name);
      const label = `${tool.toolName} / ${method.displayName || method.name}`;
      targets.set(name, { toolId: tool.toolId, label, method });
      const required = method.parameters
        .filter((param) => param.required && param.defaultValue === undefined)
        .map((param) => param.name);
      declarations.push({
        type: "function",
        function: {
          name,
          // Responses can normalize absent strict to true, changing optional arguments.
          ...(adapterId === "openai-responses" ? { strict: false } : {}),
          description: [label, method.description || tool.toolDescription]
            .filter(Boolean)
            .join("\n"),
          parameters: {
            type: "object",
            properties: Object.fromEntries(
              method.parameters.map((param) => [
                param.name,
                parameterSchema(param),
              ])
            ),
            ...(required.length ? { required } : {}),
            additionalProperties: false,
          },
        },
      });
    }
  }
  return {
    adapterId,
    declarations,
    parseCalls(calls) {
      const ids = new Set<string>();
      return calls.map((call) => {
        if (!call.id?.trim() || ids.has(call.id))
          throw new Error(
            "模型返回了缺失或重复的工具调用 ID。请重试或更换模型。"
          );
        ids.add(call.id);
        const { name, arguments: rawBlock } = call.function;
        const target = targets.get(name);
        const request: ParsedToolRequest = {
          requestId: call.id,
          toolId: target?.toolId ?? "",
          methodName: target?.method.name ?? "",
          toolName: target?.label ?? name,
          methodDisplayName: target?.method.displayName,
          rawBlock,
          args: {},
        };
        const reject = (reason: string): ParsedToolRequest => ({
          ...request,
          validation: { isValid: false, reason },
        });
        if (!target) return reject("模型请求了本轮未声明的工具方法");
        let args: ToolArguments;
        try {
          const value: unknown = JSON.parse(rawBlock);
          if (!value || typeof value !== "object" || Array.isArray(value))
            return reject("工具参数须为 JSON 对象");
          args = value as ToolArguments;
        } catch {
          return reject("工具参数不是有效的 JSON");
        }
        const allowed = new Set(
          target.method.parameters.map((param) => param.name)
        );
        if (Object.keys(args).some((key) => !allowed.has(key)))
          return reject("工具请求包含未声明的参数");
        request.nativeArgs = args;
        request.args = Object.fromEntries(
          Object.entries(args).map(([key, value]) => [
            key,
            typeof value === "string" ? value : JSON.stringify(value),
          ])
        );
        return request;
      });
    },
  };
}

function toolInput(call: NativeCall): ToolArguments {
  try {
    const input = JSON.parse(call.function.arguments);
    if (input && typeof input === "object" && !Array.isArray(input))
      return input;
  } catch {
    // The tool cycle already records malformed arguments as an error result.
  }
  return {};
}

/** The same paired replay is used in the live loop and from a saved branch. */
export function nativeReplayTokenText(messages: readonly LlmMessage[]): string {
  return messages
    .map((message) => {
      const body =
        typeof message.content === "string"
          ? message.content
          : message.content
              .map((part) => {
                switch (part.type) {
                  case "text":
                  case "reasoning":
                    return part.text;
                  case "tool_use":
                    return (
                      part.toolName +
                      "\n" +
                      (part.rawArguments ?? JSON.stringify(part.toolInput))
                    );
                  case "tool_result":
                    return (
                      (part.toolName ?? "") +
                      "\n" +
                      (typeof part.toolResultContent === "string"
                        ? part.toolResultContent
                        : nativeReplayTokenText([
                            { role: "tool", content: part.toolResultContent },
                          ]))
                    );
                  default:
                    return "";
                }
              })
              .join("\n");
      return body + (message.reasoningContent ?? "");
    })
    .join("\n");
}

export function nativeToolReplay(
  adapterId: NativeToolPlan["adapterId"],
  response: LlmResponse,
  calls: readonly NativeCall[],
  results: readonly ToolExecutionResult[]
): LlmMessage[] {
  const byId = new Map(results.map((result) => [result.requestId, result]));
  const assistant: LlmMessage = {
    role: "assistant",
    content: [
      ...(response.content
        ? [{ type: "text" as const, text: response.content }]
        : []),
      ...calls.map((call) => ({
        type: "tool_use" as const,
        toolUseId: call.syntheticId ? "" : call.id,
        toolName: call.function.name,
        toolInput: toolInput(call),
        rawArguments: call.function.arguments,
      })),
    ],
    reasoningContent: response.reasoningContent,
    reasoningArtifacts: response.reasoningArtifacts,
  };
  const outputs = calls.map((call) => {
    const result = byId.get(call.id);
    if (!result)
      throw new Error("工具执行结果缺失，请检查本次对话的工具状态。");
    return {
      type: "tool_result" as const,
      toolResultId: call.syntheticId ? "" : call.id,
      toolName: call.function.name,
      toolResultContent:
        result.status === "success"
          ? result.result
          : JSON.stringify({ status: result.status, error: result.result }),
      isError: result.status !== "success" || undefined,
    };
  });
  if (
    adapterId === "anthropic-messages" ||
    adapterId === "gemini-generate-content"
  ) {
    return [assistant, { role: "tool", content: outputs }];
  }
  return [
    assistant,
    ...outputs.map((output): LlmMessage => ({
      role: "tool",
      toolCallId: output.toolResultId,
      content: output.toolResultContent,
    })),
  ];
}
