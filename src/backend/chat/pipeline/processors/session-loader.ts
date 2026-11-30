// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import {
  getMessageText,
  getMessageReasoning,
  normalizeMessageParts,
  replaceMessageText,
} from "../../../../shared/chat/content";
import { BUILTIN_CONTEXT_PROCESSORS } from "../../../../shared/chat/pipeline/processor-catalogue";
import TurndownService from "turndown";
import {
  agentImageUnavailable,
  isAgentImageDelivery,
  mediaReferences,
  mediaReferenceList,
  replayMediaAttachment,
  toolMediaReferences,
} from "../../image-references";
import { isDeepSeekReasoningArtifact } from "../../../../llm-apis/adapters/deepseek/reasoning-artifacts";
import { formatFencedText } from "../../../../shared/chat/fenced-text";
import { mergeVcpResponseHistory } from "../../../../shared/chat/tool-calling/vcp-history-replay";
import { projectToolReplyHistory } from "../../../../shared/chat/tool-reply-recovery";
import type {
  ContextProcessor,
  PipelineContext,
} from "../../../../shared/chat/pipeline/types";
import type { ProcessableMessage } from "../../../../shared/chat/context";
import type { ChatMessageNode } from "../../../../shared/chat/types/message";
import type { ChatSessionDetail } from "../../../../shared/chat/session";
import type { LlmThinkRule } from "../../../../shared/rich-text/types";
import {
  fromAsset,
  fromLocalMedia,
  fromVirtualTextAttachment,
} from "../../../../shared/chat/pipeline-attachment";

import type { ContextLogger } from "../../../../shared/chat/pipeline/ports";

/** Original processor implementation, with execution-owner services. */
export function createSessionLoader({ logger }: { logger: ContextLogger }) {
  // Cache only pure conversion output; per-message metadata and attachments remain fresh.
  const htmlConversionCache = new Map<
    string,
    { content: string; chars: number }
  >();
  let cachedHtmlChars = 0;
  const MAX_HTML_CACHE_CHARS = 8 * 1024 * 1024;

  function rememberConvertedHtml(key: string, content: string): void {
    const chars = key.length + content.length;
    if (chars > MAX_HTML_CACHE_CHARS) return;
    while (
      htmlConversionCache.size >= 256 ||
      cachedHtmlChars + chars > MAX_HTML_CACHE_CHARS
    ) {
      const oldest = htmlConversionCache.entries().next().value;
      if (!oldest) break;
      htmlConversionCache.delete(oldest[0]);
      cachedHtmlChars -= oldest[1].chars;
    }
    htmlConversionCache.set(key, { content, chars });
    cachedHtmlChars += chars;
  }

  function createContextTurndownService(): TurndownService {
    const turndownService = new TurndownService({
      headingStyle: "atx",
      codeBlockStyle: "fenced",
      emDelimiter: "*",
    });
    // 保持某些可能对模型理解有帮助的标签
    turndownService.keep(["del", "ins", "sub", "sup"]);

    // 完全禁用 Markdown 转义：这些内容是给 AI 消费的上下文，不需要防止 Markdown 误解析
    // turndown 默认会把 * _ [ ] 等字符都加反斜杠（如 **text** → \*\*text\*\*），
    // 这在 AI 场景下纯粹浪费 token，直接返回原字符串即可
    turndownService.escape = (str: string) => str;
    return turndownService;
  }

  /** 默认需要保护的思考块标签名（当 agent 未配置时使用） */
  const DEFAULT_THINK_TAG_NAMES = ["think", "guguthink"];

  /**
   * 保护思考块不被 HTML→Markdown 转换破坏。
   *
   * 将 `<think>...</think>` 等思考块替换为唯一占位符，
   * 返回替换后的字符串和一个还原函数。
   * 同时处理未闭合的思考块（流式中断场景）。
   */
  function protectThinkBlocks(
    content: string,
    thinkTagNames: string[]
  ): { text: string; restore: (s: string) => string } {
    if (thinkTagNames.length === 0) {
      return { text: content, restore: (s) => s };
    }

    const placeholders: Array<{ placeholder: string; original: string }> = [];
    let result = content;

    // 构建匹配正则：匹配闭合的 <tag>...</tag> 和未闭合的 <tag>...（到字符串末尾）
    const tagPattern = thinkTagNames
      .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join("|");
    // 先匹配闭合标签，再匹配未闭合标签（贪心到末尾）
    const regex = new RegExp(
      `<(${tagPattern})(\\s[^>]*)?>([\\s\\S]*?)<\\/\\1>|<(${tagPattern})(\\s[^>]*)?>([\\s\\S]*)$`,
      "gi"
    );

    result = result.replace(regex, (match) => {
      const id = `__THINK_BLOCK_${placeholders.length}_${Date.now()}__`;
      placeholders.push({ placeholder: id, original: match });
      return id;
    });

    const restore = (s: string): string => {
      let restored = s;
      for (const { placeholder, original } of placeholders) {
        restored = restored.replace(placeholder, original);
      }
      return restored;
    };

    return { text: result, restore };
  }

  /**
   * 对 turndown 输出的 Markdown 进行后处理，清理结构问题以节约 token。
   * - 合并连续空行为单个空行
   * - 移除 HTML 注释
   * - 清理行尾多余空白
   * - 移除残留的空链接/空图片标签
   */
  function postProcessMarkdown(md: string): string {
    return (
      md
        // 移除 HTML 注释 <!-- ... -->
        .replace(/<!--[\s\S]*?-->/g, "")
        // 移除残留的空链接 []() 和空图片 ![]()
        .replace(/!?\[]\(\s*\)/g, "")
        // 清理行尾空白（保留换行本身）
        .replace(/[ \t]+$/gm, "")
        // 合并 3 个及以上连续换行为 2 个（即一个空行）
        .replace(/\n{3,}/g, "\n\n")
        // 去除首尾多余空白
        .trim()
    );
  }

  /**
   * 从会话的树状结构中提取指定终点所在分支的线性历史记录。
   * @param session - 聊天会话对象
   * @param leafNodeId - 可选的历史终点；未传时使用当前活动叶节点
   * @returns 线性消息节点数组
   */
  function getBranchHistory(
    session: ChatSessionDetail,
    leafNodeId?: string | null
  ): ChatMessageNode[] {
    const history: ChatMessageNode[] = [];
    let currentId: string | null = leafNodeId || session.activeLeafId || null;

    // 1. 收集被压缩节点 ID (这些节点应该被隐藏)
    const hiddenNodeIds = new Set<string>();

    // 第一遍遍历：收集 hiddenNodeIds
    // 注意：我们需要从叶子往上遍历，因为摘要节点通常在被压缩节点之后（或作为其子节点）
    // 但在这个树结构中，Summary 节点是 LastCompressedNode 的子节点。
    // 所以从终点节点往上遍历时，会先遇到 Summary 节点。
    let tempId: string | null = currentId;
    while (tempId) {
      const node: ChatMessageNode = (session.nodes || {})[tempId];
      if (!node) break;

      if (node.metadata?.isCompressionNode && node.isEnabled !== false) {
        const compressedIds = node.metadata.compressedNodeIds || [];
        compressedIds.forEach((id: string) => hiddenNodeIds.add(id));
      }
      tempId = node.parentId;
    }

    // 2. 第二遍遍历：构建历史记录并过滤
    while (currentId) {
      const node: ChatMessageNode | undefined = session.nodes?.[currentId];
      if (!node) {
        logger.warn("提取历史记录中断：找不到节点", { nodeId: currentId });
        break;
      }

      // 如果是被隐藏的节点，跳过
      // 注意：Summary 节点本身不应该被过滤（除非它也被另一个 Summary 压缩了）
      if (hiddenNodeIds.has(node.id)) {
        currentId = node.parentId;
        continue;
      }

      // 根节点（通常是 system prompt）不应包含在历史记录中
      if (node.parentId) {
        history.push(node);
      }
      currentId = node.parentId;
    }
    return history.reverse();
  }

  const sessionLoader: ContextProcessor = {
    ...BUILTIN_CONTEXT_PROCESSORS.sessionLoader,
    execute: async (context: PipelineContext) => {
      if (!context.detail) {
        const message = "上下文中缺少 session 详情对象，已跳过。";
        logger.warn(message, { context });
        context.logs.push({
          processorId: "primary:session-loader",
          level: "warn",
          message,
        });
        return;
      }

      const previewTargetNodeId = context.sharedData.get(
        "contextPreviewTargetNodeId"
      ) as string | undefined;
      const nodes = projectToolReplyHistory(
        context.detail.nodes,
        previewTargetNodeId ?? context.detail.activeLeafId
      );
      const detail =
        nodes === context.detail.nodes
          ? context.detail
          : { ...context.detail, nodes };
      const historyNodes = getBranchHistory(detail, previewTargetNodeId);

      const { convertHtmlToMd, htmlToMdLastMessages } = context.settings
        .contextOptimization || {
        convertHtmlToMd: false,
        htmlToMdLastMessages: 5,
      };

      const convertToolRoleToUser =
        context.agentConfig?.toolCallConfig?.convertToolRoleToUser ?? true;

      let turndownService: TurndownService | null = null;
      // 收集需要保护的思考块标签名
      let thinkTagNames: string[] = [];
      if (convertHtmlToMd) {
        thinkTagNames = (context.agentConfig?.llmThinkRules || [])
          .filter(
            (rule: LlmThinkRule) => rule.kind === "xml_tag" && rule.tagName
          )
          .map((rule: LlmThinkRule) => rule.tagName);
        // 如果 agent 未配置思考块规则，使用默认标签名
        if (thinkTagNames.length === 0) {
          thinkTagNames = [...DEFAULT_THINK_TAG_NAMES];
        }
      }

      const thinkTagKey = JSON.stringify(thinkTagNames);
      let messages: ProcessableMessage[] = [];
      const historyCount = historyNodes.length;

      for (let i = 0; i < historyCount; i++) {
        const node = historyNodes[i];
        const nativeTurn = context.nativeToolTurn;
        if (nativeTurn?.replayNodeIds.has(node.id)) continue;
        const body = getMessageText(node);
        const resultNode = historyNodes[i + 1];
        const exchange = resultNode?.metadata?.nativeToolExchange;
        if (
          nativeTurn &&
          exchange &&
          node.role === "assistant" &&
          node.status === "complete" &&
          node.isEnabled !== false &&
          resultNode.role === "tool" &&
          resultNode.status === "complete" &&
          resultNode.isEnabled !== false &&
          resultNode.parentId === node.id &&
          exchange.target?.adapterId === nativeTurn.target.adapterId &&
          exchange.target.profileId === nativeTurn.target.profileId &&
          exchange.target.modelId === nativeTurn.target.modelId &&
          exchange.display?.assistant === body &&
          exchange.display.result === getMessageText(resultNode) &&
          exchange.messages?.length >= 2 &&
          exchange.messages[0]?.role === "assistant" &&
          exchange.messages
            .slice(1)
            .every((message) => message?.role === "tool")
        ) {
          const attachments = (resultNode.localMedia ?? [])
            .filter(replayMediaAttachment)
            .map(fromLocalMedia);
          // One slot keeps depth injection, role merging and truncation outside the group.
          messages.push({
            role: "tool",
            _historyRole: "tool",
            sourceType: "session_history",
            sourceId: resultNode.id,
            content: attachments.length
              ? ""
              : [body, exchange.display.result].filter(Boolean).join("\n\n"),
            nativeToolExchange: attachments.length
              ? { ...exchange, appendAttachments: true }
              : exchange,
            ...(attachments.length ? { _attachments: attachments } : {}),
            _mediaReferences: toolMediaReferences(resultNode),
          });
          i++;
          continue;
        }
        const parts = normalizeMessageParts(
          node.content,
          getMessageReasoning(node)
        );
        // Legacy, edited or foreign-model exchanges fall back to display history.
        const isNativeToolHistory = node.metadata?.toolCallFormat === "native";
        const artifacts = isNativeToolHistory
          ? undefined
          : node.metadata?.reasoningArtifacts?.map((artifact) => {
              if (!isDeepSeekReasoningArtifact(artifact)) return artifact;
              const profileId =
                artifact.channelTarget?.profileId ?? node.metadata?.profileId;
              const modelId =
                artifact.channelTarget?.modelId ?? node.metadata?.modelId;
              if (!profileId || !modelId) return artifact;
              // Keep ordinary replies intact when the same DeepSeek target will receive tools.
              const replay =
                nativeTurn?.target.adapterId === "openai-chat-completions" &&
                profileId === nativeTurn.target.profileId &&
                modelId === nativeTurn.target.modelId;
              return {
                ...artifact,
                channelTarget: { profileId, modelId },
                replayPolicy: replay
                  ? ("with_tool_calls" as const)
                  : artifact.replayPolicy,
              };
            });
        const hasState = artifacts?.some(
          (artifact) => artifact.replayPolicy !== "never"
        );
        const libraryAttachments = [
          ...(node.attachments?.map(fromAsset) ?? []),
          ...(node.localMedia?.map(fromLocalMedia) ?? []),
        ];
        const refs = mediaReferences(libraryAttachments);
        const attachments = [
          ...libraryAttachments.filter((attachment) => {
            if (attachment.agentImageResult === "receipt") return false;
            return !(
              isAgentImageDelivery(attachment) &&
              !context.capabilities?.vision &&
              !context.settings.transcription.enabled
            );
          }),
          ...(node.virtualAttachments?.map(fromVirtualTextAttachment) ?? []),
        ];
        const hasAttachments = attachments.length > 0;
        let finalContent = body;

        // Conversion settings decide eligibility on every build, even when output is cached.
        if (
          convertHtmlToMd &&
          !hasState &&
          !parts.some((part) => part.type === "reasoning" && part.text) &&
          historyCount - i > htmlToMdLastMessages &&
          /<[a-z][\s\S]*>/i.test(finalContent)
        ) {
          const cacheKey = thinkTagKey + "\0" + finalContent;
          const cached = htmlConversionCache.get(cacheKey);
          if (cached) {
            htmlConversionCache.delete(cacheKey);
            htmlConversionCache.set(cacheKey, cached);
            finalContent = cached.content;
          } else {
            try {
              turndownService ??= createContextTurndownService();
              const { text: safeContent, restore } = protectThinkBlocks(
                finalContent,
                thinkTagNames
              );
              const converted = postProcessMarkdown(
                turndownService.turndown(safeContent)
              );
              finalContent =
                restore(converted) +
                "\n[note: this message was converted from HTML to Markdown for context compression]";
              rememberConvertedHtml(cacheKey, finalContent);
            } catch (e) {
              logger.warn("HTML 转 Markdown 失败", {
                error: e,
                nodeId: node.id,
              });
            }
          }
        }

        // Add boundaries after HTML conversion so role merging keeps the summary distinct.
        if (node.metadata?.isCompressionNode) {
          finalContent = `\n[上下文摘要]\n${formatFencedText(finalContent)}\n`;
        }

        const visibleRefs = refs.filter((ref) => !ref.receipt);
        const missingReceiptIds = refs
          .filter((ref) => ref.receipt && !finalContent.includes(ref.id))
          .map((ref) => ref.id);
        if (missingReceiptIds.length)
          finalContent +=
            "\n\n" +
            JSON.stringify({
              success: true,
              count: missingReceiptIds.length,
              assetIds: missingReceiptIds,
            });
        finalContent += mediaReferenceList(visibleRefs);
        if (
          !context.capabilities?.vision &&
          !context.settings.transcription.enabled
        ) {
          for (const attachment of libraryAttachments) {
            if (isAgentImageDelivery(attachment))
              finalContent += agentImageUnavailable(attachment.name);
          }
        }

        let role = node.role;
        if (
          role === "tool" &&
          (isNativeToolHistory ||
            convertToolRoleToUser ||
            hasAttachments ||
            refs.length ||
            node.metadata?.vcpResponse?.kind === "tool")
        ) {
          role = "user";
        }

        const hasUpstreamToolResult =
          node.metadata?.vcpResponse?.kind === "assistant" &&
          node.childrenIds.some((id) => {
            const child = context.detail?.nodes?.[id];
            return (
              child?.metadata?.vcpResponse?.kind === "tool" &&
              child.metadata.vcpResponse.requestId ===
                node.metadata?.vcpResponse?.requestId
            );
          });
        const hasToolCalls = !!node.metadata?.toolCallsRequested?.length;
        const keepReasoning =
          role === "assistant" &&
          !isNativeToolHistory &&
          (hasToolCalls || hasUpstreamToolResult);
        const selected = replaceMessageText(
          parts.filter((part) => part.type === "text" || keepReasoning),
          "text",
          finalContent
        );
        if (
          !selected.some((part) => part.text.trim()) &&
          !hasAttachments &&
          !hasState &&
          !hasToolCalls &&
          !(
            context.toolDelivery?.hostedVcpCalls &&
            node.metadata?.hostedVcpBatches?.length
          )
        )
          continue;
        const useParts =
          (!finalContent && (hasState || hasToolCalls)) ||
          selected.length > 1 ||
          selected.some((part) => part.type === "reasoning");
        const processableMessage: ProcessableMessage = {
          role,
          _historyRole: node.role,
          content: useParts ? selected : finalContent,
          reasoningContent: keepReasoning
            ? getMessageReasoning(node) || undefined
            : undefined,
          reasoningArtifacts: finalContent === body ? artifacts : undefined,
          reasoningArtifactsDropped:
            (finalContent !== body && !!artifacts?.length) || undefined,
          sourceType: "session_history",
          sourceId: node.id,
          _attachments: attachments,
          _mediaReferences: refs.length ? refs : undefined,
          metadata: node.metadata,
        };
        messages.push(processableMessage);
      }

      if (
        context.isVcpTextChannel &&
        (context.toolDelivery?.hostedVcpCalls ||
          context.settings.uiPreferences?.mergeVcpHistory !== false)
      ) {
        messages = mergeVcpResponseHistory(
          messages,
          nodes,
          !!context.toolDelivery?.hostedVcpCalls,
          context.settings.uiPreferences?.mergeVcpHistory !== false
        );
      }

      // 处理待发送消息预览 (Pending Input)
      const pendingInput = context.sharedData.get("pendingInput");
      if (pendingInput) {
        const { VIRTUAL_NODE_PREFIX } =
          await import("../../../../shared/chat/context");
        const attachments = pendingInput.attachments?.map(fromAsset) ?? [];
        const refs = mediaReferences(attachments);
        messages.push({
          role: "user",
          content: (pendingInput.text ?? "") + mediaReferenceList(refs),
          sourceType: "session_history",
          sourceId: `${VIRTUAL_NODE_PREFIX}${Date.now()}`,
          _attachments: [
            ...attachments,
            ...(pendingInput.virtualAttachments?.map(
              fromVirtualTextAttachment
            ) ?? []),
          ],
          _mediaReferences: refs.length ? refs : undefined,
          _originalContent: pendingInput.originalText, // 用于预览 diff
        });
      }

      context.messages = messages;
      const message = `已加载 ${messages.length} 条历史消息。`;
      logger.info(message, { count: messages.length });
      context.logs.push({
        processorId: "primary:session-loader",
        level: "info",
        message,
      });
    },
  };

  return sessionLoader;
}
