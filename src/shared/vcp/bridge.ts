// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolSettingField } from "../runtime/tool-settings";
import type { ToolParameter } from "../runtime/tools";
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

export function parseVcpParameters(cmd: VcpBridgeCommand): ToolParameter[] {
  // 1. 如果有显式的参数定义，优先使用
  if (cmd.parameters && typeof cmd.parameters === "object") {
    // 如果是符合 AIO 格式的数组，直接返回
    if (Array.isArray(cmd.parameters)) {
      return cmd.parameters;
    }
    // 如果是 JSON Schema 格式，尝试简单转换
    if (cmd.parameters.properties) {
      return Object.entries(cmd.parameters.properties).map(([name, value]) => {
        if (!value || typeof value !== "object" || Array.isArray(value))
          throw Error("VCP 参数定义无效");
        const prop = value as Record<string, any>;
        return {
          name,
          type: prop.type === "integer" ? "number" : prop.type || "string",
          ...(prop.description === undefined
            ? {}
            : { description: prop.description }),
          ...(prop.default === undefined ? {} : { defaultValue: prop.default }),
          required:
            Array.isArray(cmd.parameters.required) &&
            cmd.parameters.required.includes(name),
        };
      });
    }
  }

  // 2. 启发式解析：从描述中提取参数
  // 匹配模式：- 参数名 (类型, 必需/可选): 描述
  // 例如：- SearchTopic (字符串, 必需): 检索的目标主题
  const parameters: ToolParameter[] = [];
  const names = new Set<string>();
  const lines = cmd.description.split("\n");
  const paramRegex = /[-*]\s*([a-zA-Z0-9_-]+)\s*\(([^)]+)\):\s*(.*)/;

  for (const line of lines) {
    const match = line.match(paramRegex);
    if (match) {
      const [, name, typeAndRequired, description] = match;
      // Descriptions may repeat parameters for different invocation modes.
      if (names.has(name)) continue;
      names.add(name);
      const isRequired =
        typeAndRequired.includes("必需") ||
        typeAndRequired.includes("必填") ||
        typeAndRequired.includes("required");
      let type = "string";

      if (
        typeAndRequired.includes("布尔") ||
        typeAndRequired.includes("boolean")
      )
        type = "boolean";
      else if (
        typeAndRequired.includes("数字") ||
        typeAndRequired.includes("number") ||
        typeAndRequired.includes("整数")
      )
        type = "number";
      else if (
        typeAndRequired.includes("数组") ||
        typeAndRequired.includes("array")
      )
        type = "array";
      else if (
        typeAndRequired.includes("对象") ||
        typeAndRequired.includes("object")
      )
        type = "object";

      parameters.push({
        name: name.trim(),
        type,
        description: description.trim(),
        required: isRequired,
      });
    }
  }

  return parameters;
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
