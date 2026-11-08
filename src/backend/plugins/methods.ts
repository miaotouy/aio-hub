// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolMethodDescriptor } from "../../shared/runtime/tools";
import { assertArguments } from "../tools/types";
import { pluginError } from "./catalog";
const reserved = new Set(["__proto__", "prototype", "constructor", "then"]);
/** Publish only explicit, bounded method metadata across the plugin boundary. */
export function pluginMethods(
  value: unknown,
  javascript = false
): ToolMethodDescriptor[] {
  if (!Array.isArray(value) || value.length > 512)
    pluginError("PLUGIN_METADATA_INVALID", "插件方法目录无效，请检查方法声明");
  const names = new Set<string>();
  return value.map((raw) => {
    assertArguments(raw);
    if (
      typeof raw.name !== "string" ||
      !raw.name ||
      reserved.has(raw.name) ||
      (javascript &&
        ["activate", "deactivate", "getMetadata"].includes(raw.name)) ||
      names.has(raw.name) ||
      typeof raw.returnType !== "string" ||
      !Array.isArray(raw.parameters) ||
      raw.parameters.length > 128
    )
      pluginError("PLUGIN_METADATA_INVALID", "插件方法声明无效或重复");
    names.add(raw.name);
    const result: ToolMethodDescriptor = {
      name: raw.name,
      returnType: raw.returnType,
      agentCallable: raw.agentCallable === true,
      distributedExposed: raw.distributedExposed === true,
      parameters: raw.parameters.map((p) => {
        assertArguments(p);
        if (typeof p.name !== "string" || !p.name || typeof p.type !== "string")
          pluginError("PLUGIN_METADATA_INVALID", "插件方法参数声明无效");
        return {
          name: p.name,
          type: p.type,
          required: p.required !== false,
          ...(typeof p.description === "string"
            ? { description: p.description }
            : {}),
          ...(p.defaultValue === undefined
            ? {}
            : { defaultValue: p.defaultValue }),
        };
      }),
    };
    for (const key of ["description", "displayName", "example"] as const)
      if (typeof raw[key] === "string") result[key] = raw[key];
    if (raw.executionMode === "sync" || raw.executionMode === "async")
      result.executionMode = raw.executionMode;
    if (raw.protocolConfig !== undefined) {
      assertArguments(raw.protocolConfig);
      if (typeof raw.protocolConfig.vcpCommand === "string")
        result.protocolConfig = { vcpCommand: raw.protocolConfig.vcpCommand };
    }
    if (raw.asyncConfig !== undefined) {
      assertArguments(raw.asyncConfig);
      result.asyncConfig = {};
      for (const key of ["hasProgress", "cancellable"] as const)
        if (typeof raw.asyncConfig[key] === "boolean")
          result.asyncConfig[key] = raw.asyncConfig[key];
      if (typeof raw.asyncConfig.estimatedDuration === "number")
        result.asyncConfig.estimatedDuration =
          raw.asyncConfig.estimatedDuration;
    }
    return result;
  });
}
