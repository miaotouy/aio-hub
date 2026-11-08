// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ContextProcessorDescriptor } from "../../tools/llm-chat/types/pipeline";
import { getBuiltinContextProcessorCatalogue } from "../../tools/llm-chat/core/pipeline/processor-catalogue";
export interface PluginChatProcessorRegistration {
  token: string;
  descriptor: ContextProcessorDescriptor;
}
/** Keep executable functions in the owning plugin process. IDs remain stable for saved ordering. */
export function pluginChatDescriptor(value: any): ContextProcessorDescriptor {
  if (
    !value ||
    typeof value.id !== "string" ||
    !value.id ||
    value.id.length > 160 ||
    /[\x00-\x1f]/.test(value.id) ||
    getBuiltinContextProcessorCatalogue().some((p) => p.id === value.id) ||
    value.isCore === true ||
    typeof value.name !== "string" ||
    !value.name ||
    value.name.length > 256 ||
    typeof value.description !== "string" ||
    value.description.length > 4096 ||
    (value.priority !== undefined &&
      (typeof value.priority !== "number" || !Number.isFinite(value.priority)))
  )
    throw new Error("插件上下文处理器声明无效");
  const result: ContextProcessorDescriptor = {
    id: value.id,
    name: value.name,
    description: value.description,
    priority: value.priority ?? 1000,
    defaultEnabled: value.defaultEnabled !== false,
    ...(typeof value.icon === "string" ? { icon: value.icon } : {}),
    ...(typeof value.configComponent === "string"
      ? { configComponent: value.configComponent }
      : {}),
  };
  // Config fields cross the same JSON contract as the public catalogue.
  if (value.configFields !== undefined) {
    if (
      !Array.isArray(value.configFields) ||
      value.configFields.length > 64 ||
      value.configFields.some(
        (f: any) =>
          !f ||
          typeof f.key !== "string" ||
          typeof f.label !== "string" ||
          (f.type !== undefined &&
            !["text", "number", "boolean", "select"].includes(f.type))
      )
    )
      throw new Error("插件处理器配置字段无效");
    result.configFields = structuredClone(value.configFields);
  }
  return result;
}
