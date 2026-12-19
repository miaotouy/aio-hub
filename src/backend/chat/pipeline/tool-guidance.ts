// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import {
  INSPECT_ASSET_MEDIA,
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

const dailyNote = "vcp:DailyNote";
const lightMemo = "vcp:LightMemo";

function guidance(has: (toolId: string, method: string) => boolean) {
  const create = has(dailyNote, "create");
  const update = has(dailyNote, "update");
  const searchMemory = has(lightMemo, "SearchRAG");
  const investigate = has(lightMemo, "Investigate");
  const compare = has(lightMemo, "MemoryAB");
  const searchLibrary = has("knowledge", "search");
  const listLibraries = has("knowledge", "listLibraries");
  const readLibrary = has("knowledge", "read");
  const searchWeb = has("web-distillery", "searchWeb");
  const fetchPage = has("web-distillery", "fetchPage");
  const tavily = has("vcp:TavilySearch", "TavilySearch");
  const vsearch = has("vcp:VSearch", "VSearch");
  const generate = has(MEDIA_AGENT_TOOL_ID, "generate");
  const queryAssets = has("agent-assets", "query_assets");
  const inspectMedia = has("aio-file-operator", INSPECT_ASSET_MEDIA);
  const lines = [
    (create || update) &&
      [
        "日记：等事件讲完再记，按角色约定选择署名和归档目录，范围不明时先确认。",
        create && update
          ? "同一事件已有记录时优先更新，新的事件再创建。"
          : create
            ? "用创建记录新事件，先确认这件事还没有记过。"
            : "更新时先定位已有条目，再替换对应内容。",
      ].join(""),
    [
      searchMemory &&
        "模糊回忆用 LightMemo 搜索旧对话线索和日记（SearchRAG）。",
      investigate && "多线索交叉查找用 Investigate。",
      compare && "比较召回效果用 MemoryAB。",
      has("vcp:DailyNoteSearcher", "SearchDailyNote") &&
        "已知关键词用 SearchDailyNote。",
      has("vcp:DailyNoteManager", "list") &&
        "按日期或目录查日记用 DailyNoteManager.list。",
    ]
      .filter(Boolean)
      .join(""),
    (searchLibrary || listLibraries || readLibrary) &&
      [
        searchLibrary && "查授权资料用资料库搜索。",
        listLibraries && "需要确认范围或区分同名库时，先列出授权资料库。",
        readLibrary && "已有资料定位时，继续读取对应原文。",
      ]
        .filter(Boolean)
        .join(""),
    (searchWeb || fetchPage || vsearch || tavily) &&
      [
        "公开资料：",
        fetchPage && "已有网址用 fetchPage 读正文。",
        searchWeb && "网页搜索用 searchWeb（DeepSeek 按次计费，1～128 字符）。",
        tavily &&
          (searchWeb
            ? "限定日期或深度检索可用 TavilySearch。"
            : "联网搜索用 TavilySearch。"),
        vsearch && "综合调研可用 VSearch。",
        "私有资料的查询词留在本地。",
      ]
        .filter(Boolean)
        .join(""),
    generate &&
      [
        "媒体生成：默认模型直接调 generate，填 kind 和 prompt。",
        has(MEDIA_AGENT_TOOL_ID, "list_models") && "要选模型才查 list_models。",
        has(MEDIA_AGENT_TOOL_ID, "get_model_parameters") &&
          "指定尺寸、参考图等先查 get_model_parameters。",
      ]
        .filter(Boolean)
        .join(""),
    (queryAssets || inspectMedia) &&
      [
        "角色素材：照抄清单或回执里的 ref，优先用 agent-asset://self/组/名称。",
        queryAssets
          ? "查找素材用 query_assets。"
          : "只使用已知地址，缺少参考图时向用户索取。",
        inspectMedia && "查看已知素材用 inspect_media。",
      ]
        .filter(Boolean)
        .join(""),
  ].filter(Boolean);
  return lines.length
    ? [
        "## 工具使用指引",
        "工具名与旧说明有出入时，以本轮实际提供的入口为准。",
        ...lines,
      ].join("\n")
    : "";
}

const qualify = (toolId: string, method: string) => `${toolId}.${method}`;

export function applyToolGuidance(
  context: PipelineContext,
  presets: ReadonlyMap<string, { name?: string; index: number }>,
  getKnownMethods?: () => Array<{ toolId: string; method: string }>
) {
  const { toolDelivery, toolMethods } = context;
  if (!toolDelivery || !toolMethods || context.purpose === "compression")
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

  if (getKnownMethods && presets.size) {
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
      // On a direct channel only, named VCP plugins are provided by the local bridge.
      // A VCP upstream may independently expand the same plugin in its prompt.
      if (direct) {
        for (const [, name] of message.content.matchAll(
          /(?<![不禁勿停未])(?:使用|调用|(?<![使调])用|通过)\s*`?([A-Z][A-Za-z0-9_]+)(?![\w:./-])/g
        )) {
          const reference = `vcp:${name}.${name}`;
          if (known.has(reference)) references.push(reference);
        }
      }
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

  const content = guidance((toolId, method) =>
    available.has(qualify(toolId, method))
  );
  if (!content) return;
  const history = context.messages.findIndex(
    (message) => message.sourceType === "session_history"
  );
  context.messages.splice(history < 0 ? 0 : history, 0, {
    role: "system",
    content,
    sourceType: "anchor_injection",
    sourceId: "auto-tool-guidance",
    _name: "工具使用指引",
  });
}
