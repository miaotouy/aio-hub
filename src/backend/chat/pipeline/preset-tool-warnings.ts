// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import {
  LEGACY_GENERATION_METHODS,
  LEGACY_MEDIA_AGENT_TOOL_ID,
  MEDIA_AGENT_TOOL_ID,
} from "../../../shared/runtime/media-generation";
import {
  presetToolWarningHelp,
  type PresetToolWarning,
} from "../../../shared/chat/tool-delivery";
import type { PipelineContext } from "../../../shared/chat/pipeline/types";
import { isNativeToolMethod } from "../../../shared/tool-calling/native-declarations";
import {
  buildArgBlock,
  TOOL_DEFINITION_START,
} from "../../../shared/tool-calling/vcp-definitions";

const qualify = (toolId: string, method: string) => `${toolId}.${method}`;

export function recordPresetToolWarnings(
  context: PipelineContext,
  presets: ReadonlyMap<string, { name?: string; index: number }>,
  getKnownMethods?: () => Array<{ toolId: string; method: string }>
) {
  const { toolDelivery, toolMethods } = context;
  if (
    !toolDelivery ||
    !toolMethods ||
    !getKnownMethods ||
    !presets.size ||
    context.purpose === "compression"
  )
    return;

  const { transport } = toolDelivery;
  const native = transport === "local_native" || transport === "vcp_mixed";
  const localText = transport === "local_text";
  const distributed = transport === "vcp_distributed_text";
  const available = new Set<string>();
  const declared = new Map<string, PresetToolWarning["reason"]>();
  // Scoped tool macros may deliver only part of the authorized text catalog.
  const renderedText = localText
    ? context.messages
        .filter((message) => message.sourceType !== "session_history")
        .map((message) =>
          typeof message.content === "string" ? message.content : ""
        )
        .join("\n")
    : "";

  for (const tool of toolMethods) {
    for (const method of tool.methods) {
      const reference = qualify(tool.toolId, method.name);
      if (native && !isNativeToolMethod(method)) {
        declared.set(reference, "schema");
      } else if (distributed && tool.toolId.startsWith("vcp:")) {
        declared.set(reference, "channel");
      } else if (
        localText &&
        !renderedText.includes(
          [
            TOOL_DEFINITION_START,
            buildArgBlock("tool_name", tool.toolId),
            buildArgBlock(
              "command",
              method.protocolConfig?.vcpCommand?.trim() || method.name
            ),
            "",
          ].join("\n")
        )
      ) {
        declared.set(reference, "prompt");
      } else {
        available.add(reference);
      }
    }
  }

  const direct = transport === "local_native" || localText;
  const known = new Set<string>();
  const bare = new Map<string, string | null>();
  for (const { toolId, method } of getKnownMethods()) {
    const reference = qualify(toolId, method);
    known.add(reference);
    if (method.includes("_") || (direct && toolId === `vcp:${method}`))
      bare.set(method, bare.has(method) ? null : reference);
    if (toolId === MEDIA_AGENT_TOOL_ID)
      known.add(qualify(LEGACY_MEDIA_AGENT_TOOL_ID, method));
  }
  const retired = new Set(
    LEGACY_GENERATION_METHODS.flatMap((method) => [
      qualify(LEGACY_MEDIA_AGENT_TOOL_ID, method),
      qualify(MEDIA_AGENT_TOOL_ID, method),
    ])
  );
  const warnings = new Map<string, PresetToolWarning>();
  for (const message of context.messages) {
    if (
      message.sourceType === "session_history" ||
      typeof message.sourceId !== "string"
    )
      continue;
    const id = message.sourceId;
    const preset = presets.get(id);
    if (!preset || typeof message.content !== "string") continue;
    // Match qualified references and unambiguous code-form method names.
    const references = [
      ...Array.from(
        message.content.matchAll(/(?<![\w:./-])[\w:-]+\.[\w-]+(?![\w:./-])/g),
        ([reference]) => reference
      ),
      ...Array.from(
        message.content.matchAll(/`([\w]+)(?:\([^\n`]*\))?`/g),
        ([, method]) => bare.get(method)
      ),
    ];
    for (const reference of references) {
      if (!reference || (!known.has(reference) && !retired.has(reference)))
        continue;
      if (available.has(reference)) continue;
      warnings.set(JSON.stringify([id, reference]), {
        id,
        ...preset,
        reference,
        reason:
          retired.has(reference) ||
          reference.startsWith(`${LEGACY_MEDIA_AGENT_TOOL_ID}.`)
            ? "renamed"
            : (declared.get(reference) ??
              (transport === "upstream_managed" || toolDelivery.conflict
                ? "channel"
                : "access")),
      });
    }
  }
  if (warnings.size) {
    context.sharedData.set("presetToolWarnings", [...warnings.values()]);
    for (const warning of warnings.values()) {
      context.logs.push({
        processorId: "primary:injection-assembler",
        level: "warn",
        message: `预设「${warning.name || `消息 ${warning.index + 1}`}」引用了本轮未投递的方法 ${warning.reference}。 ${presetToolWarningHelp[warning.reason]}`,
      });
    }
  }
}
