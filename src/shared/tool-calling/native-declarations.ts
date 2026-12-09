// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { MethodMetadata } from "../../services/types";
import type { LlmRequestOptions } from "../../llm-apis/types";
import type { ToolDefinitionInput } from "./protocol";

export type NativeToolDeclaration = NonNullable<
  LlmRequestOptions["tools"]
>[number];

/** Display identity kept outside the provider-facing declaration JSON. */
export interface NativeToolMethodSource {
  name: string;
  toolId: string;
  toolName: string;
  methodName: string;
}

export function nativeFunctionName(
  toolId: string,
  method: string,
  digest: string
) {
  const readable = `${toolId}__${method}`.replace(/[^a-zA-Z0-9_-]/g, "_");
  return `${readable.slice(0, 51)}_${digest.slice(0, 12)}`;
}

function parameterSchema(parameter: MethodMetadata["parameters"][number]) {
  const { type, description } = parameter;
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

/** Shared by the editor preview and the native request plan. */
export function createNativeToolDeclaration(
  tool: ToolDefinitionInput,
  method: MethodMetadata,
  name: string,
  adapterId?: LlmRequestOptions["managedNativeTools"]
): NativeToolDeclaration {
  const label = `${tool.toolName} / ${method.displayName || method.name}`;
  const required = method.parameters
    .filter((param) => param.required && param.defaultValue === undefined)
    .map((param) => param.name);
  return {
    type: "function",
    function: {
      name,
      ...(adapterId === "openai-responses" ? { strict: false } : {}),
      description: [
        ...new Set(
          [label, tool.toolDescription, method.description].filter(Boolean)
        ),
        ...(method.example ? [`调用示例：\n${method.example}`] : []),
      ].join("\n\n"),
      parameters: {
        type: "object",
        properties: Object.fromEntries(
          method.parameters.map((param) => [param.name, parameterSchema(param)])
        ),
        ...(required.length ? { required } : {}),
        additionalProperties: false,
      },
    },
  };
}
