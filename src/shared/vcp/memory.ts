// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ChatMessageNode } from "../chat/types/message";
import {
  getMessageText,
  textMessageParts,
  replaceMessageText,
} from "../chat/content";
import {
  vcpEnvironmentSource,
  VCP_ENVIRONMENT_SOURCE,
  VCP_MEMORY_SLOT,
  VCP_MEMORY_SOURCE,
  vcpMemorySource,
} from "./agent-contribution";

// Recognition only; the server owns modifier interpretation.
export const vcpMemoryDirective =
  /\[\[[^\]]*(?:日记本|知识库|VCP元思考|AIMemo=True|VCPTimeLine)[^\]]*\]\]|<<[^>]*日记本[^>]*>>|《《[^》]*(?:日记本|知识库)[^》]*》》|\{\{[^}]*(?:日记本|知识库)[^}]*\}\}/;
export function createVcpMemoryAnchor(): ChatMessageNode {
  return createAnchor(VCP_MEMORY_SOURCE, vcpMemorySource);
}
export function createVcpEnvironmentAnchor(): ChatMessageNode {
  return createAnchor(VCP_ENVIRONMENT_SOURCE, vcpEnvironmentSource);
}
function createAnchor(
  type: typeof VCP_MEMORY_SOURCE | typeof VCP_ENVIRONMENT_SOURCE,
  source: typeof vcpMemorySource
): ChatMessageNode {
  return {
    id: `preset-${crypto.randomUUID()}`,
    parentId: null,
    childrenIds: [],
    role: source.defaultRole,
    type,
    name: source.name,
    content: textMessageParts(source.defaultTemplate!),
    injectionStrategy: { ...source.defaultInjection },
    status: "complete",
    isEnabled: true,
    timestamp: new Date().toISOString(),
  };
}
export function planVcpMemoryMigration(message: ChatMessageNode) {
  if (
    (message.type !== undefined && message.type !== "message") ||
    message.presetComposition ||
    !["system", "user"].includes(message.role)
  )
    return;
  const text = getMessageText(message);
  const matches = [
    ...text.matchAll(new RegExp(vcpMemoryDirective.source, "g")),
  ];
  if (!matches.length) return;
  const start = matches[0].index!;
  const last = matches[matches.length - 1];
  const end = last.index! + last[0].length;
  const template = text.slice(0, start) + VCP_MEMORY_SLOT + text.slice(end);
  const error = vcpMemorySource.validateTemplate?.(template, message.role);
  if (error) return;
  return {
    directiveText: text.slice(start, end),
    message: {
      ...message,
      type: VCP_MEMORY_SOURCE,
      content: replaceMessageText(message.content, "text", template),
    },
    template,
  };
}

export type DiaryMode = "dynamic" | "fixed" | "directDynamic" | "directStatic";
export function buildDiaryDirective(
  name: string,
  mode: DiaryMode,
  multiplier: number,
  modifiers: string
): string {
  const title = name.trim();
  if (!title || /[\[\]{}<>《》\r\n]/.test(title.replace(/\{\{agent\}\}/g, "")))
    throw new Error("请填写有效的日记本或知识库名称");
  const suffix = modifiers.trim().replace(/^::/, "");
  if (
    !["dynamic", "fixed", "directDynamic", "directStatic"].includes(mode) ||
    !Number.isFinite(multiplier) ||
    multiplier <= 0
  )
    throw new Error("请填写有效的召回方式和 K 倍率");
  const body =
    title +
    (suffix ? `::${suffix}` : "") +
    (["dynamic", "fixed"].includes(mode) && multiplier !== 1
      ? `:${multiplier}`
      : "");
  return mode === "directDynamic"
    ? `<<${body}>>`
    : mode === "directStatic"
      ? `{{${body}}}`
      : mode === "fixed"
        ? `[[${body}]]`
        : `《《${body}》》`;
}

export function scanDiaryDirectives(text: string) {
  const pattern =
    /《《([^《》\r\n]+)》》|\[\[([^\[\]\r\n]+)\]\]|<<([^<>\r\n]+)>>|\{\{((?:\{\{agent\}\}|[^{}\r\n])+)\}\}/g;
  return [...text.matchAll(pattern)].flatMap((match) => {
    const mode: DiaryMode = match[1]
      ? "dynamic"
      : match[2]
        ? "fixed"
        : match[3]
          ? "directDynamic"
          : "directStatic";
    let body = match[1] ?? match[2] ?? match[3] ?? match[4];
    if (!/日记本|知识库/.test(body)) return [];
    const k = ["dynamic", "fixed"].includes(mode)
      ? /:([0-9]+(?:\.[0-9]+)?)\s*$/.exec(body)
      : null;
    if (k) body = body.slice(0, k.index);
    const [name, ...suffixes] = body.split("::");
    return [
      {
        start: match.index!,
        raw: match[0],
        name,
        mode,
        multiplier: k ? Number(k[1]) : 1,
        modifiers: suffixes.join("::"),
      },
    ];
  });
}
