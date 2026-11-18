// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { getMessageText, isMessageParts } from "../../shared/chat/content";
import { setImmediate as yieldTurn } from "node:timers/promises";
import {
  materializePresetMessage,
  type PresetComposition,
} from "@aiohub/agent-preset-core";
import type {
  ChatSearchMatch,
  ChatSearchResult,
  ChatSearchMatchMode,
} from "../../shared/runtime/chat-search";
type JsonObject = Record<string, unknown>;
function presetText(node: JsonObject): unknown {
  const text = isMessageParts(node.content)
    ? getMessageText({ content: node.content })
    : node.content;
  if (!node.presetComposition) return text;
  try {
    return materializePresetMessage({
      id: String(node.id ?? ""),
      content: typeof text === "string" ? text : "",
      presetComposition: node.presetComposition as PresetComposition,
    }).content;
  } catch {
    // A malformed legacy composition must not hide searchable metadata or other records.
    return text;
  }
}
function object(value: unknown): JsonObject | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonObject)
    : undefined;
}
function string(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}
function step(text: string, index: number, count: number): number {
  for (let i = 0; i < Math.abs(count); i++) {
    if (count < 0) {
      if (!index) break;
      const code = text.charCodeAt(--index);
      if (
        code >= 0xdc00 &&
        code <= 0xdfff &&
        index > 0 &&
        text.charCodeAt(index - 1) >= 0xd800 &&
        text.charCodeAt(index - 1) <= 0xdbff
      )
        index--;
    } else {
      if (index >= text.length) break;
      index += text.codePointAt(index)! > 0xffff ? 2 : 1;
    }
  }
  return index;
}
export function searchMatcher(query: string, mode: ChatSearchMatchMode) {
  const keywords = mode === "exact" ? [query] : query.split(/\s+/u);
  const escaped = keywords.map((word) =>
    word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  );
  const regexes = (mode === "and" ? escaped : [escaped.join("|")]).map(
    (pattern) => new RegExp(pattern, "giu")
  );
  return (
    value: unknown,
    contextSize: number
  ): Pick<ChatSearchMatch, "context" | "match_offsets"> | undefined => {
    if (typeof value !== "string") return;
    const first = regexes.map((regex) => {
      regex.lastIndex = 0;
      return regex.exec(value);
    });
    if (first.some((match) => !match)) return;
    const earliest = first.reduce((a, b) => (a!.index <= b!.index ? a : b))!;
    const context = value.slice(
      step(value, earliest.index, -contextSize),
      step(value, earliest.index + earliest[0].length, contextSize)
    );
    const offsets: [number, number][] = [];
    for (const regex of regexes) {
      regex.lastIndex = 0;
      for (const match of context.matchAll(regex))
        offsets.push([match.index!, match.index! + match[0].length]);
    }
    offsets.sort((a, b) => a[0] - b[0]);
    const merged: [number, number][] = [];
    for (const offset of offsets) {
      const last = merged[merged.length - 1];
      if (last && offset[0] <= last[1]) last[1] = Math.max(last[1], offset[1]);
      else merged.push(offset);
    }
    return { context: context.replace(/[\r\n]/g, " "), match_offsets: merged };
  };
}
export async function matchSearchDocument(
  value: JsonObject,
  kind: "agent" | "session",
  path: string,
  match: ReturnType<typeof searchMatcher>,
  signal: AbortSignal
): Promise<ChatSearchResult | undefined> {
  if (typeof value.id !== "string" || typeof value.name !== "string") return;
  const matches: ChatSearchMatch[] = [];
  const add = (
    field: ChatSearchMatch["field"],
    text: unknown,
    size: number,
    role?: unknown
  ) => {
    const context = match(text, size);
    if (!context) return false;
    matches.push({
      field,
      ...context,
      ...(typeof role === "string" ? { role } : {}),
    });
    return true;
  };
  add("name", value.name, 100);
  if (kind === "agent") {
    add("displayName", value.displayName, 100);
    add("description", value.description, 60);
    let count = 0;
    for (const item of Array.isArray(value.presetMessages)
      ? value.presetMessages
      : []) {
      if (count >= 3) break;
      const node = object(item);
      if (
        node &&
        (add("presetMessageName", node.name, 100, node.role) ||
          add("presetMessage", presetText(node), 60, node.role))
      )
        count++;
    }
  } else {
    let count = 0;
    let scanned = 0;
    for (const item of Object.values(object(value.nodes) ?? {})) {
      if (++scanned % 128 === 0) await yieldTurn(undefined, { signal });
      signal.throwIfAborted();
      if (count >= 5) break;
      const node = object(item);
      if (!node) continue;
      if (add("content", node.content, 60, node.role)) count++;
      if (
        count < 5 &&
        add(
          "reasoningContent",
          object(node.metadata)?.reasoningContent,
          60,
          node.role
        )
      )
        count++;
    }
  }
  if (!matches.length) return;
  return {
    id: value.id,
    kind,
    title:
      kind === "agent" ? (string(value.displayName) ?? value.name) : value.name,
    matches,
    path,
    updatedAt: string(
      kind === "agent" ? (value.lastUsedAt ?? value.createdAt) : value.updatedAt
    ),
  };
}
