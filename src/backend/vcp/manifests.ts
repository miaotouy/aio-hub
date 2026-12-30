// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolDescriptor } from "../../shared/runtime/tools";
import {
  MEDIA_AGENT_TOOL_ID,
  MEDIA_CANCEL,
  MEDIA_GENERATE,
  MEDIA_TASK_STATUS,
} from "../../shared/runtime/media-generation";
import type { VcpDistributedConfig } from "../../shared/vcp/settings";
import type { VcpToolManifest } from "../../shared/vcp/distributed";
import {
  buildMethodDescription,
  vcpCommandName,
  TOOL_DEFINITION_START,
  TOOL_DEFINITION_END,
} from "../../shared/tool-calling/vcp-definitions";
import { BUILTIN_VCP_TOOLS } from "../../shared/vcp/manifests";

export function createVcpManifests(
  catalog: ToolDescriptor[],
  config: VcpDistributedConfig
): VcpToolManifest[] {
  const manifests: VcpToolManifest[] = [];
  for (const tool of catalog) {
    if (!tool.enabled || tool.id.startsWith("vcp:")) continue;
    const methods = tool.methods
      .filter(
        (method) =>
          !(tool.id === MEDIA_AGENT_TOOL_ID && method.name === MEDIA_CANCEL) &&
          !method.requiresVisualPreview &&
          (method.agentCallable || method.distributedExposed) &&
          !config.disabledToolIds.includes(`${tool.id}:${method.name}`) &&
          (config.autoRegisterTools ||
            config.exposedToolIds.includes(`${tool.id}:${method.name}`))
      )
      .map((method, _, exposed) =>
        tool.id === MEDIA_AGENT_TOOL_ID &&
        method.name === MEDIA_GENERATE &&
        !exposed.some((m) => m.name === MEDIA_TASK_STATUS)
          ? {
              ...method,
              parameters: method.parameters.filter(
                (field) => field.name !== "async"
              ),
            }
          : method
      );
    if (!methods.length) continue;
    const properties: Record<string, unknown> = {},
      required = new Set<string>();
    for (const m of methods)
      for (const p of m.parameters) {
        properties[p.name] ??= {
          type: p.type,
          description: p.description ?? "",
        };
        if (p.required !== false) required.add(p.name);
      }
    manifests.push({
      name: tool.id,
      displayName: `[AIO] ${tool.id}`,
      description: tool.description ?? methods[0].description ?? tool.name,
      version: "1.0.0",
      pluginType: "hybridservice",
      entryPoint: { script: `${tool.id}.js` },
      communication: { protocol: "direct", timeout: 120000 },
      parameters: { type: "object", properties, required: [...required] },
      capabilities: {
        invocationCommands: methods.map((method) => {
          const command = vcpCommandName(method);
          return {
            command,
            description: [
              method.description ?? "无描述",
              TOOL_DEFINITION_START,
              buildMethodDescription(method, tool.id),
              TOOL_DEFINITION_END,
            ].join("\n"),
            example: [
              "<<<[TOOL_REQUEST]>>>",
              `tool_name:「始」${tool.id}「末」,`,
              `command:「始」${command}「末」`,
              "<<<[END_TOOL_REQUEST]>>>",
            ].join("\n"),
          };
        }),
      },
    });
  }
  return [
    ...manifests,
    ...BUILTIN_VCP_TOOLS.filter(
      (t) =>
        t.name !== "internal_request_file" || config.externalFileTransferEnabled
    ),
  ];
}
