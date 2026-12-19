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

import { requestText } from "../../../shared/chat/request-content";
import { ContextDependencyError } from "../../../shared/chat/context-errors";
import { resolveEffectiveImageMaxDimension } from "../../../shared/chat/image-dimensions";
import type { AttachmentLike } from "../../../shared/chat/pipeline-attachment";
import type { PipelineContext } from "../../../shared/chat/pipeline/types";
import type {
  ContextPreviewData,
  WorldbookEntryPreview,
} from "../../../shared/chat/context";
import type { Asset } from "@/types/asset-management";
import type { LlmProfile } from "@/types/llm-profiles";
import { usesClientVideo } from "../media-input";
import type { ProcessableMessage } from "../../../shared/chat/context";
import {
  STWorldbookPosition,
  type MatchedWorldbookEntry,
} from "../../../shared/worldbook/types";
import {
  isChatHistoryDisabled,
  ownsPresetSource,
  PRESET_SOURCE_ANCHORS,
} from "../../../shared/chat/anchors";

/**
 * 从已完成的管道上下文中构建用于 UI 展示的预览数据。
 * @param context - 已执行完毕的 PipelineContext。
 * @returns ContextPreviewData 对象。
 */
export interface PreviewBuilderPorts {
  getContextTokenCalculator(
    context: PipelineContext
  ): import("../../../shared/chat/pipeline/ports").ContextTokenCalculator;
  resolveAttachmentsBatch: ReturnType<
    typeof import("./attachment-resolution").createAttachmentResolution
  >["resolveAttachmentsBatch"];
  getAssetById(id: string): Promise<Asset | null>;
  transcription: Pick<
    import("./attachment-resolution").TranscriptionReadPorts,
    "getTranscriptionStatus"
  >;
  media: Pick<
    import("../../../shared/tokenizers/token-calculator-engine").TokenCalculatorEngine,
    "calculateVideoTokens" | "calculateAudioTokens"
  >;
}
export function createPreviewBuilder(ports: PreviewBuilderPorts) {
  const { getContextTokenCalculator, resolveAttachmentsBatch } = ports;
  async function buildPreviewDataFromContext(
    context: PipelineContext
  ): Promise<ContextPreviewData> {
    context.signal?.throwIfAborted();
    const tokenCalculatorService = getContextTokenCalculator(context);
    const {
      messages,
      index: sessionIndex,
      detail: sessionDetail,
      agentConfig,
      userProfile,
      timestamp,
    } = context;

    const presetMessages: ContextPreviewData["presetMessages"] = [];
    const chatHistory: ContextPreviewData["chatHistory"] = [];
    const explicitWorldbook = ownsPresetSource(
      agentConfig,
      PRESET_SOURCE_ANCHORS.WORLDBOOK
    );
    const deliveredWorldbookContent = new Map<string, string>();

    let totalCharCount = 0;
    let presetMessagesCharCount = 0;
    let chatHistoryCharCount = 0;
    let totalTokenCount = 0;
    let presetMessagesTokenCount = 0;
    let chatHistoryTokenCount = 0;
    /** 累计的纯文本 Token（不含媒体附件） */
    let textTokenCountAccum = 0;
    /** 累计的附件 Token（图片/视频/音频/文档等） */
    let attachmentTokenCountAccum = 0;
    let isEstimated = false;
    let tokenizerName: string | undefined = undefined;

    // Read the profile's persisted model snapshot. Preview code must not merge the
    // mutable global rules catalog back into an existing chat configuration.
    const profile = context.sharedData.get("profile") as LlmProfile | undefined;
    const videoAsReference = usesClientVideo(profile, agentConfig.modelId);
    const selectedModel = profile?.models?.find(
      (model) => model.id === agentConfig.modelId
    );
    const modelName = selectedModel?.name;
    // 获取转写设置和转写管理器（提升到外层避免重复调用）
    const transcriptionConfig = context.settings.transcription;
    const transcriptionManager = ports.transcription;
    const imageMaxDimension = resolveEffectiveImageMaxDimension(
      context.capabilities,
      agentConfig.parameters?.imageCompression
    );
    const imageTokenOptions =
      imageMaxDimension === undefined
        ? undefined
        : { maxImageDimension: imageMaxDimension };
    const requestAttachments = new Map(
      messages.flatMap((message) =>
        (message._attachments ?? []).map((asset) => [asset.id, asset] as const)
      )
    );
    const calculateImageAttachment = (attachment: AttachmentLike) =>
      tokenCalculatorService.calculateMessageTokens(
        "",
        agentConfig.modelId,
        [requestAttachments.get(attachment.id) ?? attachment],
        imageTokenOptions
      );

    // 计算每条消息的深度映射（用于判断强制转写）
    // 深度 = 总消息数 - 1 - 当前索引（最后一条消息深度为 0）
    const messageDepthMap = new Map<string | number, number>();

    // 找出所有会话历史消息，按顺序计算深度
    const historyMessages = messages.filter(
      (m) => m.sourceType === "session_history"
    );
    const totalHistoryCount = historyMessages.length;
    historyMessages.forEach((msg, idx) => {
      const depth = totalHistoryCount - 1 - idx;
      if (msg.sourceId !== undefined) {
        messageDepthMap.set(msg.sourceId, depth);
      }
    });

    // 递归处理消息函数
    const processMessage = async (msg: ProcessableMessage) => {
      context.signal?.throwIfAborted();
      // 递归处理合并消息
      if (msg.sourceType === "merged" && msg._mergedSources) {
        for (const subMsg of msg._mergedSources) {
          await processMessage(subMsg);
        }
        return;
      }

      // 提取纯文本内容，避免 Base64 污染
      const contentText = requestText(msg);
      const source = msg._snapshotIdentity;
      if (
        explicitWorldbook &&
        source?.type === "worldbook" &&
        typeof source.id === "string"
      ) {
        deliveredWorldbookContent.set(source.id, contentText);
        return;
      }
      const charCount = contentText.length;

      // 预设消息和注入消息的 token 计算（文本 + 预设附件）
      if (
        msg.sourceType === "agent_preset" ||
        msg.sourceType === "depth_injection" ||
        msg.sourceType === "anchor_injection"
      ) {
        const tokenResult = await tokenCalculatorService.calculateTokens(
          contentText,
          agentConfig.modelId
        );
        const textTokenCount = tokenResult.count;

        if (tokenResult.isEstimated) {
          isEstimated = true;
        }
        if (!tokenizerName && tokenResult.tokenizerName) {
          tokenizerName = tokenResult.tokenizerName;
        }

        // 处理预设附件的 token 估算
        let presetAttachmentTokenCount = 0;
        let presetAttachmentsData:
          ContextPreviewData["presetMessages"][0]["attachments"] | undefined;

        if (msg._attachments && msg._attachments.length > 0) {
          presetAttachmentsData = [];
          for (const attachment of msg._attachments) {
            let attachTokenCount: number | undefined;
            let isAttachmentEstimated = false;
            let error: string | undefined;

            if (attachment.type === "image") {
              const result = await calculateImageAttachment(attachment);
              attachTokenCount = result.count;
              isAttachmentEstimated = result.isEstimated;
            } else if (attachment.type === "video") {
              if (videoAsReference) attachTokenCount = 0;
              else if (attachment.metadata?.duration) {
                try {
                  attachTokenCount = ports.media.calculateVideoTokens(
                    attachment.metadata.duration
                  );
                } catch (e) {
                  if (e instanceof ContextDependencyError) throw e;
                  error =
                    e instanceof Error ? e.message : "视频 Token 计算异常";
                  isAttachmentEstimated = true;
                }
              } else {
                error = "缺少视频时长信息，无法精确计算";
                attachTokenCount = 500;
                isAttachmentEstimated = true;
              }
            } else if (attachment.type === "audio") {
              if (attachment.metadata?.duration) {
                try {
                  attachTokenCount = ports.media.calculateAudioTokens(
                    attachment.metadata.duration
                  );
                } catch (e) {
                  if (e instanceof ContextDependencyError) throw e;
                  error =
                    e instanceof Error ? e.message : "音频 Token 计算异常";
                  isAttachmentEstimated = true;
                }
              } else {
                error = "缺少音频时长信息，无法精确计算";
                attachTokenCount = 500;
                isAttachmentEstimated = true;
              }
            } else {
              error = "暂不支持此类型附件的 Token 计算";
              attachTokenCount = 500;
              isAttachmentEstimated = true;
            }

            if (attachTokenCount !== undefined) {
              presetAttachmentTokenCount += attachTokenCount;
            }
            if (isAttachmentEstimated) isEstimated = true;

            presetAttachmentsData.push({
              id: attachment.id,
              name: attachment.name,
              type: attachment.type,
              mimeType: attachment.mimeType,
              size: attachment.size,
              imageAnalysis: attachment.imageAnalysis,
              tokenCount: attachTokenCount,
              isEstimated: isAttachmentEstimated,
              error,
            });
          }
        }

        const totalPresetMsgTokens =
          textTokenCount + presetAttachmentTokenCount;

        presetMessages.push({
          role: msg.role === "tool" ? "assistant" : msg.role,
          content: contentText,
          originalContent: msg._originalContent,
          charCount: charCount,
          tokenCount: totalPresetMsgTokens,
          source: "agent_preset", // 简化来源
          index: typeof msg.sourceIndex === "number" ? msg.sourceIndex : -1,
          timestamp: msg._timestamp,
          userName: msg._userName,
          userIcon: msg._userIcon,
          name: msg._name,
          presetContributingParts: msg.presetContributingParts,
          attachments: presetAttachmentsData,
        });
        presetMessagesCharCount += charCount;
        presetMessagesTokenCount += totalPresetMsgTokens;
        totalCharCount += charCount;
        totalTokenCount += totalPresetMsgTokens;
        textTokenCountAccum += textTokenCount;
        attachmentTokenCountAccum += presetAttachmentTokenCount;
      } else if (msg.sourceType === "session_history") {
        // 会话历史消息：需要处理附件
        const sourceNodes = msg._mergedSources?.flatMap((source) => {
          const node = sessionDetail.nodes?.[source.sourceId as string];
          return node ? [node] : [];
        });
        const sourceNode = sourceNodes?.length
          ? {
              ...sourceNodes[0],
              attachments: sourceNodes.flatMap(
                (node) => node.attachments ?? []
              ),
              localMedia: sourceNodes.flatMap((node) => node.localMedia ?? []),
              virtualAttachments: sourceNodes.flatMap(
                (node) => node.virtualAttachments ?? []
              ),
            }
          : sessionDetail.nodes?.[msg.sourceId as string];
        if (!sourceNode) {
          // 回退到简单计算
          const tokenResult = await tokenCalculatorService.calculateTokens(
            contentText,
            agentConfig.modelId
          );
          const tokenCount = tokenResult.count;
          if (tokenResult.isEstimated) isEstimated = true;
          if (!tokenizerName && tokenResult.tokenizerName)
            tokenizerName = tokenResult.tokenizerName;

          chatHistory.push({
            role: msg.role,
            content: contentText,
            charCount: charCount,
            tokenCount: tokenCount,
            source: "session_history",
            nodeId: msg.sourceId as string,
            index: typeof msg.sourceIndex === "number" ? msg.sourceIndex : -1,
            agentName: undefined,
            agentDisplayName: undefined,
            agentIcon: undefined,
            userName: undefined,
            userDisplayName: undefined,
            userIcon: undefined,
            // 没有附件信息
          });
          chatHistoryCharCount += charCount;
          chatHistoryTokenCount += tokenCount;
          totalCharCount += charCount;
          totalTokenCount += tokenCount;
          textTokenCountAccum += tokenCount;
          return;
        }

        // 准备用于 Token 计算的消息内容
        // 注意：优先使用 msg.content（可能被 token-limiter 截断），而非 sourceNode.content（原始内容）
        // 这确保字符统计反映截断后的实际内容
        let combinedText = requestText(msg);
        const mediaAttachments: Asset[] = [];

        // 获取当前消息的深度
        const currentMessageDepth =
          messageDepthMap.get(msg.sourceId as string) ?? 0;

        if (sourceNode.attachments && sourceNode.attachments.length > 0) {
          // 关键修复：在解析前获取最新的 Asset 对象，确保能拿到转写结果
          const latestAssets = await Promise.all(
            sourceNode.attachments.map(async (asset: Asset) => {
              const latest = await ports.getAssetById(asset.id);
              return latest || asset;
            })
          );

          const resolvedResults = await resolveAttachmentsBatch(
            latestAssets,
            agentConfig.modelId,
            agentConfig.profileId,
            {
              messageDepth: currentMessageDepth,
            }
          );

          for (const result of resolvedResults) {
            if (result.type === "text" && result.content) {
              combinedText += result.content;
            } else {
              mediaAttachments.push(result.asset);
            }
          }
        }

        // 计算文本 token
        let textTokenCount = 0;
        let textIsEstimated = false;
        let textTokenizerName: string | undefined;
        if (combinedText) {
          const tokenResult = await tokenCalculatorService.calculateTokens(
            combinedText,
            agentConfig.modelId
          );
          textTokenCount = tokenResult.count;
          if (tokenResult.isEstimated) textIsEstimated = true;
          if (tokenResult.tokenizerName)
            textTokenizerName = tokenResult.tokenizerName;
        }

        // 计算媒体附件 token
        const attachmentsData: ContextPreviewData["chatHistory"][0]["attachments"] =
          [];
        let attachmentsTokenCount = 0;
        let attachmentsIsEstimated = false;

        for (const asset of mediaAttachments) {
          let tokenCount: number | undefined;
          let isAttachmentEstimated = false;
          let error: string | undefined;

          // 检查附件是否已有转写
          const hasTranscription =
            transcriptionManager.getTranscriptionStatus(asset) === "success";

          // 检查附件是否会因为消息深度被强制转写
          // 这意味着即使模型支持，也会使用转写内容
          const willForceTranscribe =
            transcriptionConfig.enabled &&
            transcriptionConfig.strategy === "smart" &&
            transcriptionConfig.forceTranscriptionAfter > 0 &&
            currentMessageDepth >=
              transcriptionConfig.forceTranscriptionAfter &&
            (asset.type === "image" ||
              asset.type === "audio" ||
              asset.type === "video");

          // 如果附件会被强制转写，但还没有转写内容，显示提示信息
          if (willForceTranscribe) {
            if (hasTranscription) {
              // 有转写，但由于某些原因（例如 resolveAttachmentContent 返回 media）没有被使用
              // 这是一个异常情况，理论上不应该发生
              error = "此附件因消息深度将使用转写，但转写未被正确应用";
            } else {
              error = "此附件因消息深度将被强制转写，但尚无转写内容";
            }
            isAttachmentEstimated = true;
          } else if (asset.type === "image") {
            const result = await calculateImageAttachment(asset);
            tokenCount = result.count;
            isAttachmentEstimated = result.isEstimated;
          } else if (asset.type === "video") {
            if (videoAsReference) tokenCount = 0;
            else if (asset.metadata?.duration) {
              try {
                tokenCount = ports.media.calculateVideoTokens(
                  asset.metadata.duration
                );
              } catch (e) {
                if (e instanceof ContextDependencyError) throw e;
                error = e instanceof Error ? e.message : "视频 Token 计算异常";
                isAttachmentEstimated = true;
              }
            } else {
              if (hasTranscription) {
                error = "缺少视频时长信息，但已有转写内容可用";
              } else {
                error = "缺少视频时长信息，无法计算";
              }
              isAttachmentEstimated = true;
            }
          } else if (asset.type === "audio") {
            if (asset.metadata?.duration) {
              try {
                tokenCount = ports.media.calculateAudioTokens(
                  asset.metadata.duration
                );
              } catch (e) {
                if (e instanceof ContextDependencyError) throw e;
                error = e instanceof Error ? e.message : "音频 Token 计算异常";
                isAttachmentEstimated = true;
              }
            } else {
              if (hasTranscription) {
                error = "缺少音频时长信息，但已有转写内容可用";
              } else {
                error = "缺少音频时长信息，无法计算";
              }
              isAttachmentEstimated = true;
            }
          } else {
            error = "暂不支持此类型附件的 Token 计算";
            isAttachmentEstimated = true;
          }

          if (tokenCount !== undefined) attachmentsTokenCount += tokenCount;
          if (isAttachmentEstimated) attachmentsIsEstimated = true;

          attachmentsData.push({
            id: asset.id,
            name: asset.name,
            type: asset.type,
            path: asset.path,
            importStatus: asset.importStatus,
            originalPath: asset.originalPath,
            size: asset.size,
            imageAnalysis: requestAttachments.get(asset.id)?.imageAnalysis,
            tokenCount,
            isEstimated: isAttachmentEstimated,
            metadata: asset.metadata,
            error,
          });
        }

        const totalNodeTokenCount = textTokenCount + attachmentsTokenCount;
        if (textIsEstimated || attachmentsIsEstimated) isEstimated = true;
        if (textTokenizerName && !tokenizerName)
          tokenizerName = textTokenizerName;

        chatHistory.push({
          role: msg.role,
          content: combinedText,
          charCount: combinedText.length,
          tokenCount: totalNodeTokenCount,
          source: "session_history",
          nodeId: msg.sourceId as string,
          index: typeof msg.sourceIndex === "number" ? msg.sourceIndex : -1,
          agentName: sourceNode.metadata?.agentName,
          agentDisplayName:
            sourceNode.metadata?.agentDisplayName ||
            sourceNode.metadata?.agentName,
          agentIcon: sourceNode.metadata?.agentIcon,
          userName: sourceNode.metadata?.userProfileName,
          userDisplayName:
            sourceNode.metadata?.userProfileDisplayName ||
            sourceNode.metadata?.userProfileName,
          userIcon: sourceNode.metadata?.userProfileIcon,
          isCompressionNode: sourceNode.metadata?.isCompressionNode,
          originalMessageCount: sourceNode.metadata?.originalMessageCount,
          // 虚拟待发送节点的宏展开原始内容
          pendingInputOriginal:
            sourceNode.metadata?.pendingInputOriginal || msg._originalContent,
          attachments: attachmentsData.length > 0 ? attachmentsData : undefined,
        });

        chatHistoryCharCount += combinedText.length;
        chatHistoryTokenCount += totalNodeTokenCount;
        totalCharCount += combinedText.length;
        totalTokenCount += totalNodeTokenCount;
        textTokenCountAccum += textTokenCount;
        attachmentTokenCountAccum += attachmentsTokenCount;
      } else {
        // 其他未知来源的消息，安全处理
        // 1. 计算文本 Token
        const tokenResult = await tokenCalculatorService.calculateTokens(
          contentText,
          agentConfig.modelId
        );
        let tokenCount = tokenResult.count;
        const textTokenForThisMsg = tokenCount;
        let attachmentTokenForThisMsg = 0;

        // 2. 计算附件 Token (如果有)
        // 优先使用 _attachments 中的元数据进行精确计算
        if (msg._attachments && msg._attachments.length > 0) {
          const resolvedResults = await resolveAttachmentsBatch(
            msg._attachments,
            agentConfig.modelId,
            agentConfig.profileId,
            {
              silent: true,
            }
          );

          for (const result of resolvedResults) {
            const asset = result.asset;
            let addedTokens = 0;
            try {
              if (asset.type === "image") {
                const result = await calculateImageAttachment(asset);
                addedTokens = result.count;
                if (result.isEstimated) isEstimated = true;
              } else if (
                asset.type === "video" &&
                !videoAsReference &&
                asset.metadata?.duration
              ) {
                addedTokens = ports.media.calculateVideoTokens(
                  asset.metadata.duration
                );
              } else if (asset.type === "audio" && asset.metadata?.duration) {
                addedTokens = ports.media.calculateAudioTokens(
                  asset.metadata.duration
                );
              } else if (asset.type === "document") {
                // 文档类型通常作为 base64 发送，Token 取决于大小或内容
                // 这里暂时使用固定估算值，直到有更好的计算方法
                addedTokens = 500;
                isEstimated = true;
              }
            } catch (e) {
              if (e instanceof ContextDependencyError) throw e;
              // 计算失败，回退到估算
              addedTokens = 500;
              isEstimated = true;
            }
            tokenCount += addedTokens;
            attachmentTokenForThisMsg += addedTokens;
          }
        }

        if (tokenResult.isEstimated) isEstimated = true;
        if (!tokenizerName && tokenResult.tokenizerName)
          tokenizerName = tokenResult.tokenizerName;

        totalCharCount += charCount;
        totalTokenCount += tokenCount;
        textTokenCountAccum += textTokenForThisMsg;
        attachmentTokenCountAccum += attachmentTokenForThisMsg;
        // 不加入 presetMessages 或 chatHistory
      }
    };

    // 串行执行以保证顺序
    let lastUpdate = -Infinity;
    for (const [index, msg] of messages.entries()) {
      if (context.reportPreparation && performance.now() - lastUpdate >= 150) {
        lastUpdate = performance.now();
        context.reportPreparation(
          `正在统计消息和附件的 Token（${index + 1}/${messages.length}）…`
        );
      }
      await processMessage(msg);
    }

    // 从 sharedData 中获取 token-limiter 的统计信息
    const tokenLimiterStats = context.sharedData.get("tokenLimiterStats");

    // 从 sharedData 中获取激活的世界书条目
    const activatedWorldbookEntries = context.sharedData.get(
      "activatedWorldbookEntries"
    ) as MatchedWorldbookEntry[] | undefined;

    // 构建世界书预览数据
    const worldbookEntries: WorldbookEntryPreview[] = [];
    let worldbookCharCount = 0;
    let worldbookTokenCount = 0;
    const historyDisabled = isChatHistoryDisabled(agentConfig.presetMessages);

    if (activatedWorldbookEntries && activatedWorldbookEntries.length > 0) {
      context.reportPreparation?.("正在统计世界书条目的 Token…");
      for (const matched of activatedWorldbookEntries) {
        const entry = matched.raw;
        if (historyDisabled && entry.position === STWorldbookPosition.Depth)
          continue;
        const content = explicitWorldbook
          ? deliveredWorldbookContent.get(
              `${matched.worldbookName}:${entry.uid}`
            )
          : entry.content;
        if (content === undefined) continue;
        const charCount = content.length;

        // 计算 Token（简单估算）
        const tokenResult = await tokenCalculatorService.calculateTokens(
          content,
          agentConfig.modelId
        );
        const tokenCount = tokenResult.count;

        if (tokenResult.isEstimated) {
          isEstimated = true;
        }
        if (!tokenizerName && tokenResult.tokenizerName) {
          tokenizerName = tokenResult.tokenizerName;
        }

        worldbookEntries.push({
          uid: entry.uid,
          comment: entry.comment,
          content,
          charCount,
          tokenCount,
          worldbookName: matched.worldbookName,
          matchedKeys: matched.matchedKeys,
          keys: entry.key,
          keysecondary: entry.keysecondary,
          position: entry.position,
          depth: entry.depth,
          order: entry.order,
          constant: entry.constant,
          role: entry.role,
        });

        worldbookCharCount += charCount;
        worldbookTokenCount += tokenCount;
      }

      // 将世界书消耗计入总计，确保占比分析图表准确
      totalCharCount += worldbookCharCount;
      totalTokenCount += worldbookTokenCount;
      textTokenCountAccum += worldbookTokenCount;
    }

    context.signal?.throwIfAborted();
    return {
      presetMessages,
      presetConditionSkips: context.sharedData.get("presetConditionSkips"),
      presetToolWarnings: context.sharedData.get("presetToolWarnings"),
      chatHistory,
      // 原生调用与回执共用一个历史位置；协议级展开由 nativeRequestMessages 提供。
      finalMessages: messages.map((msg) => {
        if (!msg.nativeToolExchange) return msg;
        const { nativeToolExchange, ...entry } = msg;
        if (nativeToolExchange.appendAttachments && msg.sourceId) {
          const display =
            sessionDetail.nodes[msg.sourceId]?.metadata?.nativeToolExchange
              ?.display;
          if (display) {
            const text = [display.assistant, display.result]
              .filter(Boolean)
              .join("\n\n");
            entry.content =
              typeof msg.content === "string"
                ? [text, msg.content].filter(Boolean).join("\n\n")
                : [...msg.content, { type: "text", text }];
          }
        }
        return entry;
      }),
      worldbookEntries:
        worldbookEntries.length > 0 ? worldbookEntries : undefined,
      statistics: {
        totalCharCount,
        presetMessagesCharCount,
        chatHistoryCharCount,
        messageCount: messages.length,
        totalTokenCount,
        presetMessagesTokenCount,
        chatHistoryTokenCount,
        textTokenCount: textTokenCountAccum,
        attachmentTokenCount:
          attachmentTokenCountAccum > 0 ? attachmentTokenCountAccum : undefined,
        isEstimated,
        tokenizerName,
        truncatedMessageCount: tokenLimiterStats?.truncatedCount,
        savedTokenCount: tokenLimiterStats?.savedTokens,
        savedCharCount: tokenLimiterStats?.savedChars,
        originalCharCount: tokenLimiterStats?.originalTotalChars,
        worldbookEntryCount:
          worldbookEntries.length > 0 ? worldbookEntries.length : undefined,
        worldbookCharCount:
          worldbookCharCount > 0 ? worldbookCharCount : undefined,
        worldbookTokenCount:
          worldbookTokenCount > 0 ? worldbookTokenCount : undefined,
      },
      agentInfo: {
        id: agentConfig.id,
        name: agentConfig.name,
        displayName: agentConfig.displayName,
        icon: agentConfig.icon,
        profileId: agentConfig.profileId,
        profileName: profile?.name,
        userProfileId: agentConfig.userProfileId || undefined,
        providerType: profile?.type,
        modelId: agentConfig.modelId,
        modelName: modelName,
        modelIcon: selectedModel?.icon,
        virtualTimeConfig: agentConfig.virtualTimeConfig,
      },
      parameters: agentConfig.parameters,
      targetTimestamp: timestamp,
      sessionIndex,
      sessionDetail,
      userInfo: userProfile
        ? {
            id: userProfile.id,
            name: userProfile.name,
            displayName: userProfile.displayName,
            icon: userProfile.icon,
          }
        : undefined,
    };
  }

  return { buildPreviewDataFromContext };
}
