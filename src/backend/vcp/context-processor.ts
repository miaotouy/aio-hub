import { vcpMemoryDirective } from "../../shared/vcp/memory";
// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { abortable } from "../../shared/runtime/abort";
import { MemoryTurnCache } from "../chat/context-utils/memory-turn-cache";
import {
  isMemoryInput,
  memoryTurnBoundary,
} from "../chat/context-utils/memory-turn";
import {
  isVirtualPendingInputNode,
  type ProcessableMessage,
} from "../../shared/chat/context";
import type { JsonValue } from "../../shared/runtime/tools";
import { buildOpenAiCompatibleBody } from "@aiohub/llm-core";
import { toCoreMessage } from "../../llm-apis/adapters/openai/chat-executor";
import type { LlmMessageContent } from "../../llm-apis/types";
import type {
  ContextProcessor,
  PipelineContext,
} from "../../shared/chat/pipeline/types";
import {
  VCP_MEMORY_PROCESSOR,
  VCP_MEMORY_SOURCE,
  VCP_ENVIRONMENT_SOURCE,
} from "../../shared/vcp/agent-contribution";
import { describeTextReplacement } from "../../shared/chat/content";
import {
  editRequestBody,
  invalidateRequestReplay,
  joinedRequestContent,
  requestBody,
} from "../../shared/chat/request-content";
import { mediaReferenceList } from "../chat/image-references";
import { runContextOperation } from "../chat/pipeline/runContextOperation";

// RAG owns directive expansion. Only protocol carriers can request it.
const DIRECTIVE = vcpMemoryDirective;
interface WireMessage {
  role: ProcessableMessage["role"];
  content: string | WirePart[] | null;
  [key: string]: JsonValue;
}
interface WirePart {
  type: string;
  [key: string]: JsonValue;
}
export interface VcpContextRequest {
  messages: WireMessage[];
  model?: string;
  environment?: number[];
}
export interface VcpContextProcessorPorts {
  contextCache?: MemoryTurnCache<LoopExpansion>;
  resolveContext(
    request: VcpContextRequest,
    signal?: AbortSignal
  ): Promise<unknown>;
}
const equal = (a: unknown, b: unknown) =>
  a === b || JSON.stringify(a) === JSON.stringify(b);

// Direct VCP channels deliver one shared request for retrieval and generation.
// Mark injected text by provenance, never by matching palette text in a chat.
function markUpstreamInjections(
  message: ProcessableMessage
): ProcessableMessage {
  if (message.role !== "user") return message;
  const sources = message._mergedSources ?? [message];
  const separator = message._mergeSeparator ?? "\n\n";
  const body = requestBody(message.content);
  const texts = sources.map((source) => requestBody(source.content));
  // A later processor may have rewritten the merged body. Never reconstruct it
  // from stale sources or wrap a real question together with a preset.
  if (texts.join(separator) !== body) return message;
  const edits = [];
  let offset = 0;
  for (const [i, source] of sources.entries()) {
    const text = texts[i];
    const start = offset;
    offset += text.length + separator.length;
    if (
      (source.sourceType !== "agent_preset" &&
        source.sourceType !== "anchor_injection" &&
        source.sourceType !== "depth_injection") ||
      !text.trim() ||
      /^\s*(?:\[系统|<!-- VCP_TOOL_PAYLOAD -->)/.test(text) ||
      DIRECTIVE.test(text)
    )
      continue;
    edits.push(
      { start, end: start, text: "[系统通知]\n" },
      {
        start: start + text.length,
        end: start + text.length,
        text: "\n[系统通知结束]",
      }
    );
  }
  if (!edits.length) return message;
  return { ...message, content: editRequestBody(message.content, edits) };
}

function carriesDirective(message: ProcessableMessage) {
  const text = requestBody(message.content);
  return (
    (message.role === "system" ||
      (message.role === "user" && /^\s*\[系统[^\]]*\]/.test(text))) &&
    DIRECTIVE.test(text)
  );
}

function isConversationSource(source: ProcessableMessage) {
  if (
    source.sourceType !== "session_history" ||
    source.metadata?.isGreeting ||
    source.metadata?.isCompressionNode
  )
    return false;
  const role = source._historyRole ?? source.role;
  return (
    isMemoryInput(source) ||
    (role === "assistant" && source.role === "assistant") ||
    (role === "tool" && source.role === "tool")
  );
}

// The model formatter can combine adjacent presets and history. Only the
// history sources and their own resolved attachments belong to the query.
function conversationMessage(
  message: ProcessableMessage
): ProcessableMessage | undefined {
  const sources = message._mergedSources ?? [message];
  const history = sources.filter(isConversationSource);
  if (!history.length) return;
  if (history.length === sources.length) return message;
  const body = joinedRequestContent(
    history.map((s) => s.content),
    message._mergeSeparator ?? "\n\n"
  );
  const ids = new Set(
    history.flatMap((s) => s._attachments?.map((a) => a.id) ?? [])
  );
  const parts = message.content;
  const media = Array.isArray(parts)
    ? message._attachmentPreviews?.flatMap((preview) =>
        ids.has(preview.id)
          ? preview.contentIndices.map((index) => parts[index])
          : []
      )
    : undefined;
  return {
    ...message,
    _mergedSources: history,
    content: media?.length ? joinedRequestContent([body, media], "") : body,
  };
}

function recallMessage(message: ProcessableMessage): ProcessableMessage {
  const sources = message._mergedSources ?? [message];
  if (message.role !== "user") return message;
  // Preserve user-authored IDs, tool receipts and attachment transcriptions.
  let content = message.content;
  for (const source of sources) {
    if (source._historyRole && source._historyRole !== "user") continue;
    const list = mediaReferenceList(
      source._mediaReferences?.filter((ref) => !ref.receipt)
    );
    if (!list) continue;
    const start = requestBody(content).lastIndexOf(list);
    if (start >= 0)
      content = editRequestBody(content, [
        { start, end: start + list.length, text: "" },
      ]);
  }
  return content === message.content ? message : { ...message, content };
}

function restoreContent(
  original: ProcessableMessage["content"],
  sent: WireMessage["content"],
  received: WireMessage["content"],
  projectedContent: boolean
): ProcessableMessage["content"] {
  if (equal(sent, received)) return original;
  if (projectedContent) {
    // Native Base64Memo appends source/image pairs to the real user turn.
    // Keep the local prefix intact, including references and preview indices.
    const prefix =
      typeof sent === "string" ? [{ type: "text", text: sent }] : sent;
    if (
      !prefix ||
      !Array.isArray(received) ||
      !equal(prefix, received.slice(0, prefix.length))
    )
      throw new Error("VCP 返回的附件消息格式无效");
    const parts =
      typeof original === "string"
        ? [{ type: "text" as const, text: original }]
        : original;
    return [
      ...parts,
      ...received
        .slice(prefix.length)
        .map((part): LlmMessageContent =>
          part.type === "text" && typeof part.text === "string"
            ? { type: "text", text: part.text }
            : restoreMedia(part)
        ),
    ];
  }
  if (Array.isArray(original)) {
    const result = [...original]
      .reverse()
      .find((part) => part.type === "tool_result");
    if (result) {
      if (typeof received !== "string") throw new Error("VCP 工具结果格式无效");
      return original.map((part) =>
        part === result ? { ...result, toolResultContent: received } : part
      );
    }
  }
  const tools = Array.isArray(original)
    ? original.filter((part) => part.type === "tool_use")
    : [];
  if (
    Array.isArray(original) &&
    original.some(
      (part) => part.type === "reasoning" || (part.type === "text" && part.id)
    )
  ) {
    if (received === null) throw new Error("VCP 消息正文格式无效");
    const media = (Array.isArray(received) ? received : []).filter(
      (part) => part.type !== "text"
    );
    const sentMedia = (Array.isArray(sent) ? sent : []).filter(
      (part) => part.type !== "text"
    );
    if (!equal(sentMedia, media.slice(0, sentMedia.length)))
      throw new Error("VCP 返回的原有媒体顺序无效");
    const returnedBody =
      typeof received === "string"
        ? received
        : received
            .flatMap((part) =>
              part.type === "text" && typeof part.text === "string"
                ? [part.text]
                : []
            )
            .join("");
    const ordered = editRequestBody(
      original,
      describeTextReplacement(requestBody(original), returnedBody)
    );
    const additions = media.slice(sentMedia.length).map(restoreMedia);
    if (returnedBody && !original.some((part) => part.type === "text"))
      additions.unshift({ type: "text", text: returnedBody });
    return additions.length ? [...ordered, ...additions] : ordered;
  }
  if (typeof received === "string") {
    return tools.length
      ? [{ type: "text", text: received }, ...tools]
      : received;
  }
  if (!Array.isArray(received)) throw new Error("VCP 消息正文格式无效");
  // RAG merges text parts and can append Base64Memo images. Match existing media
  // by wire value so their AIO source types/metadata survive text-part merging.
  const nativeMedia = Array.isArray(original)
    ? original.filter(
        (part) =>
          !["text", "reasoning", "tool_use", "tool_result"].includes(part.type)
      )
    : [];
  const media = (Array.isArray(sent) ? sent : [])
    .filter((part) => part.type !== "text")
    .map((part, index) => ({ wire: part, native: nativeMedia[index] }));
  const content = received.map((part): LlmMessageContent => {
    if (part.type === "text" && typeof part.text === "string")
      return { type: "text", text: part.text };
    const index = media.findIndex((item) => equal(item.wire, part));
    if (index >= 0 && media[index].native)
      return media.splice(index, 1)[0].native;
    return restoreMedia(part);
  });
  return [...content, ...tools];
}

function restoreMedia(part: WirePart): LlmMessageContent {
  const image = part.image_url as { url?: unknown } | undefined;
  if (part.type === "image_url" && typeof image?.url === "string") {
    return { type: "image", imageBase64: image.url };
  }
  throw new Error(`VCP 返回了无法转换的媒体类型：${part.type}`);
}

function validateResponse(value: unknown, sent: WireMessage[]) {
  const received = (value as { messages?: WireMessage[] })?.messages;
  // Native RAG preserves message order and roles. Check that contract before
  // associating AIO's source/reasoning metadata with the returned content.
  if (
    !Array.isArray(received) ||
    received.length !== sent.length ||
    received.some(
      (message, i) =>
        !message ||
        message.role !== sent[i].role ||
        !equal(message.tool_calls, sent[i].tool_calls) ||
        !equal(message.tool_call_id, sent[i].tool_call_id)
    )
  )
    throw new Error("VCP 上下文桥返回消息格式无效");
  return received;
}

function restoreMessages(
  received: WireMessage[],
  original: ProcessableMessage[],
  projected: ProcessableMessage[],
  sent: WireMessage[]
) {
  return received.map((message, i) => {
    const source = original[i];
    const content = restoreContent(
      source.content,
      sent[i].content,
      message.content,
      projected[i] !== source
    );
    if (content === source.content) return source;
    const updated = {
      ...source,
      content,
      _vcpExpanded: true,
      _vcpOriginalLength: requestBody(source.content).length,
    };
    const previousContent = source.content;
    if (source._attachmentPreviews && Array.isArray(previousContent)) {
      updated._attachmentPreviews = source._attachmentPreviews.map(
        (preview) => ({
          ...preview,
          contentIndices: Array.isArray(content)
            ? preview.contentIndices
                .map((index) => content.indexOf(previousContent[index]))
                .filter((index) => index >= 0)
            : [],
        })
      );
    }
    invalidateRequestReplay(updated);
    return updated;
  });
}

// Tool exchanges move presets and extend history. Retain only changes to the
// content, so replay always uses this request's tool calls and metadata.
type LoopChange = Pick<
  ProcessableMessage,
  "role" | "sourceType" | "sourceId"
> & {
  before: WireMessage["content"];
  after: WireMessage["content"];
};

export interface LoopExpansion {
  hasDirective: boolean;
  environment: Pick<LoopChange, "sourceId" | "before" | "after">[];
  changes: LoopChange[];
}

// Unlike local clocks around a diary directive, environment templates are
// literal. An added or edited macro needs a new trip to the bridge.
function replayEnvironment(
  cached: LoopExpansion["environment"],
  environment: number[],
  messages: ProcessableMessage[],
  sent: WireMessage[]
): WireMessage[] | undefined {
  if (cached.length !== environment.length) return;
  if (!environment.length) return sent;
  const result = sent.slice();
  for (const [i, index] of environment.entries()) {
    const { sourceId, before, after } = cached[i];
    if (
      messages[index].sourceId !== sourceId ||
      !equal(sent[index].content, before)
    )
      return;
    result[index] = { ...sent[index], content: after };
  }
  return result;
}

function replayRecall(
  changes: LoopChange[],
  messages: ProcessableMessage[],
  sent: WireMessage[]
): WireMessage[] | undefined {
  const result = sent.slice();
  for (const { role, sourceType, sourceId, before, after } of changes) {
    const index = messages.findIndex(
      (message, i) =>
        result[i] === sent[i] &&
        message.role === role &&
        message.sourceType === sourceType &&
        (message.sourceId === sourceId ||
          (typeof sourceId === "string" &&
            typeof message.sourceId === "string" &&
            isVirtualPendingInputNode(sourceId) &&
            isVirtualPendingInputNode(message.sourceId) &&
            equal(sent[i].content, before))) &&
        (sourceId != null || equal(sent[i].content, before))
    );
    if (index < 0) return;
    const current = sent[index].content;
    let content = after;
    if (!equal(current, before)) {
      // Preserve local macros (e.g. the clock) around the expanded directives.
      if (
        typeof before !== "string" ||
        typeof after !== "string" ||
        typeof current !== "string"
      )
        return;
      const [edit] = describeTextReplacement(before, after);
      const needle = before.slice(edit.start, edit.end);
      const start = current.indexOf(needle);
      if (!needle || start < 0 || start !== current.lastIndexOf(needle)) return;
      content = editRequestBody(current, [
        { start, end: start + needle.length, text: edit.text },
      ]);
    }
    result[index] = { ...sent[index], content };
  }
  return result;
}

/** Keep the expanded history-tail memory ahead of this turn's growing tool log.
 * Run after bridge replay so the bridge still sees the original preset positions. */
function placeTurnMemory(
  { messages, agentConfig }: PipelineContext,
  turnUserId: string | undefined
) {
  if (!turnUserId) return;
  const { turnHistory, historyEnd } = memoryTurnBoundary(messages, turnUserId);
  if (turnHistory < 0) return;

  // A preset tied to a particular message or depth keeps its explicit position.
  // Only carry the automatic palette and VCP environment when they precede memory.
  const presets = new Map(agentConfig.presetMessages?.map((p) => [p.id, p]));
  const block: ProcessableMessage[] = [];
  for (let i = messages.length - 1; i > historyEnd; i--) {
    const message = messages[i];
    if (
      typeof message.sourceId !== "string" ||
      (message.sourceType !== "agent_preset" &&
        message.sourceType !== "anchor_injection")
    )
      continue;
    const preset = presets.get(message.sourceId);
    const anchor = preset?.injectionStrategy?.anchorTarget;
    if (anchor && anchor !== "chat_history") continue;
    const memory = message._vcpExpanded && preset?.type === VCP_MEMORY_SOURCE;
    const companion =
      message.sourceId === "auto-visual-theme" ||
      (message._vcpExpanded && preset?.type === VCP_ENVIRONMENT_SOURCE);
    if (memory || (block.length && companion)) {
      block.unshift(message);
      messages.splice(i, 1);
    }
  }
  if (block.length) messages.splice(turnHistory, 0, ...block);
}

export function createVcpContextProcessor({
  resolveContext,
  contextCache = new MemoryTurnCache<LoopExpansion>(),
}: VcpContextProcessorPorts): ContextProcessor {
  const forContext = contextCache.createScope();
  return {
    ...VCP_MEMORY_PROCESSOR,
    async execute(context) {
      const hasDirective = context.messages.some(carriesDirective);
      // Trust only isolated system messages created by the environment source.
      // A quoted placeholder in user input or a tool result is never an environment request.
      const environmentIds = new Set(
        context.agentConfig.presetMessages
          ?.filter(
            (message) =>
              message.type === VCP_ENVIRONMENT_SOURCE &&
              message.isEnabled !== false
          )
          .map((message) => message.id)
      );
      const environmentSlots = context.messages.flatMap((message, index) =>
        message.role === "system" &&
        message._preserveMessageBoundary &&
        typeof message.sourceId === "string" &&
        environmentIds.has(message.sourceId) &&
        /\{\{[^{}]+\}\}|\[\[VCPStaticFold::/i.test(requestBody(message.content))
          ? [index]
          : []
      );
      const hasEnvironment = environmentSlots.length > 0;
      if (!hasDirective && !hasEnvironment) return;
      const upstream = context.isVcpRequestChannel ?? context.isVcpTextChannel;
      if (upstream)
        context.messages = context.messages.map(markUpstreamInjections);
      if (context.previewPurpose === "statistics" || upstream) {
        context.sharedData.set("hasDeferredVcpMemory", true);
        context.logs.push({
          processorId: this.id,
          level: "info",
          message:
            context.previewPurpose === "statistics"
              ? "VCP 上下文将在发送时展开，当前 Token 为估算。"
              : "上下文指令待 VCP 服务端展开。",
        });
        return;
      }
      if (context.purpose === "compression") return;
      let finishTurn: (() => void) | undefined;
      let environmentFallback: ProcessableMessage[] | undefined;
      try {
        const model = context.agentConfig.modelId ?? "";
        const cache = forContext(context);
        const { userIndex } = memoryTurnBoundary(
          context.messages,
          cache.turnUserId
        );
        // Bridge indices are local to this retrieval. Keep an explicit mapping
        // back to the untouched model request, including for cache replay.
        const slots: number[] = [];
        const environment: number[] = [];
        const projected: ProcessableMessage[] = [];
        context.messages.forEach((message, slot) => {
          const isEnvironment = environmentSlots.includes(slot);
          const input =
            isEnvironment || carriesDirective(message)
              ? message
              : slot <= userIndex
                ? conversationMessage(message)
                : undefined;
          if (!input) return;
          if (isEnvironment) environment.push(projected.length);
          slots.push(slot);
          projected.push(recallMessage(input));
        });
        const original = slots.map((slot) => context.messages[slot]);
        const request = {
          model,
          messages: projected.map((message) => toCoreMessage(message)),
        };
        const sent = buildOpenAiCompatibleBody(request, undefined, {
          keepEmptyAssistant: true,
        }).messages as unknown as WireMessage[];
        if (sent.length !== projected.length)
          throw new Error("VCP 上下文桥消息数量与检索请求不一致");
        const restore = (received: WireMessage[]) => {
          const full = context.messages.slice();
          const restored = restoreMessages(received, original, projected, sent);
          slots.forEach((slot, i) => {
            full[slot] = restored[i];
          });
          return full;
        };
        let recall = cache.previous;
        if (cache.pending) {
          context.reportPreparation?.("正在等待本轮 VCP 上下文…");
          try {
            recall = (await abortable(cache.pending, context.signal)) ?? recall;
          } finally {
            context.reportPreparation?.("正在准备上下文…");
          }
        }
        const cached =
          recall &&
          replayEnvironment(recall.environment, environment, original, sent);
        if (recall && cached) {
          const replay =
            recall.hasDirective === hasDirective
              ? replayRecall(recall.changes, original, cached)
              : undefined;
          context.signal?.throwIfAborted();
          if (replay || (!hasDirective && recall.hasDirective)) {
            context.messages = restore(replay ?? cached);
            if (replay) {
              cache.remember(recall);
              placeTurnMemory(context, cache.turnUserId);
            }
            return;
          }
          // A fresh recall still needs the literal template (e.g. TransBase64+).
          if (hasEnvironment) environmentFallback = restore(cached);
        }
        finishTurn = cache.beginTurn();
        context.reportPreparation?.(
          hasEnvironment ? "正在加载 VCP 上下文…" : "正在召回 VCP 记忆…"
        );
        let value: unknown;
        try {
          value = await runContextOperation(context, () =>
            resolveContext(
              {
                messages: structuredClone(sent),
                ...(hasEnvironment ? { model, environment } : {}),
              },
              context.signal
            )
          );
        } finally {
          context.reportPreparation?.("正在准备上下文…");
        }
        const received = validateResponse(value, sent);
        context.messages = restore(received);
        if (
          hasEnvironment &&
          !(value as { environmentResolved?: boolean }).environmentResolved
        ) {
          if (environmentFallback) {
            for (const i of environmentSlots)
              context.messages[i] = environmentFallback[i];
          }
          context.sharedData.set("hasDeferredVcpMemory", true);
          context.logs.push({
            processorId: this.id,
            level: "warn",
            message: environmentFallback
              ? "已沿用本轮 VCP 环境，请更新上下文桥并刷新工具清单。"
              : "VCP 环境宏未展开，请更新上下文桥并刷新工具清单。",
          });
        } else {
          cache.remember({
            hasDirective,
            environment: environment.map((i) => ({
              sourceId: original[i].sourceId,
              before: sent[i].content,
              after: received[i].content,
            })),
            changes: original.flatMap(({ role, sourceType, sourceId }, i) =>
              original[i] === context.messages[slots[i]] ||
              environment.includes(i)
                ? []
                : [
                    {
                      role,
                      sourceType,
                      sourceId,
                      before: sent[i].content,
                      after: received[i].content,
                    },
                  ]
            ),
          });
          placeTurnMemory(context, cache.turnUserId);
        }
      } catch (error) {
        context.signal?.throwIfAborted();
        if (error instanceof Error && error.name === "AbortError") throw error;
        if (environmentFallback) context.messages = environmentFallback;
        context.sharedData.set("hasDeferredVcpMemory", true);
        context.logs.push({
          processorId: this.id,
          level: "warn",
          message: environmentFallback
            ? "VCP 记忆加载失败，已沿用本轮环境；请检查连接和上下文桥后重试"
            : hasEnvironment
              ? "VCP 环境未加载，已保留原始上下文；请检查连接和上下文桥后重试"
              : "VCP 记忆未加载，已保留原始上下文；请检查连接和 VCP 上下文桥接器后重试",
          details: {
            error: error instanceof Error ? error.message : String(error),
          },
        });
      } finally {
        finishTurn?.();
      }
    },
  };
}
