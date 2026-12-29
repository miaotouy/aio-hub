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

import { needsMediaCheck } from "../../../../shared/media-formats";
import { needsAnimationCheck } from "../../../../shared/animated-image";
import { effectiveChatHistory } from "../../../../shared/chat/effective-history";
import {
  getMessageText,
  getMessageReasoning,
  normalizeMessageParts,
  replaceMessageText,
} from "../../../../shared/chat/content";
import { BUILTIN_CONTEXT_PROCESSORS } from "../../../../shared/chat/pipeline/processor-catalogue";
import { transformContent } from "../../../../shared/content-transform";
import type { ContextTokenPorts } from "../../../../shared/chat/pipeline/ports";
import {
  agentImageUnavailable,
  isAgentImageDelivery,
  mediaReferences,
  mediaReferenceList,
} from "../../image-references";
import { isDeepSeekReasoningArtifact } from "../../../../llm-apis/adapters/deepseek/reasoning-artifacts";
import { formatFencedText } from "../../../../shared/chat/fenced-text";
import {
  describeNativeHistory,
  matchesNativeExchange,
} from "../../../../shared/chat/native-tool-history";
import { mergeVcpResponseHistory } from "../../../../shared/chat/tool-calling/vcp-history-replay";
import { transformVcpTextOutsideBatches } from "../../../../utils/vcpToolBatch";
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
  type PipelineAttachment,
  fromAsset,
  fromLocalMedia,
  fromVirtualTextAttachment,
} from "../../../../shared/chat/pipeline-attachment";

import type { ContextLogger } from "../../../../shared/chat/pipeline/ports";
import type { Asset } from "../../../../types/asset-management";

/** Original processor implementation, with execution-owner services. */
export function createSessionLoader({
  logger,
  getContextTokenCalculator,
  getAssetById,
}: {
  logger: ContextLogger;
  getAssetById?: (id: string) => Promise<Asset | null>;
} & Partial<Pick<ContextTokenPorts, "getContextTokenCalculator">>) {
  // 历史快照可能仍按容器标记媒体。先纠正本次请求的副本，再生成引用、选择转写或视频工具。
  async function refreshMedia(attachments: PipelineAttachment[]) {
    if (!getAssetById) return;
    for (const attachment of attachments) {
      if (attachment.source.kind !== "asset-library") continue;
      if (
        needsAnimationCheck(attachment.mimeType, attachment.metadata?.animated)
      ) {
        // Old messages retain their original asset snapshots. Only enrich this request.
        const current = await getAssetById(attachment.id).catch((error) => {
          if (error?.name === "AbortError") throw error;
          logger.warn("读取动图标记失败，沿用原附件信息", {
            assetId: attachment.id,
            error,
          });
          return null;
        });
        if (
          current?.path === attachment.source.path &&
          current.metadata?.animated
        )
          attachment.metadata = { ...attachment.metadata, animated: true };
        continue;
      }
      if (!needsMediaCheck(attachment.mimeType, attachment.name)) continue;
      const current = await getAssetById(attachment.id);
      if (
        current?.path === attachment.source.path &&
        (current.type === "audio" || current.type === "video")
      ) {
        attachment.type = current.type;
        attachment.mimeType = current.mimeType;
      }
    }
  }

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

  const DEFAULT_THINK_TAG_NAMES = ["think", "guguthink"];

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

    // 收集祖先后统一应用摘要的有效历史投影。
    while (currentId) {
      const node: ChatMessageNode | undefined = session.nodes?.[currentId];
      if (!node) {
        logger.warn("提取历史记录中断：找不到节点", { nodeId: currentId });
        break;
      }

      // 根节点（通常是 system prompt）不应包含在历史记录中
      if (node.parentId) {
        history.push(node);
      }
      currentId = node.parentId;
    }
    return effectiveChatHistory(history.reverse());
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
      const selectedIds = context.sharedData.get("compressionSelectedIds") as
        Set<string> | undefined;
      const historyNodes = getBranchHistory(detail, previewTargetNodeId).filter(
        (node) => !selectedIds || selectedIds.has(node.id)
      );

      const { convertHtmlToMd, htmlToMdLastMessages } = context.settings
        .contextOptimization || {
        convertHtmlToMd: false,
        htmlToMdLastMessages: 5,
      };

      const convertToolRoleToUser =
        context.agentConfig?.toolCallConfig?.convertToolRoleToUser ?? true;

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
          (exchange.display.reasoning === undefined ||
            exchange.display.reasoning === getMessageReasoning(node)) &&
          exchange.display.result === getMessageText(resultNode) &&
          matchesNativeExchange(node, resultNode) &&
          exchange.messages?.length >= 2 &&
          exchange.messages[0]?.role === "assistant" &&
          exchange.messages
            .slice(1)
            .every((message) => message?.role === "tool")
        ) {
          const media = (resultNode.localMedia ?? []).map(fromLocalMedia);
          const attachments = media.filter(
            (item) => item.agentImageResult !== "receipt"
          );
          await refreshMedia(attachments);
          const refs = mediaReferences(media);
          // One slot keeps depth injection, role merging and truncation outside the group.
          messages.push({
            role: "tool",
            _historyRole: "tool",
            sourceType: "session_history",
            sourceId: resultNode.id,
            content: attachments.length
              ? mediaReferenceList(refs.filter((ref) => !ref.receipt))
              : [body, exchange.display.result].filter(Boolean).join("\n\n"),
            nativeToolExchange: attachments.length
              ? { ...exchange, appendAttachments: true }
              : exchange,
            ...(attachments.length ? { _attachments: attachments } : {}),
            _mediaReferences: refs,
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
        await refreshMedia(libraryAttachments);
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
          try {
            let converted = cached?.content;
            if (converted === undefined) {
              converted = transformVcpTextOutsideBatches(
                finalContent,
                (outside) =>
                  transformContent(outside, {
                    format: "markdown",
                    purpose: "context",
                    thinkTagNames,
                  }).trim()
              );
              rememberConvertedHtml(cacheKey, converted);
            } else {
              htmlConversionCache.delete(cacheKey);
              htmlConversionCache.set(cacheKey, cached!);
            }
            if (converted !== finalContent && getContextTokenCalculator) {
              const calculator = getContextTokenCalculator(context);
              const modelId = context.agentConfig.modelId || "";
              const [before, after] = await Promise.all([
                calculator.calculateTokens(finalContent, modelId),
                calculator.calculateTokens(converted, modelId),
              ]);
              context.signal?.throwIfAborted();
              if (after.count < before.count) finalContent = converted;
            }
          } catch (error) {
            context.signal?.throwIfAborted();
            logger.warn("HTML 转 Markdown 失败", { error, nodeId: node.id });
          }
        }

        // Add boundaries after HTML conversion so role merging keeps the summary distinct.
        const nativeHistory = describeNativeHistory(node, nodes, resultNode);
        if (nativeHistory)
          finalContent = (
            node.role === "tool"
              ? [nativeHistory, finalContent]
              : [finalContent, nativeHistory]
          )
            .filter(Boolean)
            .join("\n\n");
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
        await refreshMedia(attachments);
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
