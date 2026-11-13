// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { JsonValue } from "../../../../shared/runtime/tools";
import { buildOpenAiCompatibleBody } from "@aiohub/llm-core";
import { toCoreMessage } from "../../../../llm-apis/adapters/openai/chat-executor";
import type { LlmMessageContent } from "../../../../llm-apis/types";
import type { ProcessableMessage } from "../../../../shared/chat/context";
import type { ContextProcessor } from "../../../../shared/chat/pipeline/types";
import { BUILTIN_CONTEXT_PROCESSORS } from "../../../../shared/chat/pipeline/processor-catalogue";
import { runContextOperation } from "../runContextOperation";

// This gate only avoids contacting VCP for ordinary chats. RAG owns interpretation,
// including which roles/prefixes carry directives and how modifiers are applied.
const DIRECTIVE =
  /\[\[[^\]]*(?:日记本|知识库|VCP元思考|AIMemo=True|VCPTimeLine)[^\]]*\]\]|<<[^>]*日记本[^>]*>>|《《[^》]*(?:日记本|知识库)[^》]*》》|\{\{[^}]*日记本[^}]*\}\}/;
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
        (part) => !["text", "tool_use", "tool_result"].includes(part.type)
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
    const image = part.image_url as { url?: unknown } | undefined;
    if (part.type === "image_url" && typeof image?.url === "string") {
      return { type: "image", imageBase64: image.url };
    }
    throw new Error(`VCP 返回了无法转换的媒体类型：${part.type}`);
  });
  return [...content, ...tools];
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
  return received.map((message, i) => ({
    ...original[i],
    content: restoreContent(
      original[i].content,
      sent[i].content,
      message.content
    ),
  }));
}

export function createVcpContextProcessor({
  resolveContext,
}: VcpContextProcessorPorts): ContextProcessor {
  return {
    ...BUILTIN_CONTEXT_PROCESSORS.vcpContextProcessor,
    async execute(context) {
      if (context.isVcpTextChannel) return;
      const hasDirective = context.messages.some((message) =>
        DIRECTIVE.test(
          typeof message.content === "string"
            ? message.content
            : message.content
                .filter((part) => part.type === "text")
                .map((part) => part.text)
                .join("")
        )
      );
      if (!hasDirective) return;
      try {
        const model = context.agentConfig.modelId ?? "";
        const sent = buildOpenAiCompatibleBody({
          model,
          messages: context.messages.map((message) =>
            toCoreMessage(message, model)
          ),
        }).messages as unknown as WireMessage[];
        const value = await runContextOperation(context, () =>
          resolveContext({ messages: structuredClone(sent) }, context.signal)
        );
        context.messages = restoreMessages(value, context.messages, sent);
      } catch (error) {
        context.signal?.throwIfAborted();
        if (error instanceof Error && error.name === "AbortError") throw error;
        context.logs.push({
          processorId: this.id,
          level: "warn",
          message:
            "VCP 记忆未加载，已保留原始上下文；请检查连接和 AIOContextBridge 插件后重试",
          details: {
            error: error instanceof Error ? error.message : String(error),
          },
        });
      }
    },
  };
}
