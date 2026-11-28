// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { projectMessageText } from "@aiohub/llm-core";
import { findVcpToolBatch } from "../../../utils/vcpToolBatch";
import type { LlmMessage } from "../../../llm-apis/types";
import type { ChatMessageNode, HostedVcpBatch } from "../types/message";
import type { ProcessableMessage } from "../context";

function replayBody(message: ProcessableMessage): string {
  return typeof message.content === "string"
    ? message.content
    : message.content
        .flatMap((part) => (part.type === "text" ? [part.text] : []))
        .join("");
}

function segmentIdentity(message: ProcessableMessage) {
  const segment = message.metadata?.vcpResponse;
  if (
    message.sourceType !== "session_history" ||
    !segment?.requestId ||
    !segment.contextReplay ||
    message.metadata?.isCompressionNode ||
    (message._historyRole ?? message.role) !== segment.kind
  )
    return;
  return segment;
}

/** Accept the entire tagged receipt, including both ends of an optional role wrapper. */
export function closedReceipt(receipt: string) {
  let body = receipt.trim();
  const open = "<<<[ROLE_DIVIDE_USER]>>>";
  const end = "<<<[END_ROLE_DIVIDE_USER]>>>";
  if (body.startsWith(open)) {
    if (!body.endsWith(end)) return false;
    body = body.slice(open.length, -end.length).trim();
  }
  const batch = findVcpToolBatch(body);
  return batch?.start === 0 && batch.closed && batch.end === body.length;
}

function projectHosted(
  group: ProcessableMessage[],
  nodes: Readonly<Record<string, ChatMessageNode>>
) {
  if (!group.some((m) => m.metadata?.hostedVcpBatches?.length)) return;
  let text = "";
  const anchors: { offset: number; batch: HostedVcpBatch }[] = [];
  for (const m of group) {
    const node = nodes[String(m.sourceId)];
    const body = replayBody(m);
    if (
      !node ||
      node.isEnabled === false ||
      m._attachments?.length ||
      m._imageReferences?.length ||
      body !== projectMessageText(node.content, "text")
    )
      return;
    const frame = m.metadata?.vcpResponse?.contextReplay;
    text += frame?.prefix ?? "";
    for (const batch of m.metadata?.hostedVcpBatches ?? []) {
      if (batch.afterParts > node.content.length) return;
      anchors.push({
        batch,
        offset:
          text.length +
          projectMessageText(node.content.slice(0, batch.afterParts), "text")
            .length,
      });
    }
    text += body + (frame?.suffix ?? "");
  }
  const messages: LlmMessage[] = [];
  let cursor = 0;
  for (const [i, { batch, offset }] of anchors.entries()) {
    const end = offset + batch.receiptChars;
    if (
      offset < cursor ||
      end > (anchors[i + 1]?.offset ?? text.length) ||
      !batch.receiptChars ||
      !batch.calls.length ||
      batch.calls.some((c) => !c.id || !c.name)
    )
      continue;
    const receipt = text.slice(offset, end);
    if (!closedReceipt(receipt)) continue;
    const before = text.slice(cursor, offset);
    messages.push(
      {
        role: "assistant",
        content: [
          ...(before ? [{ type: "text" as const, text: before }] : []),
          ...batch.calls.map((c) => ({
            type: "tool_use" as const,
            toolName: c.name,
            toolUseId: c.id,
            rawArguments: c.arguments,
            toolInput: {},
          })),
        ],
      },
      ...batch.calls.map((c) => ({
        role: "tool" as const,
        toolCallId: c.id,
        content: "原始结果保留上下文摘要",
      })),
      { role: "user", content: receipt }
    );
    cursor = end;
  }
  if (!messages.length) return;
  if (cursor < text.length)
    messages.push({ role: "assistant", content: text.slice(cursor) });
  return { messages };
}

/** Rebuild new VCP responses from their captured framing, leaving old nodes alone. */
export function mergeVcpResponseHistory(
  messages: ProcessableMessage[],
  nodes: Readonly<Record<string, ChatMessageNode>>,
  hosted = false,
  mergeText = true
): ProcessableMessage[] {
  const result: ProcessableMessage[] = [];
  let group: ProcessableMessage[] = [];
  const flush = () => {
    if (!group.length) return;
    const first = group[0];
    const exchange = hosted ? projectHosted(group, nodes) : undefined;
    if (!exchange && (!mergeText || !segmentIdentity(first))) {
      result.push(
        ...group.filter(
          (m) =>
            !m.metadata?.hostedVcpBatches?.length ||
            replayBody(m) ||
            m._attachments?.length
        )
      );
      group = [];
      return;
    }
    const content = group
      .map((message) => {
        const frame = message.metadata?.vcpResponse?.contextReplay;
        return (
          (frame?.prefix ?? "") + replayBody(message) + (frame?.suffix ?? "")
        );
      })
      .join("");
    if (
      !exchange &&
      !content &&
      group.every((m) => !m._attachments?.length) &&
      group.some((m) => m.metadata?.hostedVcpBatches?.length)
    ) {
      group = [];
      return;
    }
    result.push({
      ...first,
      ...(exchange && { nativeToolExchange: exchange }),
      role: "assistant",
      _historyRole: "assistant",
      content,
      reasoningContent: undefined,
      reasoningArtifacts: undefined,
      _attachments: group.flatMap((message) => message._attachments ?? []),
      _mergedSources: group,
      metadata: {
        ...first.metadata,
        vcpResponse: undefined,
        reasoningArtifacts: undefined,
      },
    });
    group = [];
  };
  for (const message of messages) {
    const segment = segmentIdentity(message);
    if (
      !segment ||
      (Array.isArray(message.content) &&
        message.content.some(
          (part) => part.type !== "text" && part.type !== "reasoning"
        ))
    ) {
      flush();
      if (
        hosted &&
        !segment &&
        message.role === "assistant" &&
        message.sourceType === "session_history" &&
        message.metadata?.hostedVcpBatches?.length &&
        !message.metadata.isCompressionNode
      ) {
        group.push(message);
        flush();
      } else result.push(message);
      continue;
    }
    const previous = group[group.length - 1];
    if (
      previous &&
      (previous.metadata!.vcpResponse!.requestId !== segment.requestId ||
        nodes[String(message.sourceId)]?.parentId !== previous.sourceId)
    ) {
      flush();
    }
    group.push(message);
  }
  flush();
  return result;
}
