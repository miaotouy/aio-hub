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

import type { MessagePart, MessagePartEvent, TokenUsage } from "@aiohub/llm-core";
import { getMessagePerformanceMetadata } from "../../../shared/chat/message-performance";
import type { ChatGenerationPartUpdate } from "../../../shared/runtime/chat-generation";
import {
  applyMessageTextEdits,
  getMessageText,
  getMessageReasoning,
  legacyMessageParts,
  replaceMessageText,
} from "../../../shared/chat/content";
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
import { ContinuationTextFilter } from "../../../shared/chat/continuation-text";
import { describeLlmError } from "../../../llm-apis/error-diagnostics";
export interface ChatStreamDelta {
  sessionId: string;
  nodeId: string;
  update: ChatGenerationPartUpdate;
  requestStartTime?: number;
}
export interface ChatResponsePorts {
  getRequestSettings(): ChatSettings["requestSettings"];
  persistSession(session: ChatSessionDetail, first: boolean): void | Promise<void>;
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
  isCancelled(): boolean;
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
  interface OutputState {
    base: MessagePart[];
    ids: Map<string, string>;
    active: Set<string>;
    queue: ChatGenerationPartUpdate[];
    scheduled: boolean;
    continuation?: ContinuationTextFilter;
    pending: Array<{ partId: string; length: number }>;
    pendingEnds: Set<string>;
    compat?: { id: string; type: MessagePart["type"] };
  }
  const outputs = new Map<string, OutputState>();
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
    if (wasActive && metadata.reasoningStartTime) {
      metadata.reasoningEndTime = timestamp;
    }
  };

  const triggerIncrementalSave = (session: ChatSessionDetail) => {
    const config = ports.getRequestSettings();

    if (!config.enableIncrementalSave) return;

    const now = Date.now();
    const lastSave = lastPersistTimeMap.get(session.id);

    if (lastSave === undefined || now - lastSave >= config.incrementalSaveInterval) {
      const save = Promise.resolve().then(() =>
        ports.persistSession(session, lastSave === undefined)
      );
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

  const stateFor = (
    session: ChatSessionDetail,
    node: ChatMessageNode
  ): OutputState => {
    let state = outputs.get(node.id);
    if (!state) {
      state = {
        base: node.content.slice(),
        ids: new Map(),
        active: new Set(),
        queue: [],
        scheduled: false,
        pending: [],
        pendingEnds: new Set(),
        ...(node.metadata?.isContinuation
          ? {
              continuation: new ContinuationTextFilter(
                node.metadata.continuationPrefix ?? "",
                node.metadata.continuationDeduplicate ?? true
              ),
            }
          : {}),
      };
      outputs.set(node.id, state);
      sessions.set(node.id, { session, nodeId: node.id });
    }
    return state;
  };

  const flushStreamBuffers = (
    session: ChatSessionDetail,
    nodeId: string
  ): void => {
    const state = outputs.get(nodeId);
    if (!state) return;
    const updates = state.queue.splice(0);
    for (const update of updates) {
      ports.publishDelta({
        sessionId: session.id,
        nodeId,
        update,
        requestStartTime: session.nodes[nodeId]?.metadata?.requestStartTime,
      });
    }
  };

  const queueUpdate = (
    session: ChatSessionDetail,
    node: ChatMessageNode,
    state: OutputState,
    update: ChatGenerationPartUpdate
  ) => {
    const tail = state.queue[state.queue.length - 1];
    if (
      tail?.type === "part-delta" &&
      update.type === "part-delta" &&
      tail.partId === update.partId
    )
      tail.delta += update.delta;
    else state.queue.push(update);
    if (!state.scheduled) {
      state.scheduled = true;
      scheduleFrame(() => {
        state.scheduled = false;
        if (outputs.get(node.id) !== state) return;
        flushStreamBuffers(session, node.id);
        const config = ports.getRequestSettings();
        if (config.enableIncrementalSave) triggerIncrementalSave(session);
      });
    }
  };

  const append = (
    session: ChatSessionDetail,
    node: ChatMessageNode,
    state: OutputState,
    partId: string,
    delta: string
  ) => {
    if (!delta) return;
    const index = node.content.findIndex((part) => part.id === partId);
    if (index === -1) throw new Error("流式内容块尚未建立");
    const part = node.content[index];
    node.content[index] = { ...part, text: part.text + delta };
    queueUpdate(session, node, state, {
      type: "part-delta",
      partId,
      offset: part.text.length,
      delta,
    });
    if (part.type === "text") ports.appendStreamChunk?.(node.id, delta);
  };

  const releaseContinuation = (
    session: ChatSessionDetail,
    node: ChatMessageNode,
    state: OutputState,
    text: string
  ) => {
    let skip =
      state.pending.reduce((total, part) => total + part.length, 0) -
      text.length;
    let cursor = 0;
    for (const { partId, length } of state.pending) {
      const removed = Math.min(skip, length);
      skip -= removed;
      const end = cursor + length - removed;
      append(session, node, state, partId, text.slice(cursor, end));
      cursor = end;
    }
    state.pending = [];
    for (const partId of state.pendingEnds)
      queueUpdate(session, node, state, { type: "part-end", partId });
    state.pendingEnds.clear();
  };

  const handleMessagePart = (
    session: ChatSessionDetail,
    nodeId: string,
    event: MessagePartEvent
  ): void => {
    const node = session.nodes?.[nodeId];
    if (signal.aborted || !node) return;
    const state = stateFor(session, node);
    if (event.type === "part-start") {
      const id = node.content.some((part) => part.id === event.part.id)
        ? crypto.randomUUID()
        : event.part.id;
      const index = state.base.length + event.index;
      const part = { ...event.part, text: "", id };
      state.ids.set(event.part.id, id);
      state.active.add(id);
      node.content.splice(index, 0, part);
      queueUpdate(session, node, state, { type: "part-start", part, index });
      updateReasoningActivity(node, part.type === "reasoning");
      if (event.part.text)
        handleMessagePart(session, nodeId, {
          type: "part-delta",
          partId: event.part.id,
          delta: event.part.text,
        });
      return;
    }
    const partId = state.ids.get(event.partId);
    const part = node.content.find((part) => part.id === partId);
    if (!partId || !part) return;
    if (event.type === "part-end") {
      state.active.delete(partId);
      if (state.pending.some((pending) => pending.partId === partId))
        state.pendingEnds.add(partId);
      else queueUpdate(session, node, state, { type: "part-end", partId });
      if (
        part.type === "reasoning" &&
        !node.content.some(
          (item) => item.type === "reasoning" && state.active.has(item.id)
        )
      ) {
        updateReasoningActivity(node, false);
      }
      return;
    }
    if (!event.delta) return;
    updateReasoningActivity(node, part.type === "reasoning");
    (node.metadata ??= {}).firstTokenTime ??= Date.now();
    if (node.status === "waiting") node.status = "generating";
    if (part.type === "text" && state.continuation) {
      state.pending.push({ partId, length: event.delta.length });
      const text = state.continuation.push(event.delta);
      if (text) releaseContinuation(session, node, state, text);
    } else append(session, node, state, partId, event.delta);
  };

  const handleStreamUpdate = (
    session: ChatSessionDetail,
    nodeId: string,
    chunk: string,
    isReasoning = false
  ): void => {
    const node = session.nodes?.[nodeId];
    if (signal.aborted || !node || !chunk) return;
    const state = stateFor(session, node);
    const type = isReasoning ? "reasoning" : "text";
    if (!state.compat || state.compat.type !== type) {
      if (state.compat)
        handleMessagePart(session, nodeId, {
          type: "part-end",
          partId: state.compat.id,
        });
      const id = crypto.randomUUID();
      state.compat = { id, type };
      handleMessagePart(session, nodeId, {
        type: "part-start",
        index: node.content.length - state.base.length,
        part: { id, type, text: "" },
      });
    }
    handleMessagePart(session, nodeId, {
      type: "part-delta",
      partId: state.compat.id,
      delta: chunk,
    });
  };

  const handleStreamUsage = (
    session: ChatSessionDetail,
    nodeId: string,
    usage: TokenUsage,
    incomplete = true
  ): void => {
    const node = session.nodes[nodeId];
    if (
      signal.aborted ||
      !node ||
      usage.isLocalEstimated ||
      usage.providerUsageStatus === "missing"
    )
      return;
    node.metadata = {
      ...node.metadata,
      usage: structuredClone(usage),
      providerUsage: structuredClone(usage),
      estimatedUsage: undefined,
      usageIncomplete: incomplete,
      contentTokens: usage.completionTokens,
    };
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

  const finishOutput = (
    session: ChatSessionDetail,
    node: ChatMessageNode,
    state: OutputState
  ) => {
    if (state.continuation)
      releaseContinuation(session, node, state, state.continuation.finish());
    for (const partId of state.active)
      queueUpdate(session, node, state, { type: "part-end", partId });
    state.active.clear();
    flushStreamBuffers(session, node.id);
  };

  /** Flush and close a streamed segment before advancing the active leaf. */
  const completeStreamSegment = (
    session: ChatSessionDetail,
    nodeId: string,
    retainOutput = false
  ): void => {
    const node = session.nodes?.[nodeId];
    if (signal.aborted || !node) return;
    const requestEndTime = node.metadata?.requestEndTime ?? Date.now();
    updateReasoningActivity(node, false, requestEndTime);
    const state = outputs.get(nodeId);
    if (state) finishOutput(session, node, state);
    if (!retainOutput) outputs.delete(nodeId);
    sessions.delete(nodeId);
    node.status = "complete";
    node.metadata = {
      ...node.metadata,
      requestEndTime,
      ...(node.role === "assistant"
        ? getMessagePerformanceMetadata({ ...node.metadata, requestEndTime })
        : {}),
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
    agentId: string,
    continuesToolLoop?: boolean
  ): Promise<void> => {
    signal.throwIfAborted();
    const streamState = outputs.get(nodeId);
    completeStreamSegment(session, nodeId);

    const finalNode = session.nodes ? session.nodes[nodeId] : undefined;
    if (!finalNode) return;

    // 处理响应内容中的 Base64 数据，转换为附件
    const continuation = finalNode.metadata?.isContinuation;
    const base = continuation
      ? (streamState?.base ?? finalNode.content.slice())
      : [];
    const streamed = streamState
      ? finalNode.content.slice(streamState.base.length)
      : !continuation && finalNode.metadata?.firstTokenTime
        ? finalNode.content
        : [];
    let responseParts: MessagePart[] =
      response.parts?.map((part: MessagePart) => ({
        ...part,
        id:
          streamState?.ids.get(part.id) ??
          (base.some((old) => old.id === part.id)
            ? crypto.randomUUID()
            : part.id),
      })) ??
      (streamed.length
        ? streamed
        : legacyMessageParts(
            response.content ?? "",
            response.reasoningContent ?? ""
          ));
    if (!response.parts) {
      const body =
        response.content ?? getMessageText({ content: responseParts });
      if (!continuation || !streamState)
        responseParts = replaceMessageText(responseParts, "text", body);
      if (response.reasoningContent !== undefined)
        responseParts = replaceMessageText(
          responseParts,
          "reasoning",
          response.reasoningContent
        );
    }
    const rawBody = getMessageText({ content: responseParts });
    let processedContent = rawBody;
    let newAssets = [];

    try {
      const modelId = finalNode.metadata?.modelId || "unknown-model";
      const result = await ports.processInlineData(
        rawBody,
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
      if (result.replacements?.length)
        responseParts = applyMessageTextEdits(
          responseParts,
          "text",
          result.replacements
        );
      else if (processedContent !== rawBody)
        responseParts = replaceMessageText(
          responseParts,
          "text",
          processedContent
        );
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

    if (continuation && (response.parts || !streamState)) {
      const filter = new ContinuationTextFilter(
        finalNode.metadata?.continuationPrefix ?? "",
        finalNode.metadata?.continuationDeduplicate ?? true
      );
      const accepted = filter.push(processedContent) + filter.finish();
      if (accepted.length !== processedContent.length) {
        responseParts = applyMessageTextEdits(responseParts, "text", [
          {
            start: 0,
            end: processedContent.length - accepted.length,
            text: "",
          },
        ]);
      }
    }
    finalNode.content = [...base, ...responseParts];
    updateReasoningActivity(finalNode, false);
    const invalidatesReplay = rawBody !== processedContent || !!continuation;

    ports.completeStream?.(nodeId);

    finalNode.status = "complete";

    // 保留流式更新时设置的推理内容和时间戳
    const existingReasoningContent = getMessageReasoning(finalNode);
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
      usageIncomplete: false,
      providerUsage: response.providerUsage,
      estimatedUsage: response.estimatedUsage,
      channelExecution: response.channelExecution,
      contentTokens,
      reasoningArtifacts: invalidatesReplay
        ? undefined
        : response.reasoningArtifacts || existingReasoningArtifacts,
      reasoningStateStatus:
        invalidatesReplay &&
        (response.reasoningArtifacts || existingReasoningArtifacts)
          ? "broken"
          : response.reasoningArtifacts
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

    // 如果有推理内容和开始时间，恢复时间戳
    if (getMessageReasoning(finalNode) && existingReasoningStartTime) {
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

    const emptyResponseDiagnostic =
      continuesToolLoop || finalNode.metadata.hostedVcpBatches?.length
        ? undefined
        : buildEmptyResponseDiagnostic({
            response,
            visibleText: [
              getMessageText(finalNode),
              getMessageReasoning(finalNode),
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
    outputs.delete(nodeId);
    sessions.delete(nodeId);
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

    const diagnostic = describeLlmError(error, {
      cancelled: ports.isCancelled() && !ports.isTimeoutError(error),
      responseStarted: errorNode.content.some(
        (part) =>
          (part.type === "text" || part.type === "reasoning") && !!part.text
      ),
    });
    errorNode.status = "error";
    errorNode.metadata = {
      ...errorNode.metadata,
      error: diagnostic.summary,
      errorDetail:
        diagnostic.code === "CANCELLED" ? undefined : diagnostic.detail,
    };
    const details = { nodeId, diagnostic };
    if (diagnostic.code === "CANCELLED")
      logger.info(`${context}已取消`, { nodeId });
    else logger.warn(`${context}失败`, details);

    // 清理缓冲和保存状态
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
      outputs.clear();
      sessions.clear();
      lastPersistTimeMap.clear();
    },
    handleStreamUpdate,
    handleStreamUsage,
    handleMessagePart,
    flushStreamBuffers,
    completeStreamSegment,
    validateAndFixUsage,
    finalizeNode,
    handleNodeError,
  };
}
