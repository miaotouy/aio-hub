// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type {
  LlmMessage,
  LlmRequestOptions,
  LlmResponse,
} from "../../llm-apis/types";
import type { ToolArguments } from "../runtime/tools";
import type { ToolExecutionResult } from "../tool-calling/types";

type NativeCall = NonNullable<LlmResponse["toolCalls"]>[number];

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

export function nativeToolReplay(
  adapterId: NonNullable<LlmRequestOptions["managedNativeTools"]>,
  response: LlmResponse,
  calls: readonly NativeCall[],
  results: readonly Pick<
    ToolExecutionResult,
    "requestId" | "status" | "result"
  >[]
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
