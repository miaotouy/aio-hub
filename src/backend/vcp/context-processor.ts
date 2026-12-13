import { vcpMemoryDirective } from "../../shared/vcp/memory";
// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { JsonValue } from "../../shared/runtime/tools";
import { buildOpenAiCompatibleBody } from "@aiohub/llm-core";
import { toCoreMessage } from "../../llm-apis/adapters/openai/chat-executor";
import type { LlmMessageContent } from "../../llm-apis/types";
import type { ProcessableMessage } from "../../shared/chat/context";
import type { ContextProcessor } from "../../shared/chat/pipeline/types";
import {
  VCP_MEMORY_PROCESSOR,
  VCP_ENVIRONMENT_SOURCE,
} from "../../shared/vcp/agent-contribution";
import { describeTextReplacement } from "../../shared/chat/content";
import {
  editRequestBody,
  invalidateRequestReplay,
  requestBody,
} from "../../shared/chat/request-content";
import { runContextOperation } from "../chat/pipeline/runContextOperation";

// This gate only avoids contacting VCP for ordinary chats. RAG owns interpretation,
// including which roles/prefixes carry directives and how modifiers are applied.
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
  resolveContext(
    request: VcpContextRequest,
    signal?: AbortSignal
  ): Promise<unknown>;
}
const equal = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);

function restoreContent(
  original: ProcessableMessage["content"],
  sent: WireMessage["content"],
  received: WireMessage["content"]
): ProcessableMessage["content"] {
  if (equal(sent, received)) return original;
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

function restoreMessages(
  value: unknown,
  original: ProcessableMessage[],
  sent: WireMessage[]
) {
  const received = (value as { messages?: WireMessage[] })?.messages;
  // Native RAG preserves message order and roles. Check that contract before
  // associating AIO's source/reasoning metadata with the returned content.
  if (
    !Array.isArray(received) ||
    received.length !== original.length ||
    received.some(
      (message, i) =>
        !message ||
        message.role !== sent[i].role ||
        !equal(message.tool_calls, sent[i].tool_calls) ||
        !equal(message.tool_call_id, sent[i].tool_call_id)
    )
  )
    throw new Error("VCP 上下文桥返回消息格式无效");
  return received.map((message, i) => {
    const source = original[i];
    const content = restoreContent(
      source.content,
      sent[i].content,
      message.content
    );
    if (content === source.content) return source;
    const updated = { ...source, content, _vcpExpanded: true };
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

export function createVcpContextProcessor({
  resolveContext,
}: VcpContextProcessorPorts): ContextProcessor {
  return {
    ...VCP_MEMORY_PROCESSOR,
    async execute(context) {
      const hasDirective = context.messages.some((message) =>
        DIRECTIVE.test(requestBody(message.content))
      );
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
      const environment = context.messages.flatMap((message, index) =>
        message.role === "system" &&
        message._preserveMessageBoundary &&
        typeof message.sourceId === "string" &&
        environmentIds.has(message.sourceId) &&
        /\{\{[^{}]+\}\}|\[\[VCPStaticFold::/i.test(requestBody(message.content))
          ? [index]
          : []
      );
      const hasEnvironment = environment.length > 0;
      if (!hasDirective && !hasEnvironment) return;
      if (
        context.previewPurpose === "statistics" ||
        (context.isVcpRequestChannel ?? context.isVcpTextChannel)
      ) {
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
      try {
        const model = context.agentConfig.modelId ?? "";
        const request = {
          model,
          messages: context.messages.map((message) => toCoreMessage(message)),
        };
        const sent = buildOpenAiCompatibleBody(request, undefined, {
          keepEmptyAssistant: true,
        }).messages as unknown as WireMessage[];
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
        context.messages = restoreMessages(value, context.messages, sent);
        if (
          hasEnvironment &&
          !(value as { environmentResolved?: boolean }).environmentResolved
        ) {
          context.sharedData.set("hasDeferredVcpMemory", true);
          context.logs.push({
            processorId: this.id,
            level: "warn",
            message: "VCP 环境宏未展开，请更新上下文桥并刷新工具清单。",
          });
        }
      } catch (error) {
        context.signal?.throwIfAborted();
        if (error instanceof Error && error.name === "AbortError") throw error;
        context.sharedData.set("hasDeferredVcpMemory", true);
        context.logs.push({
          processorId: this.id,
          level: "warn",
          message: hasEnvironment
            ? "VCP 环境未加载，已保留原始上下文；请检查连接和上下文桥后重试"
            : "VCP 记忆未加载，已保留原始上下文；请检查连接和 VCP 上下文桥接器后重试",
          details: {
            error: error instanceof Error ? error.message : String(error),
          },
        });
      }
    },
  };
}
