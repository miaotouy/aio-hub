// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ProcessableMessage } from "../../../shared/chat/context";
import {
  joinedRequestContent,
  requestBody,
  editRequestBody,
} from "../../../shared/chat/request-content";
import { describeTextReplacement } from "../../../shared/chat/content";
import type { ChatMessageNode } from "../../../shared/chat/types/message";

/** Content identity excludes token counters, selection links and appended descendants. */
export function compressionSourceVersion(node: ChatMessageNode | undefined) {
  if (!node) return "missing";
  return JSON.stringify({
    parentId: node.parentId,
    role: node.role,
    content: node.content,
    enabled: node.isEnabled !== false,
    status: node.status,
    attachments: node.attachments,
    virtualAttachments: node.virtualAttachments,
    localMedia: node.localMedia,
    exchange: node.metadata?.nativeToolExchange,
    calls: node.metadata?.toolCallsRequested,
    receipts: node.metadata?.toolCallFormat === "native"
      ? node.metadata.toolCalls ?? node.metadata.toolCall
      : undefined,
    covered: node.metadata?.compressedNodeIds,
    replay: node.metadata?.reasoningArtifacts,
  });
}

/** Capture positions before system/role merging moves tail injections into the head. */
export function markSummaryTail(messages: ProcessableMessage[]) {
  let last = -1;
  messages.forEach((message, index) => {
    if (message.sourceType === "session_history") last = index;
  });
  if (last < 0) return;
  messages.forEach((message, index) => {
    if (!message._mergedSources && index > last) message._summaryTail = true;
  });
}

export function stripSummaryRetrieval(
  message: ProcessableMessage
): ProcessableMessage {
  // Historical user text and real tool evidence remain verbatim.
  if (message.sourceType === "session_history") return message;
  const before = requestBody(message.content);
  const after = before
    .replace(/【recall(?:::[^【】]*)?】/g, "")
    .replace(
      /\[\[[^\]]*(?:日记本|知识库|VCP元思考|AIMemo=True|VCPTimeLine)[^\]]*\]\]|<<[^>]*日记本[^>]*>>|《《[^》]*(?:日记本|知识库)[^》]*》》|\{\{[^}]*日记本[^}]*\}\}/g,
      ""
    );
  return before === after
    ? message
    : {
        ...message,
        content: editRequestBody(
          message.content,
          describeTextReplacement(before, after)
        ),
      };
}

/** Undefined means a later rewrite lost the source boundaries: rebuild through the pipeline. */
export function captureSummaryMaterial(
  messages: ProcessableMessage[],
  selectedIds: ReadonlySet<string>,
  rebuild = false
): ProcessableMessage[] | undefined {
  let reliable = true;
  const select = (
    message: ProcessableMessage
  ): ProcessableMessage | undefined => {
    if (message._summaryTail || message._summaryTransient) return;
    if (message._mergedSources) {
      const sources = message._mergedSources
        .map(select)
        .filter((item): item is ProcessableMessage => !!item);
      if (!sources.length) return;
      if (
        sources.length === message._mergedSources.length &&
        sources.every(
          (source, index) => source === message._mergedSources![index]
        )
      )
        return message;
      if (
        JSON.stringify(message.content) !==
        JSON.stringify(message._mergedContent)
      ) {
        reliable = false;
        return;
      }
      return {
        ...message,
        content: joinedRequestContent(
          sources.map((source) => source.content),
          message._mergeSeparator ?? "\n\n"
        ),
        _mergedSources: sources,
      };
    }
    if (
      message.sourceType === "session_history" &&
      !selectedIds.has(String(message.sourceId))
    )
      return;
    return rebuild ? stripSummaryRetrieval(message) : message;
  };
  const result = messages
    .map(select)
    .filter((item): item is ProcessableMessage => !!item);
  return reliable ? structuredClone(result) : undefined;
}

/** Keep the exact head (including frozen runtime injections), stopping at the selected cutoff. */
export function captureSummaryPrefix(
  messages: ProcessableMessage[],
  selectedIds: ReadonlySet<string>
): ProcessableMessage[] | undefined {
  const included = new Set<string>();
  let cutoff: string | undefined;
  const findCutoff = (message: ProcessableMessage) => {
    if (message._mergedSources) message._mergedSources.forEach(findCutoff);
    else if (
      message.sourceType === "session_history" &&
      selectedIds.has(String(message.sourceId))
    )
      cutoff = String(message.sourceId);
  };
  messages.forEach(findCutoff);
  let ended = false;
  let reliable = true;
  const select = (
    message: ProcessableMessage
  ): ProcessableMessage | undefined => {
    if (ended) return;
    if (message._mergedSources) {
      const sources = message._mergedSources
        .map(select)
        .filter((item): item is ProcessableMessage => !!item);
      if (!sources.length) return;
      if (
        sources.length === message._mergedSources.length &&
        sources.every((source, i) => source === message._mergedSources![i])
      )
        return message;
      if (
        JSON.stringify(message.content) !==
        JSON.stringify(message._mergedContent)
      ) {
        reliable = false;
        return;
      }
      return {
        ...message,
        content: joinedRequestContent(
          sources.map((source) => source.content),
          message._mergeSeparator ?? "\n\n"
        ),
        _mergedSources: sources,
      };
    }
    if (message.sourceType === "session_history") {
      const id = String(message.sourceId);
      if (!selectedIds.has(id)) {
        ended = true;
        return;
      }
      included.add(id);
      if (id === cutoff) ended = true;
    }
    return message;
  };
  const result = messages
    .map(select)
    .filter((item): item is ProcessableMessage => !!item);
  return reliable && included.size ? structuredClone(result) : undefined;
}

/** Prepared suffix only, excluding fresh prompt/runtime injections from the rebuild. */
export function captureSummaryHistory(
  messages: ProcessableMessage[],
  selectedIds: ReadonlySet<string>
) {
  const historyOnly = (message: ProcessableMessage): ProcessableMessage => ({
    ...message,
    _summaryTail: message._mergedSources
      ? false
      : message.sourceType !== "session_history",
    _mergedSources: message._mergedSources?.map(historyOnly),
  });
  return captureSummaryMaterial(messages.map(historyOnly), selectedIds);
}
