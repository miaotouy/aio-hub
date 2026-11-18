// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { LlmMessageContent, LlmMessage } from "../../llm-apis/types";
import { applyMessageTextEdits, type MessageTextEdit } from "./content";

/** Text selected for the request, with legacy reasoning counted only as a fallback. */
export function requestText({ content, reasoningContent }: LlmMessage): string {
  if (typeof content === "string") return content + (reasoningContent ?? "");
  const hasReasoning = content.some((part) => part.type === "reasoning");
  return (
    content
      .flatMap((part) =>
        part.type === "text" || part.type === "reasoning" ? [part.text] : []
      )
      .join("") + (hasReasoning ? "" : (reasoningContent ?? ""))
  );
}

/** An edit addresses the body projection and leaves non-text parts at their original positions. */
export function editRequestBody(
  content: string,
  edits: readonly MessageTextEdit[]
): string;
export function editRequestBody(
  content: LlmMessageContent[],
  edits: readonly MessageTextEdit[]
): LlmMessageContent[];
export function editRequestBody(
  content: LlmMessage["content"],
  edits: readonly MessageTextEdit[]
): LlmMessage["content"];
export function editRequestBody(
  content: LlmMessage["content"],
  edits: readonly MessageTextEdit[]
): LlmMessage["content"] {
  if (!edits.length) return content;
  if (typeof content === "string") {
    let result = content;
    for (let index = edits.length - 1; index >= 0; index--) {
      const { start, end, text } = edits[index];
      result = result.slice(0, start) + text + result.slice(end);
    }
    return result;
  }
  const parts = content.flatMap((part, index) =>
    part.type === "text"
      ? [{ id: String(index), type: "text" as const, text: part.text }]
      : []
  );
  if (!parts.length) return content;
  const updated = applyMessageTextEdits(parts, "text", edits);
  const byIndex = new Map(updated.map(({ id, text }) => [Number(id), text]));
  let changed = false;
  const next = content.map((part, index) => {
    const text = byIndex.get(index);
    if (part.type !== "text" || text === undefined || part.text === text)
      return part;
    changed = true;
    return { ...part, text };
  });
  return changed ? next : content;
}

type EditableRequest = LlmMessage & { reasoningArtifactsDropped?: boolean };

export function invalidateRequestReplay(message: EditableRequest): void {
  if (!message.reasoningArtifacts?.length) return;
  message.reasoningArtifacts = undefined;
  message.reasoningArtifactsDropped = true;
}

export function editRequestMessage(
  message: EditableRequest,
  edits: readonly MessageTextEdit[]
): void {
  const next = editRequestBody(message.content, edits);
  if (next === message.content) return;
  message.content = next;
  invalidateRequestReplay(message);
}

export function requestBody(content: LlmMessage["content"]): string {
  return typeof content === "string"
    ? content
    : content
        .flatMap((part) => (part.type === "text" ? [part.text] : []))
        .join("");
}
export function requestReasoning(content: LlmMessage["content"]): string {
  return typeof content === "string"
    ? ""
    : content
        .flatMap((part) => (part.type === "reasoning" ? [part.text] : []))
        .join("");
}

export function joinedRequestContent(
  values: LlmMessage["content"][],
  separator: string
): LlmMessage["content"] {
  if (values.every((value) => typeof value === "string"))
    return values.join(separator);
  const result: LlmMessageContent[] = [];
  for (const [index, value] of values.entries()) {
    if (separator && index) result.push({ type: "text", text: separator });
    if (typeof value === "string") {
      if (value) result.push({ type: "text", text: value });
    } else {
      result.push(
        ...value.map((part) =>
          (part.type === "text" || part.type === "reasoning") && part.id
            ? { ...part, id: `${index}:${part.id}` }
            : part
        )
      );
    }
  }
  return result;
}

/** A partial history item keeps only content at or before the body cutoff. */
export function truncateRequestContent(
  content: LlmMessage["content"],
  limit: number
): LlmMessage["content"] | undefined {
  const suffix = "\n...(已截断)";
  if (typeof content === "string")
    return content.length > limit
      ? content.slice(0, limit) + suffix
      : undefined;
  if (content.some((part) => !["text", "reasoning"].includes(part.type)))
    return undefined;
  if (requestBody(content).length <= limit) return undefined;
  const result: LlmMessageContent[] = [];
  let remaining = limit;
  for (const part of content) {
    if (part.type === "reasoning") result.push(part);
    if (part.type === "text") {
      if (part.text.length >= remaining) {
        result.push({ ...part, text: part.text.slice(0, remaining) + suffix });
        break;
      }
      remaining -= part.text.length;
      result.push(part);
    }
  }
  return result;
}
