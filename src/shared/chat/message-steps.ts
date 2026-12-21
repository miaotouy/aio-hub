// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { getMessageText } from "./content";
import { resolveMessageDisplayStatus } from "./message-status";
import type { ChatMessageNode } from "./types/message";
import { resolveDailyNoteDisplay } from "../../tools/rich-text-renderer/utils/vcpDailyNote";
import { scanVcpBlocks } from "../tool-calling/vcp-request-scan";
import { projectMessageMedia } from "./media-presentation";
import { formatToolSummary } from "./tool-summary";
import { transformContent } from "../content-transform";

interface ProcessContent {
  text: string;
  body: string;
  toolNames: string[];
  substantive?: boolean;
  inlineDiary?: boolean;
  streaming: boolean;
}
const processContentCache = new WeakMap<ChatMessageNode, ProcessContent>();
/** Share the renderer's request boundaries, including code and escaped values. */
export function processContent(node: ChatMessageNode) {
  const text = getMessageText(node);
  const cached = processContentCache.get(node);
  const streaming = node.status === "generating";
  if (cached?.text === text && cached.streaming === streaming) return cached;
  const content: ProcessContent = {
    text,
    body: text,
    toolNames: [],
    streaming,
  };
  if (text.includes("<<<[TOOL_REQUEST]>>>") || text.includes("<<<DailyNoteStart>>>")) {
    let cursor = 0;
    const body: string[] = [];
    const { requests, legacyDiary } = scanVcpBlocks(text);
    content.inlineDiary = legacyDiary || requests.some(block => !!resolveDailyNoteDisplay(block.token));
    for (const block of requests) {
      // Only an in-flight request can borrow an open boundary for display.
      if (block.closed ? !block.toolName : !streaming) continue;
      body.push(text.slice(cursor, block.start));
      cursor = block.end;
      content.toolNames.push(block.toolName || "工具调用");
    }
    body.push(text.slice(cursor));
    content.body = body.join("");
  }
  // While a request opener is arriving (also between two requests), the
  // remaining prefix is not yet evidence of a prose reply. Keep source intact.
  const pending = streaming ? content.body.trimStart() : "";
  if (pending && "<<<[TOOL_REQUEST]>>>".startsWith(pending)) content.body = "";
  processContentCache.set(node, content);
  return content;
}

export function toolCalls(node: ChatMessageNode) {
  return (
    node.metadata?.toolCalls ??
    (node.metadata?.toolCall ? [node.metadata.toolCall] : [])
  );
}
/** Estimate reading content using the renderer's visible text, including HTML. */
function hasSubstantiveBody(node: ChatMessageNode) {
  if (node.role !== "assistant") return false;
  const content = processContent(node);
  if (content.substantive !== undefined) return content.substantive;
  const length = (text: string) => text.replace(/[^\p{L}\p{N}]/gu, "").length;
  // Short commentary needs no parse. Requests have already been removed above.
  if (length(content.body) < 160) return (content.substantive = false);
  const text = transformContent(content.body, {
    format: "text",
    purpose: "summary",
    includeReasoning: false,
  });
  const size = length(text);
  // Preserve long prose, or a shorter explanation with multiple substantial
  // paragraphs/list items/code lines. Markup, URLs and hidden styles add no weight.
  return (content.substantive =
    size >= 360 ||
    (size >= 160 &&
      text.split(/\n+/).filter((block) => length(block) >= 32).length >= 2));
}
/** Keep the complete existing card outside folding when it carries a deliverable. */
export function exposed(
  node: ChatMessageNode,
  foldToolFailures = false,
  foldWaitingAssistant = false
) {
  const status = resolveMessageDisplayStatus(node);
  const m = node.metadata;
  return !!(
    node.isEnabled === false ||
    node.attachments?.length ||
    node.virtualAttachments?.length ||
    hasSubstantiveBody(node) ||
    projectMessageMedia(node).hasDeliverable ||
    m?.partialImagePreviews?.length ||
    m?.error ||
    m?.emptyResponseDiagnostic ||
    m?.isCancelled ||
    m?.isTruncated ||
    m?.toolReplyRecovery ||
    status === "error" ||
    status === "abnormal" ||
    (status === "waiting" &&
      !(foldWaitingAssistant && node.role === "assistant" && !processContent(node).body.trim())) ||
    toolCalls(node).some(
      (call) =>
        call.status === "awaiting_approval" ||
        !!call.resultMetadata?.externalAgentTask
    ) ||
    m?.toolCallsRequested?.some(
      (call) => call.status === "awaiting_approval"
    ) ||
    (!foldToolFailures &&
      [...toolCalls(node), ...(m?.toolCallsRequested ?? [])].some((call) =>
        ["error", "denied", "cancelled"].includes(call.status)
      ))
  );
}
export function silent(
  node: ChatMessageNode,
  foldToolFailures = false,
  foldWaitingAssistant = false
) {
  return (
    !exposed(node, foldToolFailures, foldWaitingAssistant) &&
    (node.role === "tool" ||
      (node.role === "assistant" && !processContent(node).body.trim()))
  );
}
export function toolStep(node: ChatMessageNode) {
  return (
    node.role === "tool" ||
    (node.role === "assistant" &&
      !!(
        node.metadata?.toolCallsRequested?.length ||
        node.metadata?.hostedVcpBatches?.length ||
        processContent(node).toolNames.length
      ))
  );
}

export function toolLabel(name: string) {
  return name.split(/\s+\/\s+/).pop() || name;
}
export function stepCounts(nodes: ChatMessageNode[]) {
  const counts = new Map<string, number>();
  const requests = new Map<string, number>();
  for (const node of nodes) {
    if (node.role === "assistant") {
      const requested = node.metadata?.toolCallsRequested;
      let names = requested?.length
        ? requested.map((call) => call.toolName)
        : node.metadata?.hostedVcpBatches?.length
          ? node.metadata.hostedVcpBatches.flatMap((batch) =>
              batch.calls.map((call) => call.name)
            )
          : processContent(node).toolNames;
      if (!names.length && node.metadata?.vcpResponse?.toolRequest)
        names = ["工具调用"];
      for (const name of names) {
        const label = toolLabel(name);
        requests.set(label, (requests.get(label) ?? 0) + 1);
      }
    }
    if (node.role !== "tool" && node.metadata?.vcpResponse?.kind !== "tool")
      continue;
    const calls = toolCalls(node);
    if (!calls.length && !requests.size)
      counts.set("工具调用", (counts.get("工具调用") ?? 0) + 1);
    for (const call of calls) {
      const name = toolLabel(call.toolName);
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
  }
  // Requests and their result nodes describe the same calls.
  for (const [name, count] of requests)
    counts.set(name, Math.max(count, counts.get(name) ?? 0));
  return counts;
}
export function stepsTitle(nodes: ChatMessageNode[]) {
  const counts = stepCounts(nodes);
  return counts.size ? formatToolSummary(counts) : "思考过程";
}
