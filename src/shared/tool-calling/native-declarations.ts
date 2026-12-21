// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { MethodMetadata } from "../../services/types";
import type { LlmRequestOptions } from "../../llm-apis/types";
import type { ToolCallConfig } from "../agents/types";
import type { ToolDefinitionInput } from "./protocol";

export type NativeToolDeclaration = NonNullable<
  LlmRequestOptions["tools"]
>[number];

/** Display identity kept outside the provider-facing declaration JSON. */
export interface NativeToolMethodSource {
  name: string;
  toolId: string;
  toolName: string;
  /** Display label used in declaration details. */
  methodName: string;
  /** Registry key for declarations targeting a single method. */
  registeredMethodName?: string;
}

export function nativeMethodSource(
  tool: ToolDefinitionInput,
  method: MethodMetadata,
  name: string
): NativeToolMethodSource {
  return {
    name,
    toolId: tool.toolId,
    toolName: tool.toolName,
    methodName: method.displayName || method.name,
    registeredMethodName: method.name,
  };
}

export function nativeFunctionName(
  toolId: string,
  method: string,
  digest: string
) {
  const readable = `${toolId}__${method}`.replace(/[^a-zA-Z0-9_-]/g, "_");
  return `${readable.slice(0, 51)}_${digest.slice(0, 12)}`;
}

export function isNativeToolMethod(method: MethodMetadata): boolean {
  return method.bridgeNative !== null;
}

type ToolOverride = NonNullable<ToolCallConfig["overrides"]>[string];

export function applyToolMethodOverride<T extends MethodMetadata>(
  method: T,
  override: ToolOverride | undefined,
  toolDescriptionOverride?: string
): T {
  const result = { ...method };
  if (override?.enabled) {
    result.displayName = override.displayName || method.displayName;
    result.description = override.description || method.description;
    result.example = override.example || method.example;
  }
  if (method.bridgeNative) {
    const custom = [
      override?.enabled && override.description !== method.description
        ? override.description
        : undefined,
      toolDescriptionOverride,
    ].find((text) => text?.trim() && !text.includes("<<<[TOOL_REQUEST]>>>"));
    if (custom) {
      result.bridgeNative = { ...method.bridgeNative, description: custom };
    }
  }
  if (result.executionMode === "async") {
    const seconds = result.asyncConfig?.estimatedDuration;
    const duration = seconds ? `，约 ${seconds} 秒` : "";
    result.description =
      `[长任务${duration}] ${result.description || ""}`.trim();
  }
  return result;
}

export function parameterSchema(parameter: MethodMetadata["parameters"][number]) {
  const { type, description, defaultValue } = parameter;
  const details = {
    ...(description ? { description } : {}),
    ...(defaultValue !== undefined ? { default: defaultValue } : {}),
  };
  if (type === "string[]")
    return { type: "array", items: { type: "string" }, ...details };
  const literals = type
    .split("|")
    .map((part) => /^'([^']+)'$/.exec(part.trim())?.[1]);
  if (literals.length > 1 && literals.every((value) => value !== undefined))
    return { type: "string", enum: literals, ...details };
  return {
    ...(["string", "number", "integer", "boolean", "object", "array"].includes(
      type
    )
      ? { type }
      : {}),
    ...(type === "array" ? { items: {} } : {}),
    ...details,
  };
}

/** Shared by the editor preview and the native request plan. */
export function createNativeToolDeclaration(
  tool: ToolDefinitionInput,
  method: MethodMetadata,
  name: string,
  adapterId?: LlmRequestOptions["managedNativeTools"]
): NativeToolDeclaration {
  const displayName = method.displayName || method.name;
  const label = `${tool.toolName} / ${displayName}`;
  const bridge = method.bridgeNative;
  // The whole group travels together. Only the first local function carries its shared instructions.
  const moduleDescription =
    !bridge && tool.methods.find(isNativeToolMethod)?.name === method.name
      ? tool.toolDescription
      : undefined;
  const required = method.parameters
    .filter((param) => param.required && param.defaultValue === undefined)
    .map((param) => param.name);
  return {
    type: "function",
    function: {
      name,
      ...(adapterId === "openai-responses" ? { strict: false } : {}),
      description: bridge
        ? bridge.description?.trim() ||
          (displayName === method.name ? label : `${label} (${method.name})`)
        : [
            ...new Set(
              [label, moduleDescription, method.description].filter(Boolean)
            ),
            ...(method.example ? [`调用示例：\n${method.example}`] : []),
          ].join("\n\n"),
      parameters: bridge?.schema
        ? { ...bridge.schema, type: "object", additionalProperties: false }
        : {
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
  };
}
