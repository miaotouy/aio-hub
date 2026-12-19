// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolSettingField } from "../runtime/tool-settings";
import type { ToolArguments, ToolParameter } from "../runtime/tools";
import type { VcpBridgeCommand } from "./distributed";
// Preserve existing method names; use identifiers to disambiguate shared commands.
export function bridgeMethodName(
  command: VcpBridgeCommand,
  commands: VcpBridgeCommand[]
) {
  const name = command?.command || command?.commandIdentifier;
  return commands.some(
    (other) =>
      other !== command && (other?.command || other?.commandIdentifier) === name
  )
    ? command?.commandIdentifier || name
    : name;
}
export function isBridgeCommandDisabled(
  disabledIds: string[],
  tool: string,
  command: VcpBridgeCommand,
  method: string
) {
  return [method, command.command, command.invocation?.command].some(
    (name) => name && disabledIds.includes(`${tool}:${name}`)
  );
}
export function normalizeVcpResult(result: any): any {
  if (result == null) return result;

  // 如果结果不是对象，直接返回
  if (typeof result !== "object") return result;

  // 核心逻辑：提取 original_plugin_output
  if (typeof result.original_plugin_output !== "undefined") {
    const mainContent = result.original_plugin_output;

    // 如果主内容是字符串，直接返回（最常见的情况）
    if (typeof mainContent === "string") {
      return mainContent;
    }

    // 如果主内容是对象/数组，返回其 JSON 序列化
    if (typeof mainContent === "object" && mainContent !== null) {
      return JSON.stringify(mainContent, null, 2);
    }

    // 其他类型（number, boolean 等），转为字符串
    return String(mainContent);
  }

  // 没有 original_plugin_output 字段，保持原样
  return result;
}

function isObject(value: unknown): value is ToolArguments {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function hasBridgeParameters(command: VcpBridgeCommand): boolean {
  return (
    Array.isArray(command.parameters) ||
    (isObject(command.parameters) && isObject(command.parameters.properties))
  );
}

/** The model gets the declared schema; execution uses the existing parameter metadata. */
export function readBridgeParameters(
  command: VcpBridgeCommand
): { parameters: ToolParameter[]; schema?: ToolArguments } | undefined {
  const schema = command.parameters;
  if (schema === undefined) return;
  if (Array.isArray(schema)) return { parameters: schema };
  if (!isObject(schema)) throw Error("VCP 命令参数格式无效");

  const { type, properties, required } = schema;
  // Some older manifests provide a field map without declaring an object schema.
  if (properties === undefined) return;
  if (
    (type !== undefined && type !== "object") ||
    !isObject(properties) ||
    (required !== undefined &&
      (!Array.isArray(required) ||
        required.some(
          (name) =>
            typeof name !== "string" ||
            !Object.prototype.hasOwnProperty.call(properties, name)
        )))
  )
    throw Error("VCP 命令参数格式无效");

  const requiredNames = new Set(Array.isArray(required) ? required : []);
  const parameters = Object.entries(properties).map(([name, property]) => {
    if (typeof property === "boolean") {
      return { name, type: "any", required: requiredNames.has(name) };
    }
    if (
      !isObject(property) ||
      (property.description !== undefined &&
        typeof property.description !== "string")
    )
      throw Error("VCP 命令参数格式无效");
    return {
      name,
      // Keep string-to-number conversion for the text protocol.
      type:
        property.type === "integer"
          ? "number"
          : typeof property.type === "string"
            ? property.type
            : "any",
      ...(property.description === undefined
        ? {}
        : { description: property.description }),
      ...(property.default === undefined
        ? {}
        : { defaultValue: property.default }),
      required: requiredNames.has(name),
    };
  });
  return { parameters, schema };
}

/** Project remote data into the shared backend configuration contract. */
export function vcpSettingsFields(
  schema: import("./distributed").VcpBridgeManifest["configSchema"]
): ToolSettingField[] {
  return Object.entries(schema ?? {}).map(([name, field]) => {
    const aliases: Record<string, ToolSettingField["type"]> = {
      string: "string",
      text: "string",
      password: "string",
      number: "number",
      float: "number",
      integer: "integer",
      int: "integer",
      boolean: "boolean",
      bool: "boolean",
      array: "array",
      object: "object",
      json: "json",
    };
    return {
      name,
      type: aliases[field.type] ?? "json",
      ...(field.description === undefined
        ? {}
        : { description: field.description }),
      ...(field.default === undefined ? {} : { defaultValue: field.default }),
      ...(field.secret === undefined && field.type !== "password"
        ? {}
        : { secret: field.type === "password" || field.secret === true }),
    };
  });
}
