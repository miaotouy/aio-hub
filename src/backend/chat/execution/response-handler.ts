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

import type { ChatMessageNode } from "../../../shared/chat/types/message";
import type { ChatSessionDetail } from "../../../shared/chat/session";
import type { ChatSettings } from "../../../shared/chat/types/settings";
import type { LlmMessageContent } from "../../../llm-apis/common";
import type { TokenCalculationResult } from "../../../shared/tokenizers/token-calculator-engine";
import { decodeAssetBase64 } from "../../../shared/assets/inline-data";
import type {
  AssetBytesImporter,
  ProcessOptions,
  ProcessedResult,
} from "../../../shared/assets/inline-data";
import { buildEmptyResponseDiagnostic } from "./empty-response-diagnostics";
import {
  ContinuationTextFilter,
  mergeContinuationText,
} from "../../../shared/chat/continuation-text";
export interface ChatStreamDelta {
  sessionId: string;
  nodeId: string;
  delta: string;
  isReasoning: boolean;
  offset: number;
  requestStartTime?: number;
}
export interface ChatResponsePorts {
  getRequestSettings(): ChatSettings["requestSettings"];
  persistSession(session: ChatSessionDetail): void | Promise<void>;
  calculateTokens(
    text: string,
    modelId: string
  ): Promise<TokenCalculationResult>;
  processInlineData(
    text: string,
    options?: ProcessOptions,
    signal?: AbortSignal
  ): Promise<ProcessedResult>;
  importAssetFromBytes: AssetBytesImporter;
  maxGeneratedAssetBytes?: number;
  publishDelta(delta: ChatStreamDelta): void;
  appendStreamChunk?(nodeId: string, chunk: string): void;
  completeStream?(nodeId: string): void;
  scheduleFrame(callback: () => void): unknown;
  cancelFrame(handle: unknown): void;
  isAbortError(error: unknown): boolean;
  isTimeoutError(error: unknown): boolean;
  reportError(
    error: unknown,
    message: string,
    details: Record<string, unknown>
  ): void;
  logger: {
    info(message: string, details?: unknown): void;
    warn(message: string, details?: unknown): void;
    debug(message: string, details?: unknown): void;
  };
}
export function createChatResponseHandler(ports: ChatResponsePorts) {
  const { logger } = ports;
  const lifetime = new AbortController();
  const signal = lifetime.signal;
  const saves = new Set<Promise<void>>();
  let saveFailed = false;
  let saveFailure: unknown;
  const frameHandles = new Set<unknown>();
  const sessions = new Map<
    string,
    { session: ChatSessionDetail; nodeId: string }
  >();
  const scheduleFrame = (callback: () => void) => {
    let handle: unknown;
    handle = ports.scheduleFrame(() => {
      frameHandles.delete(handle);
      if (!signal.aborted) callback();
    });
    frameHandles.add(handle);
  };
  // 用于节流 reasoning 和 content 更新的 Map
  const reasoningUpdateBuffer = new Map<
    string,
    { buffer: string; isScheduled: boolean }
  >();

  interface ContentUpdateState {
    persistBuffer: string;
    syncBuffer: string;
    isSyncScheduled: boolean;
    persistTimer: ReturnType<typeof setTimeout> | null;
    continuation?: ContinuationTextFilter;
  }

  const contentUpdateBuffer = new Map<string, ContentUpdateState>();

  // 用于控制增量保存的频率
  const lastPersistTimeMap = new Map<string, number>();

  /**
   * 状态跟随最近一次收到的流字段：reasoning 与正文可以交错到达，
   * 因此不能用一次性的 reasoningEndTime 锁死后续 reasoning。
   */
  const updateReasoningActivity = (
    node: ChatMessageNode,
    isReasoning: boolean,
    timestamp = Date.now()
  ): void => {
    if (!node.metadata) node.metadata = {};

    const metadata = node.metadata;
    const wasActive = metadata.reasoningActive === true;

    if (isReasoning) {
      if (!wasActive) {
        metadata.reasoningActiveSince = timestamp;
      }
      metadata.reasoningActive = true;
      metadata.reasoningStartTime ??= timestamp;
      return;
    }

    if (wasActive && metadata.reasoningActiveSince) {
      metadata.reasoningDurationMs =
        (metadata.reasoningDurationMs || 0) +
        Math.max(0, timestamp - metadata.reasoningActiveSince);
    }

    metadata.reasoningActive = false;
    metadata.reasoningActiveSince = undefined;
    if (metadata.reasoningStartTime) {
      metadata.reasoningEndTime = timestamp;
    }
  };

  /**
   * 触发增量保存
   */

  const getContentState = (nodeId: string): ContentUpdateState => {
    let state = contentUpdateBuffer.get(nodeId);
    if (!state) {
      state = {
        persistBuffer: "",
        syncBuffer: "",
        isSyncScheduled: false,
        persistTimer: null,
      };
      contentUpdateBuffer.set(nodeId, state);
    }
    return state;
  };

  const getContentPersistDelay = (): number => {
    const config = ports.getRequestSettings();
    return config.enableIncrementalSave
      ? Math.max(250, config.incrementalSaveInterval)
      : 2000;
  };

  const flushContentToNode = (
    session: ChatSessionDetail,
    nodeId: string
  ): void => {
    const state = contentUpdateBuffer.get(nodeId);
    if (!state) return;

    if (state.persistTimer !== null) {
      clearTimeout(state.persistTimer);
      state.persistTimer = null;
    }

    if (!state.persistBuffer || !session.nodes) return;
    const nodeToUpdate = session.nodes[nodeId];
    if (!nodeToUpdate) return;

    nodeToUpdate.content = (nodeToUpdate.content || "") + state.persistBuffer;
    state.persistBuffer = "";

    // 尝试增量保存
    triggerIncrementalSave(session);
  };

  const scheduleContentFlush = (
    session: ChatSessionDetail,
    nodeId: string
  ): void => {
    const state = getContentState(nodeId);
    if (state.persistTimer !== null) return;

    state.persistTimer = setTimeout(() => {
      flushContentToNode(session, nodeId);
    }, getContentPersistDelay());
  };

  const scheduleStreamSync = (
    session: ChatSessionDetail,
    nodeId: string
  ): void => {
    const state = getContentState(nodeId);
    if (state.isSyncScheduled) return;

    state.isSyncScheduled = true;
    scheduleFrame(() => {
      if (contentUpdateBuffer.get(nodeId) !== state) return;
      const delta = state.syncBuffer;
      state.syncBuffer = "";
      state.isSyncScheduled = false;

      if (!delta) return;
      ports.publishDelta({
        sessionId: session.id,
        nodeId,
        delta,
        isReasoning: false,
        offset:
          (session.nodes[nodeId]?.content.length ?? 0) +
          state.persistBuffer.length -
          delta.length,
        requestStartTime: session.nodes[nodeId]?.metadata?.requestStartTime,
      });
    });
  };

  const triggerIncrementalSave = (session: ChatSessionDetail) => {
    const config = ports.getRequestSettings();

    if (!config.enableIncrementalSave) return;

    const now = Date.now();
    const lastSave = lastPersistTimeMap.get(session.id) || 0;

    if (now - lastSave >= config.incrementalSaveInterval) {
      const save = Promise.resolve().then(() => ports.persistSession(session));
      saves.add(save);
      void save.then(
        () => saves.delete(save),
        (error) => {
          saves.delete(save);
          saveFailed = true;
          saveFailure = error;
          ports.reportError(error, "保存生成内容失败", {
            sessionId: session.id,
          });
        }
      );
      lastPersistTimeMap.set(session.id, now);
      logger.debug("💾 已触发生成中的增量保存", {
        sessionId: session.id,
        interval: config.incrementalSaveInterval,
      });
    }
  };

  const flushReasoningToNode = (
    session: ChatSessionDetail,
    nodeId: string
  ): void => {
    const state = reasoningUpdateBuffer.get(nodeId);
    const node = session.nodes?.[nodeId];
    if (!state?.buffer || !node) return;
    const metadata = (node.metadata ??= {});
    const offset = metadata.reasoningContent?.length ?? 0;
    const delta = state.buffer;
    state.buffer = "";
    metadata.reasoningContent = (metadata.reasoningContent ?? "") + delta;
    ports.publishDelta({
      sessionId: session.id,
      nodeId,
      delta,
      isReasoning: true,
      offset,
      requestStartTime: metadata.requestStartTime,
    });
  };

  /**
   * 处理流式响应更新
   */
  const handleStreamUpdate = (
    session: ChatSessionDetail,
    nodeId: string,
    chunk: string,
    isReasoning: boolean = false
  ): void => {
    if (signal.aborted || !chunk) return;
    if (!session.nodes) return;
    const node = session.nodes[nodeId];
    if (!node) return;

    sessions.set(nodeId, { session, nodeId });
    updateReasoningActivity(node, isReasoning);

    // 记录首字时间：reasoning/thinking 是用户可见输出，也应参与 TTFT 与速度统计。
    if (!node.metadata?.firstTokenTime) {
      node.metadata = {
        ...node.metadata,
        firstTokenTime: Date.now(),
      };
      // 收到首个内容后，从「等待中」进入「生成中」
      node.status = "generating";
    }

    if (isReasoning) {
      // 推理内容流式更新（节流）
      if (!node.metadata) node.metadata = {};
      if (!node.metadata.reasoningContent) {
        node.metadata.reasoningContent = "";
        node.metadata.reasoningStartTime ??= Date.now();
        logger.info("🕐 推理开始时间已记录", {
          nodeId,
          startTime: node.metadata.reasoningStartTime,
        });
      }

      if (!reasoningUpdateBuffer.has(nodeId)) {
        reasoningUpdateBuffer.set(nodeId, { buffer: "", isScheduled: false });
      }
      const state = reasoningUpdateBuffer.get(nodeId)!;
      state.buffer += chunk;

      if (!state.isScheduled) {
        state.isScheduled = true;
        scheduleFrame(() => {
          if (reasoningUpdateBuffer.get(nodeId) !== state) return;
          flushReasoningToNode(session, nodeId);
          state.isScheduled = false;

          // 尝试增量保存
          triggerIncrementalSave(session);
        });
      }
    } else {
      if (node.metadata?.reasoningStartTime) {
        // 强制刷新一次 reasoning 缓冲区
        flushReasoningToNode(session, nodeId);
        node.metadata.reasoningEndTime ??= Date.now();
        logger.info("🕐 推理结束时间已记录（正文开始）", {
          nodeId,
          startTime: node.metadata.reasoningStartTime,
          endTime: node.metadata.reasoningEndTime,
          duration:
            node.metadata.reasoningEndTime - node.metadata.reasoningStartTime,
        });
      }

      const contentState = getContentState(nodeId);
      if (node.metadata?.isContinuation) {
        contentState.continuation ??= new ContinuationTextFilter(
          node.metadata.continuationPrefix || "",
          node.metadata.continuationDeduplicate ?? true
        );
        chunk = contentState.continuation.push(chunk);
      }
      if (!chunk) return;
      ports.appendStreamChunk?.(nodeId, chunk);
      contentState.persistBuffer += chunk;
      contentState.syncBuffer += chunk;
      scheduleStreamSync(session, nodeId);
      if (node.role === "tool") {
        // 工具结果随接收同步显示，避免等待持久化定时器期间出现空卡片。
        flushContentToNode(session, nodeId);
      } else {
        scheduleContentFlush(session, nodeId);
      }
    }
  };

  /**
   * 检查并修复 API 返回的 usage 信息
   * 如果 usage 不可靠（全为 0 但有内容），则使用本地计算
   */
  const validateAndFixUsage = async (
    response: any,
    modelId: string,
    messages: Array<{
      role: "system" | "user" | "assistant";
      content: string | LlmMessageContent[];
    }>
  ): Promise<void> => {
    // Freeze upstream values before the display fallback mutates usage.
    if (!response.usage?.isLocalEstimated)
      response.providerUsage = response.usage
        ? structuredClone(response.usage)
        : undefined;
    // 检查 usage 是否可靠
    const completionText = [response.reasoningContent, response.content]
      .filter((part) => typeof part === "string" && part.trim() !== "")
      .join("\n");
    const hasContent = completionText.trim() !== "";
    const usageIsZero =
      !response.usage ||
      response.usage.totalTokens === 0 ||
      (response.usage.promptTokens === 0 &&
        response.usage.completionTokens === 0);

    if (usageIsZero && hasContent) {
      logger.warn(
        "检测到 API 返回的 usage 信息不可靠（全为 0 但有内容），使用本地计算",
        {
          originalUsage: response.usage,
          contentLength: response.content?.length || 0,
          reasoningLength: response.reasoningContent?.length || 0,
          modelId,
        }
      );

      try {
        // 计算 completionTokens（助手回复，包含独立 reasoning/thinking 字段）
        const completionResult = await ports.calculateTokens(
          completionText,
          modelId
        );

        // 计算 promptTokens（所有消息）
        let promptText = "";
        for (const msg of messages) {
          if (typeof msg.content === "string") {
            promptText += (promptText ? "\n" : "") + msg.content;
          } else {
            // 对于多模态内容，只计算文本部分
            for (const part of msg.content) {
              if (part.type === "text" && part.text) {
                promptText += (promptText ? "\n" : "") + part.text;
              }
            }
          }
        }

        const promptResult = await ports.calculateTokens(promptText, modelId);

        signal.throwIfAborted();
        // 更新 response 的 usage
        response.usage = {
          promptTokens: promptResult.count,
          completionTokens: completionResult.count,
          totalTokens: promptResult.count + completionResult.count,
          isLocalEstimated: true,
        };

        response.estimatedUsage = { ...response.usage };
        logger.info("✅ 本地 token 计算完成", {
          calculatedUsage: response.usage,
          promptIsEstimated: promptResult.isEstimated,
          completionIsEstimated: completionResult.isEstimated,
          tokenizerName: completionResult.tokenizerName,
        });
      } catch (error) {
        signal.throwIfAborted();
        if (ports.isAbortError(error)) throw error;
        ports.reportError(error, "本地 token 计算失败，保留原始 usage", {
          modelId,
        });
      }
    }
  };

  /** Materialize accepted offsets without ending the response or resetting continuation state. */
  const flushStreamBuffers = (
    session: ChatSessionDetail,
    nodeId: string
  ): void => {
    if (signal.aborted || !session.nodes) return;
    const node = session.nodes[nodeId];
    if (!node) return;
    flushReasoningToNode(session, nodeId);
    const state = contentUpdateBuffer.get(nodeId);
    if (!state) return;
    if (state.persistTimer !== null) {
      clearTimeout(state.persistTimer);
      state.persistTimer = null;
    }
    if (state.persistBuffer) {
      node.content = (node.content || "") + state.persistBuffer;
      state.persistBuffer = "";
    }
    if (state.syncBuffer) {
      ports.publishDelta({
        sessionId: session.id,
        nodeId,
        delta: state.syncBuffer,
        isReasoning: false,
        offset: node.content.length - state.syncBuffer.length,
        requestStartTime: node.metadata?.requestStartTime,
      });
      state.syncBuffer = "";
    }
  };

  /** Flush and close a streamed segment before advancing the active leaf. */
  const completeStreamSegment = (
    session: ChatSessionDetail,
    nodeId: string
  ): void => {
    if (signal.aborted || !session.nodes) return;
    const node = session.nodes[nodeId];
    if (!node) return;

    updateReasoningActivity(node, false);

    flushReasoningToNode(session, nodeId);
    reasoningUpdateBuffer.delete(nodeId);
    const cState = contentUpdateBuffer.get(nodeId);
    const pendingContinuation = cState?.continuation?.finish();
    if (cState && pendingContinuation) {
      ports.appendStreamChunk?.(nodeId, pendingContinuation);
      cState.persistBuffer += pendingContinuation;
      cState.syncBuffer += pendingContinuation;
      scheduleStreamSync(session, nodeId);
    }
    flushStreamBuffers(session, nodeId);
    contentUpdateBuffer.delete(nodeId);
    sessions.delete(nodeId);
    node.status = "complete";
    node.metadata = {
      ...node.metadata,
      requestEndTime: node.metadata?.requestEndTime ?? Date.now(),
    };
    ports.completeStream?.(nodeId);
  };

  /**
   * 完成节点生成（更新最终状态和元数据）
   */
  const finalizeNode = async (
    session: ChatSessionDetail,
    nodeId: string,
    response: any,
    agentId: string
  ): Promise<void> => {
    signal.throwIfAborted();
    completeStreamSegment(session, nodeId);

    const finalNode = session.nodes ? session.nodes[nodeId] : undefined;
    if (!finalNode) return;

    // 处理响应内容中的 Base64 数据，转换为附件
    let processedContent = response.content;
    let newAssets = [];

    try {
      const modelId = finalNode.metadata?.modelId || "unknown-model";
      const result = await ports.processInlineData(
        response.content,
        {
          sizeThresholdKB: 100,
          assetImportOptions: {
            sourceModule: "llm-chat",
            origin: {
              type: "generated",
              source: `generated-by:${modelId}`,
              sourceModule: "llm-chat",
            },
          },
        },
        signal
      );
      signal.throwIfAborted();
      processedContent = result.processedText;
      newAssets = result.newAssets;

      if (newAssets.length > 0) {
        logger.info("✨ 模型响应中检测到 Base64 数据并已转换为附件", {
          nodeId,
          assetCount: newAssets.length,
          originalLength: response.content.length,
          processedLength: processedContent.length,
        });

        // 将新附件添加到节点
        finalNode.attachments = [
          ...(finalNode.attachments || []),
          ...newAssets,
        ];
      }

      // 处理 openai-responses 等接口返回的独立图像数组
      if (response.images && response.images.length > 0) {
        const imagesAssets = [];

        for (let i = 0; i < response.images.length; i++) {
          const img = response.images[i];
          if (img.b64_json) {
            try {
              const bytes = decodeAssetBase64(
                img.b64_json,
                ports.maxGeneratedAssetBytes
              );
              const asset = await ports.importAssetFromBytes(
                bytes,
                `generated-${nodeId}-${i}.png`,
                {
                  sourceModule: "llm-chat",
                  origin: {
                    type: "generated",
                    source: img.revisedPrompt || `generated-by:${modelId}`,
                    sourceModule: "llm-chat",
                  },
                },
                signal
              );
              signal.throwIfAborted();
              imagesAssets.push(asset);
            } catch (e) {
              signal.throwIfAborted();
              if (ports.isAbortError(e)) throw e;
              logger.warn(`处理响应中的第 ${i} 张图像失败`, e);
            }
          }
        }

        if (imagesAssets.length > 0) {
          logger.info(
            `✨ 已从响应图像数组中导入 ${imagesAssets.length} 个资产`,
            { nodeId }
          );
          finalNode.attachments = [
            ...(finalNode.attachments || []),
            ...imagesAssets,
          ];
        }
      }
    } catch (error) {
      signal.throwIfAborted();
      if (ports.isAbortError(error)) throw error;
      logger.warn("处理模型响应中的 Base64 数据失败，使用原始内容", {
        nodeId,
        error: error instanceof Error ? error.message : String(error),
      });
    }

    if (finalNode.metadata?.isContinuation) {
      finalNode.content = mergeContinuationText(
        finalNode.metadata.continuationPrefix || "",
        processedContent,
        finalNode.metadata.continuationDeduplicate ?? true
      );
    } else {
      finalNode.content = processedContent;
    }

    ports.completeStream?.(nodeId);

    finalNode.status = "complete";

    // 保留流式更新时设置的推理内容和时间戳
    const existingReasoningContent = finalNode.metadata?.reasoningContent;
    const existingReasoningArtifacts = finalNode.metadata?.reasoningArtifacts;
    const existingReasoningStartTime = finalNode.metadata?.reasoningStartTime;
    const existingReasoningEndTime = finalNode.metadata?.reasoningEndTime;

    logger.info("📊 更新最终元数据前", {
      nodeId,
      hasExistingReasoning: !!existingReasoningContent,
      existingStartTime: existingReasoningStartTime,
      existingEndTime: existingReasoningEndTime,
      responseReasoningLength: response.reasoningContent?.length ?? 0,
    });

    // 使用 API 返回的 completionTokens 作为助手消息的 contentTokens
    const contentTokens = response.usage?.completionTokens;

    // 计算性能指标
    const requestEndTime = finalNode.metadata?.requestEndTime ?? Date.now();
    let tokensPerSecond: number | undefined;

    if (contentTokens && finalNode.metadata?.firstTokenTime) {
      // 计算生成时间（毫秒）
      const generationTime = requestEndTime - finalNode.metadata.firstTokenTime;
      if (generationTime > 0) {
        // 计算 tokens/s
        tokensPerSecond = (contentTokens / generationTime) * 1000;
        // 保留两位小数
        tokensPerSecond = Math.round(tokensPerSecond * 100) / 100;
      }
    }

    finalNode.metadata = {
      ...finalNode.metadata,
      usage: response.usage,
      providerUsage: response.providerUsage,
      estimatedUsage: response.estimatedUsage,
      channelExecution: response.channelExecution,
      contentTokens,
      reasoningContent: response.reasoningContent || existingReasoningContent,
      reasoningArtifacts:
        response.reasoningArtifacts || existingReasoningArtifacts,
      reasoningStateStatus: response.reasoningArtifacts
        ? "intact"
        : finalNode.metadata?.reasoningStateStatus,
      requestEndTime,
      tokensPerSecond,
    };

    if (contentTokens !== undefined) {
      logger.debug("助手消息 token 记录完成", {
        nodeId,
        contentTokens,
        totalUsage: response.usage,
      });
    }

    // 在 finalize 阶段，确保所有缓冲的推理内容都已写入。
    // 正文最终以 API 完整响应 processedContent 为准，避免在最终落盘后重复拼接流式缓冲。
    const reasoningState = reasoningUpdateBuffer.get(nodeId);
    if (reasoningState && reasoningState.buffer) {
      finalNode.metadata.reasoningContent =
        (finalNode.metadata.reasoningContent || "") + reasoningState.buffer;
      reasoningState.buffer = "";
      logger.debug("Flushed remaining reasoning buffer on finalize", {
        nodeId,
      });
    }
    const contentState = contentUpdateBuffer.get(nodeId);
    if (contentState) {
      if (contentState.persistTimer !== null) {
        clearTimeout(contentState.persistTimer);
        contentState.persistTimer = null;
      }
      contentState.persistBuffer = "";
    }

    // 如果有推理内容和开始时间，恢复时间戳
    if (finalNode.metadata.reasoningContent && existingReasoningStartTime) {
      finalNode.metadata.reasoningStartTime = existingReasoningStartTime;
      if (existingReasoningEndTime) {
        finalNode.metadata.reasoningEndTime = existingReasoningEndTime;
      } else {
        finalNode.metadata.reasoningEndTime = Date.now();
      }
      logger.info("🕐 推理时间戳已保存", {
        nodeId,
        startTime: finalNode.metadata.reasoningStartTime,
        endTime: finalNode.metadata.reasoningEndTime,
        duration:
          finalNode.metadata.reasoningEndTime -
          finalNode.metadata.reasoningStartTime,
      });
    }

    const emptyResponseDiagnostic = buildEmptyResponseDiagnostic({
      response,
      visibleText: [
        finalNode.content,
        finalNode.metadata.reasoningContent,
        finalNode.metadata.translation?.content,
      ]
        .filter((part) => typeof part === "string")
        .join("\n"),
      attachmentCount: finalNode.attachments?.length || 0,
    });
    if (emptyResponseDiagnostic) {
      finalNode.metadata.emptyResponseDiagnostic = emptyResponseDiagnostic;
      logger.warn("检测到成功但正文为空的 LLM 响应", {
        nodeId,
        modelId: finalNode.metadata.modelId,
        providerType: finalNode.metadata.providerType,
        isStream: response.isStream === true,
        finishReason: response.finishReason,
        usage: response.usage,
        hasReasoningContent: !!response.reasoningContent,
        reasoningArtifactsCount: response.reasoningArtifacts?.length || 0,
        toolCallCount: response.toolCalls?.length || 0,
      });
    } else if (finalNode.metadata.emptyResponseDiagnostic) {
      delete finalNode.metadata.emptyResponseDiagnostic;
    }

    // 清理缓冲和保存状态
    reasoningUpdateBuffer.delete(nodeId);
    const finalContentState = contentUpdateBuffer.get(nodeId);
    if (finalContentState?.persistTimer != null) {
      clearTimeout(finalContentState.persistTimer);
    }
    contentUpdateBuffer.delete(nodeId);
    lastPersistTimeMap.delete(session.id);

    // 更新会话中的智能体使用统计
    if (!session.agentUsage) {
      session.agentUsage = {};
    }
    const currentCount = session.agentUsage[agentId] || 0;
    session.agentUsage[agentId] = currentCount + 1;
  };

  /**
   * 处理节点生成错误
   */
  const handleNodeError = (
    session: ChatSessionDetail,
    nodeId: string,
    error: unknown,
    context: string
  ): void => {
    if (signal.aborted) return;
    const errorNode = session.nodes ? session.nodes[nodeId] : undefined;
    if (!errorNode) return;
    completeStreamSegment(session, nodeId);

    if (
      error &&
      typeof error === "object" &&
      "attempts" in error &&
      Array.isArray(error.attempts)
    ) {
      errorNode.metadata = {
        ...errorNode.metadata,
        channelAttempts: error.attempts,
      };
    }

    // 兼容 Tauri HTTP 插件的 "Request canceled" 错误
    if (ports.isTimeoutError(error)) {
      errorNode.status = "error";
      errorNode.metadata = {
        ...errorNode.metadata,
        error: "请求超时（请检查网络或在设置中增加超时时间）",
      };
      logger.warn(`${context}超时`, { nodeId, error });
    } else if (ports.isAbortError(error)) {
      errorNode.status = "error";
      errorNode.metadata = {
        ...errorNode.metadata,
        error: "已取消",
      };
      logger.info(`${context}已取消`, { nodeId });
    } else {
      errorNode.status = "error";
      errorNode.metadata = {
        ...errorNode.metadata,
        error: error instanceof Error ? error.message : String(error),
      };
      ports.reportError(error, `${context}失败`, { nodeId });
    }

    // 清理缓冲和保存状态
    reasoningUpdateBuffer.delete(nodeId);
    const contentState = contentUpdateBuffer.get(nodeId);
    if (contentState?.persistTimer != null) {
      clearTimeout(contentState.persistTimer);
    }
    contentUpdateBuffer.delete(nodeId);
    lastPersistTimeMap.delete(session.id);
    ports.completeStream?.(nodeId);
  };

  return {
    async flush() {
      await Promise.allSettled(saves);
      if (saveFailed) throw saveFailure;
    },
    dispose() {
      if (signal.aborted) return;
      for (const { session, nodeId } of sessions.values())
        completeStreamSegment(session, nodeId);
      lifetime.abort();
      for (const handle of frameHandles) ports.cancelFrame(handle);
      frameHandles.clear();
      reasoningUpdateBuffer.clear();
      contentUpdateBuffer.clear();
      lastPersistTimeMap.clear();
    },
    handleStreamUpdate,
    flushStreamBuffers,
    completeStreamSegment,
    validateAndFixUsage,
    finalizeNode,
    handleNodeError,
  };
}
