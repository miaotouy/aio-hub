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

import type { ToolMediaScope } from "../../tools/types";
import type { LocalMediaReference } from "../../../types/local-media";
import {
  collectMediaReferenceIds,
  extendMediaScope,
  isAgentImageDelivery,
} from "../image-references";
import {
  mergeTokenUsage,
  type MessagePartEvent,
  type TokenUsage,
} from "@aiohub/llm-core";
import type { SnapshotEpoch } from "../../../shared/chat/types/requestSnapshot";
import type {
  LlmMessage,
  LlmRequestOptions,
  LlmResponse,
} from "../../../llm-apis/common";
import type { LlmProfile } from "../../../types/llm-profiles";
import type { Asset } from "../../../types/asset-management";
import type { ChatMessageNode } from "../../../shared/chat/types/message";
import type {
  ChatSessionDetail,
  ChatSessionIndex,
} from "../../../shared/chat/session";
import type { LlmParameters } from "../../../shared/chat/llm";
import type { ChatSettings } from "../../../shared/chat/types/settings";
import type { PipelineContext } from "../../../shared/chat/pipeline/types";
import type { SnapshotRecorderContext } from "./request-snapshot-recorder";
import type {
  SingleNodeExecuteParams,
  SingleNodeExecuteResult,
  CreateNodeConfig,
} from "./types";
import { normalizeContinuationSettings } from "../../../llm-apis/continuation";
import {
  VcpStreamSegmenter,
  type VcpResponseSegment,
} from "../../../shared/chat/tool-calling/vcp-stream-segmenter";
import { NativeToolPreviewBuffer } from "./native-tool-preview";
import type { NativeToolPreview } from "../../../shared/runtime/chat-generation";
import { HostedVcpObserver } from "../../../shared/chat/tool-calling/hosted-vcp-calls";
import { getMessagePerformanceMetadata } from "../../../shared/chat/message-performance";
import { trackRequestContext } from "./request-context-usage";
import type { RequestContextUsage } from "../../../shared/chat/context-usage";
import { getMessageText } from "../../../shared/chat/content";
import { requiredChatHistoryIds } from "../../../shared/chat/effective-history";
import { resolveMessageDisplayStatus } from "../../../shared/chat/message-status";
import {
  DEFAULT_RETRY_STATUS_CODES,
  isRetryableStatusCodeFromConfig,
} from "../../../shared/chat/retry-status-codes";
import {
  freezeSnapshotSources,
  createSnapshotPipelineTrace,
} from "./request-snapshot-projection";
import { ContextDependencyError } from "../../../shared/chat/context-errors";
import { waitForExecutionDelay } from "./wait-for-execution-delay";
import {
  ToolReplyObserver,
  consumeReplyRetry,
  observeNonStreamToolReply,
} from "./tool-reply-recovery";
import { projectToolReplySource } from "../../../shared/chat/tool-reply-recovery";

/** Host services for the production single-request execution path. */
export interface SingleNodeExecutionPorts {
  wasToolHandoff?(): boolean;
  wasContextCompaction?(): boolean;
  getSettings(): ChatSettings;
  getSessionIndex(sessionId: string): ChatSessionIndex | undefined;
  getProfileById(profileId: string): LlmProfile | undefined;
  buildEffectiveParameters(parameters: LlmParameters): Record<string, any>;
  getAvailableAnchors(): unknown[];
  loadWorldbooks(ids: string[]): Promise<unknown[] | undefined>;
  getAssetById(id: string): Promise<Asset | null>;
  getVcpMediaResults?(): LocalMediaReference[];
  getPreviewImages?(node: ChatMessageNode): string[];
  ensureTranscriptions(
    assets: Asset[],
    modelId: string,
    profileId: string,
    forceAssetIds?: Set<string>,
    generatedAssetIds?: Set<string>
  ): Promise<Map<string, Asset>>;
  executePipeline(context: PipelineContext): Promise<unknown>;
  /** Publish the reserved reply after all request preparation, before any stream event. */
  beforeRequest?(): Promise<void>;
  /** Keep the host's existing channel selection, fallback and request capture. */
  sendRequest(
    options: LlmRequestOptions,
    mediaScope: ToolMediaScope
  ): Promise<LlmResponse>;
  publishStreamMetadata?(): void;
  reportNativeToolPreview?(preview?: NativeToolPreview): void;
  reportContextUsage?(usage: RequestContextUsage): void;
  handleStreamUsage?(
    session: ChatSessionDetail,
    nodeId: string,
    usage: TokenUsage,
    incomplete?: boolean
  ): void;
  handleStreamUpdate(
    session: ChatSessionDetail,
    nodeId: string,
    chunk: string,
    isReasoning: boolean
  ): void;
  handleMessagePart?(
    session: ChatSessionDetail,
    nodeId: string,
    event: MessagePartEvent
  ): void;
  completeStreamSegment(
    session: ChatSessionDetail,
    nodeId: string,
    retainOutput?: boolean
  ): void;
  validateAndFixUsage(
    response: any,
    modelId: string,
    messages: SingleNodeExecuteResult["messagesForRequest"]
  ): Promise<void>;
  finalizeNode(
    session: ChatSessionDetail,
    nodeId: string,
    response: any,
    agentId: string,
    continuesToolLoop?: boolean
  ): Promise<void>;
  checkAndCompress(
    index: ChatSessionIndex,
    session: ChatSessionDetail,
    targetLeafId?: string
  ): Promise<unknown>;
  isAbortError(error: unknown, signal?: AbortSignal): boolean;
  nodes: {
    createNode(config: CreateNodeConfig): ChatMessageNode;
    addNodeToSession(session: ChatSessionDetail, node: ChatMessageNode): void;
    reparentSubtree(
      session: ChatSessionDetail,
      childId: string,
      parentId: string
    ): unknown;
    getNodePath(session: ChatSessionDetail, nodeId: string): ChatMessageNode[];
    updateActiveLeaf(session: ChatSessionDetail, nodeId: string): void;
  };
  snapshots: {
    prepare(sessionId: string): Promise<SnapshotEpoch>;
    reportError(error: unknown): void;
    createRecorder(context: SnapshotRecorderContext): {
      capture: NonNullable<LlmRequestOptions["requestCapture"]>;
      supplement(response: LlmResponse): void;
      flush(): Promise<unknown>;
    };
  };
  logger: {
    info(message: string, ...details: unknown[]): void;
    warn(message: string, ...details: unknown[]): void;
  };
}

/** 从错误对象中提取数字 HTTP 状态码，非数字枚举值（如 INVALID_ARGUMENT）返回 undefined */
function readErrorStatusCode(error: unknown): number | undefined {
  if (!error || typeof error !== "object") return undefined;
  const candidates = [
    (error as any).code,
    (error as any).status,
    (error as any).statusCode,
    (error as any).httpStatus,
    (error as any).response?.status,
  ];
  for (const value of candidates) {
    if (typeof value === "number" && Number.isFinite(value)) return value;
  }
  return undefined;
}

/** Reply recovery shares the request error policy, while inspecting output separately. */
export function canRetryReplyError(
  error: unknown,
  statusConfig = DEFAULT_RETRY_STATUS_CODES
): boolean {
  const value = error as
    { retryable?: boolean; name?: string; status?: unknown } | undefined;
  if (
    value?.retryable === false ||
    value?.name === "AbortError" ||
    value?.status === "INVALID_ARGUMENT"
  )
    return false;
  const code = readErrorStatusCode(error);
  return (
    code === undefined ||
    (code !== 400 && isRetryableStatusCodeFromConfig(code, statusConfig))
  );
}

/** Executes one model turn without owning a window or reactive store. */
export async function executeSingleNode(
  params: SingleNodeExecuteParams,
  ports: SingleNodeExecutionPorts
): Promise<SingleNodeExecuteResult> {
  const logger = ports.logger;
  const {
    session,
    assistantNode,
    currentPathToUserNode,
    isContinuation,
    agentConfig,
    executionAgent,
    effectiveUserProfile,
    abortController,
  } = params;

  const throwIfCancelled = () => abortController.signal.throwIfAborted();
  throwIfCancelled();
  const continuationSettings = normalizeContinuationSettings(
    ports.getSettings().continuation
  );
  if (isContinuation) {
    assistantNode.metadata ??= {};
    assistantNode.metadata.continuationDeduplicate =
      continuationSettings.deduplicate;
  }

  throwIfCancelled();
  let snapshotEpoch: SnapshotEpoch | undefined;
  try {
    snapshotEpoch = await ports.snapshots.prepare(session.id);
  } catch (error) {
    ports.snapshots.reportError(error);
  }
  throwIfCancelled();
  const snapshotTrace =
    snapshotEpoch !== undefined ? createSnapshotPipelineTrace() : undefined;

  // 1. 准备参数
  const effectiveParams = ports.buildEffectiveParameters(
    agentConfig.parameters
  );

  // 保存参数快照到节点元数据
  assistantNode.metadata = {
    ...assistantNode.metadata,
    requestParameters: {
      ...effectiveParams,
      toolCallingEnabled: executionAgent.toolCallConfig?.enabled ?? false,
    },
  };
  if (session.nodes && session.nodes[assistantNode.id]) {
    session.nodes[assistantNode.id].metadata = assistantNode.metadata;
  }

  // 2. 构建 Pipeline 上下文
  logger.info("开始执行上下文构建管道...");

  const profile = ports.getProfileById(agentConfig.profileId);
  const model = profile?.models.find((m) => m.id === agentConfig.modelId);
  const capabilities = model?.capabilities || {};
  const sessionIndex = ports.getSessionIndex(session.id);

  const pipelineContext: PipelineContext = {
    signal: abortController.signal,
    messages: [],
    index: sessionIndex as ChatSessionIndex,
    detail: params.toolReplySource
      ? {
          ...session,
          nodes: {
            ...session.nodes,
            [params.toolReplySource.nodeId]: projectToolReplySource(
              session.nodes[params.toolReplySource.nodeId],
              params.toolReplySource
            ),
          },
        }
      : session,
    userProfile: effectiveUserProfile || undefined,
    agentConfig: executionAgent,
    settings: ports.getSettings(),
    capabilities,
    isVcpTextChannel: params.splitVcpResponses,
    toolFollowup: params.toolFollowup,
    toolDelivery: params.toolDelivery,
    toolMethods: params.toolMethods,
    nativeToolTurn: params.nativeTools && {
      target: {
        adapterId: params.nativeTools.adapterId,
        profileId: agentConfig.profileId,
        modelId: agentConfig.modelId,
      },
    },
    timestamp: Date.now(),
    sharedData: new Map<string, any>(),
    logs: [],
    traceProcessor: snapshotTrace?.trace,
  };

  // 将额外信息放入 sharedData
  if (model) pipelineContext.sharedData.set("model", model);
  if (profile) pipelineContext.sharedData.set("profile", profile);
  pipelineContext.sharedData.set("requestBudget", {
    requiredHistoryIds: requiredChatHistoryIds(currentPathToUserNode),
    nativeDeclarations: params.nativeTools?.declarations,
  });

  if (params.toolReplySource)
    pipelineContext.sharedData.set(
      "contextPreviewTargetNodeId",
      params.toolReplySource.nodeId
    );

  // 填充额外数据
  pipelineContext.sharedData.set("pathToUserNode", currentPathToUserNode);
  pipelineContext.sharedData.set("requestAssistantNodeId", assistantNode.id);
  pipelineContext.sharedData.set(
    "transcriptionConfig",
    ports.getSettings().transcription
  );

  // 获取锚点定义
  pipelineContext.sharedData.set(
    "anchorDefinitions",
    ports.getAvailableAnchors()
  );

  // 预加载世界书
  const allWorldbookIds = Array.from(
    new Set([
      ...(ports.getSettings().worldbookIds || []),
      ...(effectiveUserProfile?.worldbookIds || []),
      ...(executionAgent.worldbookIds || []),
    ])
  );

  if (allWorldbookIds.length > 0) {
    const loadedWorldbooks = await ports.loadWorldbooks(allWorldbookIds);
    throwIfCancelled();
    pipelineContext.sharedData.set("loadedWorldbooks", loadedWorldbooks);
  }

  // 处理转写任务预处理
  const transcription = pipelineContext.settings.transcription;
  if (transcription.enabled) {
    const allAttachments = new Map<string, Asset>();
    const toolMediaIds = new Set<string>();
    const optionalAssetIds = new Set<string>();
    const forceAssetIds = new Set<string>();
    for (const [index, node] of currentPathToUserNode.entries()) {
      const depth = currentPathToUserNode.length - 1 - index;
      const force =
        transcription.strategy === "smart" &&
        transcription.forceTranscriptionAfter > 0 &&
        depth >= transcription.forceTranscriptionAfter;
      for (const asset of node.attachments ?? []) {
        allAttachments.set(asset.id, asset);
        if (force && ["image", "audio", "video"].includes(asset.type))
          forceAssetIds.add(asset.id);
      }
      if (node.isEnabled === false) continue;
      for (const media of node.localMedia ?? []) {
        if (!media.assetPath) continue;
        if (
          media.type === "image" &&
          (!isAgentImageDelivery(media) ||
            (capabilities.vision &&
              (media.agentImageResult === "inspect" ||
                (!force && transcription.strategy !== "always"))))
        )
          continue;
        toolMediaIds.add(media.id);
        if (force) forceAssetIds.add(media.id);
      }
    }

    try {
      for (const id of toolMediaIds) {
        if (allAttachments.has(id)) continue;
        try {
          const asset = await ports.getAssetById(id);
          if (asset && ["image", "video", "audio"].includes(asset.type)) {
            allAttachments.set(id, asset);
            optionalAssetIds.add(id);
          }
        } catch (error) {
          throwIfCancelled();
          logger.warn("工具返回的媒体资产无法读取", error);
        }
        throwIfCancelled();
      }
      const updatedAssetsMap = allAttachments.size
        ? await ports.ensureTranscriptions(
            [...allAttachments.values()],
            agentConfig.modelId,
            agentConfig.profileId,
            forceAssetIds.size > 0 ? forceAssetIds : undefined,
            optionalAssetIds.size > 0 ? optionalAssetIds : undefined
          )
        : allAttachments;
      throwIfCancelled();
      pipelineContext.sharedData.set("updatedAssetsMap", updatedAssetsMap);
    } catch (error) {
      throwIfCancelled();
      if (
        error instanceof ContextDependencyError &&
        allAttachments.size !== optionalAssetIds.size
      )
        throw error;
      logger.warn("等待转写任务完成时出错或超时", error);
      pipelineContext.sharedData.set("updatedAssetsMap", allAttachments);
    }
  }

  // 3. 执行上下文管道
  throwIfCancelled();
  await ports.executePipeline(pipelineContext);
  throwIfCancelled();
  const messages = pipelineContext.messages;
  const mediaScope = {
    effectiveUserProfileId: effectiveUserProfile?.id ?? null,
    referenceMediaAssetIds: collectMediaReferenceIds(messages),
  };

  const snapshotSources =
    snapshotEpoch !== undefined
      ? freezeSnapshotSources(
          messages,
          pipelineContext.sharedData.get("snapshotMacroExecutions")
        )
      : undefined;

  // 4. 发送请求：标记实际续写节点，保留其后的上下文注入顺序。
  let continuationIndex = isContinuation
    ? messages.findIndex(
        (msg) =>
          msg.role === "assistant" &&
          (msg.sourceId === assistantNode.id ||
            msg._mergedSources?.some(
              (source) => source.sourceId === assistantNode.id
            ))
      )
    : -1;
  if (
    isContinuation &&
    typeof assistantNode.metadata?.continuationPrefix === "string" &&
    continuationIndex < 0 &&
    messages[messages.length - 1]?.role === "assistant"
  ) {
    continuationIndex = messages.length - 1;
  }
  const messagesForRequest = messages.flatMap((msg, index): LlmMessage[] => {
    const sourceKeys = snapshotSources?.messageKeys[index];
    const previewImages: string[] = [];
    const collect = (part: typeof msg): void => {
      if (part._mergedSources?.length)
        return part._mergedSources.forEach(collect);
      if (
        part.sourceType === "session_history" &&
        typeof part.sourceId === "string"
      )
        previewImages.push(
          ...(ports.getPreviewImages?.(session.nodes[part.sourceId]) ?? [])
        );
    };
    if (capabilities.vision && ports.getPreviewImages) collect(msg);
    const media: LlmMessage[] = previewImages.length
      ? [
          {
            role: "user",
            turnContinuation: true,
            sourceKeys,
            content: [
              {
                type: "text",
                text: "以下图片按刚才查看或预览工具的成功回执顺序排列。",
              },
              ...previewImages.map((imageBase64) => ({
                type: "image" as const,
                imageBase64,
              })),
            ],
          },
        ]
      : [];
    if (msg.nativeToolExchange) {
      const exchangeMessages: LlmMessage[] =
        msg.nativeToolExchange.messages.map((message, i, exchange) => ({
          ...message,
          ...(index === continuationIndex &&
            i === exchange.length - 1 &&
            message.role === "assistant" && { prefix: true }),
          sourceKeys,
        }));
      if (msg.nativeToolExchange.appendAttachments && msg.content.length)
        exchangeMessages.push({
          role: "user",
          turnContinuation: true,
          content: msg.content,
          sourceKeys,
        });
      return exchangeMessages.concat(media);
    }
    return [
      {
        role: msg.role,
        ...(msg.role === "user" &&
          !(msg._mergedSources ?? [msg]).some(
            (part) =>
              part.sourceType === "session_history" &&
              (part._historyRole ?? part.role) === "user"
          ) && { turnContinuation: true }),
        ...(sourceKeys ? { sourceKeys } : {}),
        content: msg.content,
        reasoningContent: msg.reasoningContent,
        reasoningArtifacts: msg.reasoningArtifacts,
        ...(msg._turnScopedSystem &&
          msg.role === "system" && { turnScopedSystem: true }),
        prefix: index === continuationIndex ? true : undefined,
      },
      ...media,
    ];
  });

  // A manual reply starts a new execution. Its historical receipts outlive
  // the screenshots and source snapshots; in-flight tool follow-ups do not.
  if (
    params.toolReplySource &&
    params.toolReplySource.nodeId ===
      assistantNode.metadata?.toolReplySource?.nodeId
  ) {
    for (let i = currentPathToUserNode.length - 1; i >= 0; i--) {
      const node = currentPathToUserNode[i];
      if (node.role === "user") break;
      if (
        node.role === "tool" &&
        node.isEnabled !== false &&
        /"embed"\s*:\s*"【embed::workspace:/.test(getMessageText(node))
      ) {
        messagesForRequest.push({
          role: "user",
          turnContinuation: true,
          content:
            "本次补答只保留了历史预览的文字回执，旧 embed 已失效。" +
            (params.replyOnly
              ? "交付作品时，请用回执里的相对路径提供工作区原稿链接，格式为 [打开原稿](workspace:相对路径)。"
              : "要交付作品，请先重新调用 render_preview，再使用新回执的 embed。若工具不可用，请提供工作区原稿链接。"),
        });
        break;
      }
    }
  }

  if (params.replyOnly && params.splitVcpResponses) {
    const marker = "[[VCPToolUse=Forbidden]]";
    const first = messagesForRequest[0];
    if (first?.role === "system") {
      first.content =
        typeof first.content === "string"
          ? first.content + marker
          : [...first.content, { type: "text", text: marker }];
    } else messagesForRequest.unshift({ role: "system", content: marker });
  }
  const maxRetries = ports.getSettings().requestSettings.maxRetries;
  const retryBudget = params.retryBudget ?? { limit: maxRetries, used: 0 };
  const replyObserver =
    params.splitVcpResponses && !params.replyOnly
      ? new ToolReplyObserver()
      : undefined;
  const retryInterval = ports.getSettings().requestSettings.retryInterval;
  const retryMode = ports.getSettings().requestSettings.retryMode;

  let hasReceivedStreamData = false;
  // Network retries here are limited to attempts that never published stream state.
  // Missing replies re-enter this function through the orchestrator with fresh observers.
  let response: any = null;
  const { isStreaming, splitVcpResponses: splitEnabled } =
    ports.getSettings().uiPreferences;
  const splitVcpResponses =
    params.splitVcpResponses &&
    !params.replyOnly &&
    splitEnabled &&
    isStreaming;
  const observeVcp =
    params.splitVcpResponses && !params.replyOnly && isStreaming;
  const assembled = pipelineContext.sharedData.get("assembledInputUsage");
  const meter =
    assembled && ports.reportContextUsage
      ? trackRequestContext(
          assembled.tokens,
          pipelineContext.sharedData.get("inputBreakdown") ?? {},
          ports.reportContextUsage
        )
      : undefined;
  function saveUsage(node: ChatMessageNode, usage?: TokenUsage) {
    if (meter) (node.metadata ??= {}).contextUsage = meter.finish(usage);
  }
  const segmenter = splitVcpResponses ? new VcpStreamSegmenter() : undefined;
  const hosted =
    !params.replyOnly &&
    params.toolDelivery?.hostedVcpCalls &&
    ports.getSettings().uiPreferences.isStreaming
      ? new HostedVcpObserver()
      : undefined;
  // Keep partial output until the owner publishes the tool child or settles.
  // Provider retries reset the current attempt in onRequest.
  const nativePreview =
    params.nativeTools?.declarations.length && !hosted && isStreaming
      ? new NativeToolPreviewBuffer(params.nativeTools.methodSources)
      : undefined;
  const basePartCount = isContinuation ? assistantNode.content.length : 0;
  let observedParts = basePartCount;
  const segmentNodes = new Map<number, ChatMessageNode>();
  let hasResponseChunks = false;
  let activeStreamNode = session.nodes[assistantNode.id] ?? assistantNode;
  let nextAssistantStartTime: number | undefined;
  const segmentUsageUpdates = new Map<
    number,
    {
      content: string;
      reasoningContent: string;
      usage: VcpResponseSegment["usage"];
      promise: Promise<void>;
    }
  >();

  // Usage may follow the finish chunk. Publish estimates independently of the
  // HTTP lifetime, and let newer provider usage supersede pending calculations.
  const updateSegmentUsage = (
    segment: VcpResponseSegment,
    node: ChatMessageNode
  ) => {
    const previous = segmentUsageUpdates.get(segment.index);
    if (
      previous &&
      previous.content === segment.content &&
      previous.reasoningContent === segment.reasoningContent &&
      previous.usage === segment.usage
    )
      return;
    const update = {
      content: segment.content,
      reasoningContent: segment.reasoningContent,
      usage: segment.usage,
      promise: Promise.resolve(),
    };
    segmentUsageUpdates.set(segment.index, update);
    update.promise = Promise.resolve()
      .then(async () => {
        if (segmentUsageUpdates.get(segment.index) !== update) return;
        const usageResponse = {
          content: update.content,
          reasoningContent: update.reasoningContent,
          usage: update.usage,
          providerUsage: node.metadata?.providerUsage,
          estimatedUsage: node.metadata?.estimatedUsage,
        };
        const priorMessages = [
          ...messagesForRequest,
          ...segmenter!.segments.slice(0, segment.index).map((prior) => ({
            role: prior.kind === "tool" ? "user" : "assistant",
            content: prior.content,
          })),
        ];
        await ports.validateAndFixUsage(
          usageResponse,
          agentConfig.modelId,
          priorMessages as any
        );
        if (
          segmentUsageUpdates.get(segment.index) !== update ||
          session.nodes[node.id] !== node
        )
          return;
        update.usage = segment.usage = usageResponse.usage;
        node.metadata = {
          ...node.metadata,
          usage: usageResponse.usage,
          providerUsage: usageResponse.providerUsage,
          estimatedUsage: usageResponse.estimatedUsage,
          ...getMessagePerformanceMetadata({
            ...node.metadata,
            usage: usageResponse.usage,
          }),
        };
      })
      .catch((error) => logger.warn("分段用量统计更新失败", error));
  };

  const completeResponseSegment = (
    segment: VcpResponseSegment,
    node: ChatMessageNode
  ) => {
    ports.completeStreamSegment(session, node.id, segment.kind === "assistant");
    if (segment.usage && !segment.usage.isLocalEstimated)
      ports.handleStreamUsage?.(session, node.id, segment.usage, false);
    if (segment.kind === "assistant") updateSegmentUsage(segment, node);
  };

  const onResponseChunk: NonNullable<LlmRequestOptions["onResponseChunk"]> = (
    chunk
  ) => {
    const hostedCall = !!hosted && !!chunk.toolCallDeltas?.length;
    const nativeCall = !!nativePreview && !!chunk.toolCallDeltas?.length;
    const localHandoff =
      params.toolDelivery?.transport === "vcp_mixed" &&
      (nativeCall || chunk.finishReason === "tool_calls");
    const observed = replyObserver?.push(chunk, hostedCall, localHandoff);
    if (observed) {
      meter?.upstream(
        observed.segment.index,
        observed.segment.kind === "tool",
        observed.contentDelta,
        observed.reasoningDelta,
        chunk.usage
      );
    } else if (observeVcp) meter?.report(chunk.usage);
    if (!chunk.usage?.completionTokens)
      for (const delta of chunk.toolCallDeltas ?? [])
        meter?.append(delta.arguments ?? delta.argumentPreview);
    if (hostedCall) hasReceivedStreamData = true;

    if (!segmenter) {
      // Native tool arguments are model output even when the reply has no text.
      if (chunk.toolCallDeltas?.length) {
        hasReceivedStreamData = true;
        (activeStreamNode.metadata ??= {}).firstTokenTime ??= Date.now();
        if (nativePreview)
          ports.reportNativeToolPreview?.(
            nativePreview.push(activeStreamNode.id, chunk.toolCallDeltas)
          );
      }
      observedParts +=
        chunk.partEvents?.filter((e) => e.type === "part-start").length ?? 0;
      hosted?.push(chunk, activeStreamNode, observedParts);
      if (hostedCall) ports.publishStreamMetadata?.();
      return;
    }
    hasResponseChunks = true;
    const receivedAt = Date.now();
    // Tool-end/separator marks the earliest observable start of the next
    // model round. Older servers only expose the last tool result chunk.
    if (/^chatcmpl-(?:vcp-end-|VCP-separator-)/.test(chunk.responseId ?? "")) {
      nextAssistantStartTime = receivedAt;
    }
    const update = segmenter.push(chunk, hostedCall || localHandoff);
    if (!update) return;
    const { segment, contentDelta, reasoningDelta, partEvents } = update;
    let node = segmentNodes.get(segment.index);
    const newSegment = !node;
    if (!node) {
      if (segment.index === 0) {
        node = session.nodes[assistantNode.id] ?? assistantNode;
        node.role = segment.kind;
      } else {
        const previous = segmenter.segments[segment.index - 1];
        if (previous.toolRequest && activeStreamNode.metadata?.vcpResponse)
          activeStreamNode.metadata.vcpResponse.toolRequest = true;
        completeResponseSegment(previous, activeStreamNode);
        const original = assistantNode.metadata;
        node = ports.nodes.createNode({
          role: segment.kind,
          content: "",
          parentId: activeStreamNode.id,
          status: "waiting",
          metadata: {
            agentId: original?.agentId,
            agentName: original?.agentName,
            agentDisplayName: original?.agentDisplayName,
            ...(original?.origin ? { origin: { ...original.origin } } : {}),
            profileId: original?.profileId,
            modelId: original?.modelId,
            profileName: original?.profileName,
            modelName: original?.modelName,
            modelIcon: original?.modelIcon,
            providerType: original?.providerType,
            requestParameters: original?.requestParameters,
            waitingPhase: "requesting",
            ...(segment.kind === "assistant"
              ? {
                  requestStartTime:
                    nextAssistantStartTime ??
                    activeStreamNode.metadata?.requestEndTime ??
                    receivedAt,
                }
              : {}),
          },
        });
        // Insert each phase before queued follow-ups so their paths keep
        // depending on the active request as its generation marker advances.
        // Chained mode stores the queue marker on the user's assistant child.
        const queuedChildren = activeStreamNode.childrenIds.filter((id) => {
          const child = session.nodes[id];
          if (!child) return false;
          return (
            resolveMessageDisplayStatus(child) === "queued" ||
            (child.role === "user" &&
              child.childrenIds.some((childId) => {
                const reply = session.nodes[childId];
                return reply && resolveMessageDisplayStatus(reply) === "queued";
              }))
          );
        });
        const selectedChildId = activeStreamNode.lastSelectedChildId;
        ports.nodes.addNodeToSession(session, node);
        // Cache the session proxy so metadata replacements notify stream consumers.
        node = session.nodes[node.id];
        for (const childId of queuedChildren) {
          ports.nodes.reparentSubtree(session, childId, node.id);
        }
        if (selectedChildId && queuedChildren.includes(selectedChildId)) {
          activeStreamNode.lastSelectedChildId = node.id;
          node.lastSelectedChildId = selectedChildId;
        }

        const responseNodeId = node.id;
        if (session.activeLeafId === activeStreamNode.id) {
          ports.nodes.updateActiveLeaf(session, responseNodeId);
        } else if (
          ports.nodes
            .getNodePath(session, session.activeLeafId)
            .some((ancestor) => ancestor.id === responseNodeId)
        ) {
          // Keep the queued leaf selected and refresh its reparented path.
          ports.nodes.updateActiveLeaf(session, session.activeLeafId);
        }
      }
      segmentNodes.set(segment.index, node);
      activeStreamNode = node;
    }
    const toolCallsChanged =
      segment.toolCalls &&
      (segment.toolCalls.length !== node.metadata?.toolCalls?.length ||
        segment.toolCalls.some((call, index) => {
          const previous = node.metadata?.toolCalls?.[index];
          return (
            call.toolName !== previous?.toolName ||
            call.status !== previous?.status
          );
        }));
    node.metadata = {
      ...node.metadata,
      vcpResponse: {
        requestId: assistantNode.id,
        kind: segment.kind,
        round: segment.round,
        toolRequest: segment.toolRequest,
        responseId: segment.responseId,
        finishReason: segment.finishReason,
        toolStatus: segment.toolStatus,
        contextReplay: { ...segment.contextReplay },
      },
      ...(segment.usage ? { usage: segment.usage } : {}),
      ...(segment.finishReason && !node.metadata?.requestEndTime
        ? { requestEndTime: receivedAt }
        : {}),
      ...(segment.toolCalls
        ? {
            toolCalls: segment.toolCalls.map((call, index) => ({
              ...call,
              requestId: `${assistantNode.id}:vcp:${segment.index}:${index}`,
              resultMetadata: { source: "vcp-upstream" },
            })),
          }
        : {}),
    };
    if (segment.kind === "assistant" && segment.usage)
      ports.handleStreamUsage?.(session, node.id, segment.usage);
    // The first checkpoint must already identify the upstream segment.
    if (newSegment) params.onResponseNode?.(node);
    hosted?.push(
      chunk,
      node,
      segment.parts.length + (node.id === assistantNode.id ? basePartCount : 0)
    );
    // Receipts can finish long before the next model frame or periodic save.
    if (newSegment || toolCallsChanged || hostedCall)
      ports.publishStreamMetadata?.();
    if (nativePreview && chunk.toolCallDeltas?.length)
      ports.reportNativeToolPreview?.(
        nativePreview.push(node.id, chunk.toolCallDeltas)
      );
    if (contentDelta || reasoningDelta || hostedCall || nativeCall) {
      hasReceivedStreamData = true;
      if (segment.kind === "tool") {
        nextAssistantStartTime = receivedAt;
      } else {
        node.metadata.requestStartTime ??= receivedAt;
        node.metadata.firstTokenTime ??= receivedAt;
        node.status = "generating";
        nextAssistantStartTime = undefined;
      }
    }
    if (ports.handleMessagePart && partEvents) {
      for (const event of partEvents)
        ports.handleMessagePart(session, node.id, event);
    } else {
      if (contentDelta)
        ports.handleStreamUpdate(session, node.id, contentDelta, false);
      if (reasoningDelta)
        ports.handleStreamUpdate(session, node.id, reasoningDelta, true);
    }
    if (
      segment.kind === "assistant" &&
      (segment.finishReason || node.status === "complete")
    )
      completeResponseSegment(segment, node);
  };

  const snapshotRecorder =
    snapshotSources && snapshotEpoch !== undefined
      ? ports.snapshots.createRecorder({
          signal: abortController.signal,
          sessionId: session.id,
          requestId: assistantNode.id,
          triggerNodeId:
            currentPathToUserNode[currentPathToUserNode.length - 1]?.id,
          logicalProfileId: agentConfig.profileId,
          logicalModelId: agentConfig.modelId,
          isVcpTextChannel: pipelineContext.isVcpTextChannel,
          sources: snapshotSources.sources,
          transformations: snapshotTrace?.finish(),
          toolDelivery: params.toolDelivery,
          presetConditionSkips: pipelineContext.sharedData.get(
            "presetConditionSkips"
          ),
          presetToolWarnings:
            pipelineContext.sharedData.get("presetToolWarnings"),
          epoch: snapshotEpoch,
          assistantNodeIds: () => [
            ...new Set([
              assistantNode.id,
              ...[...segmentNodes.values()].map((node) => node.id),
            ]),
          ],
        })
      : undefined;

  try {
    let activeAttempt: number | undefined;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const canUpdate = () =>
        activeAttempt === attempt && !abortController.signal.aborted;
      try {
        throwIfCancelled();
        activeAttempt = attempt;
        let liveUsage: TokenUsage | undefined;
        const request: LlmRequestOptions = {
          profileId: agentConfig.profileId,
          modelId: agentConfig.modelId,
          requestId: assistantNode.id,
          messages: messagesForRequest,
          inspectorContext: {
            toolName: "llm-chat",
            sessionId: session.id,
            purpose: "chat",
          },
          ...effectiveParams,
          streamOptions: {
            ...effectiveParams.streamOptions,
            includeUsage: effectiveParams.streamOptions?.includeUsage ?? true,
          },
          hostedVcpCalls: !!hosted,
          managedNativeTools: params.nativeTools?.adapterId,
          disableManagedToolCalls: params.replyOnly || undefined,
          omitNativeToolParameters:
            params.replyOnly || (!!params.toolDelivery && !params.nativeTools),
          ...(params.nativeTools && {
            messages: messagesForRequest,
            tools: params.nativeTools.declarations.length
              ? params.nativeTools.declarations
              : undefined,
          }),
          continuation: isContinuation ? continuationSettings : undefined,
          requestCapture: snapshotRecorder?.capture,
          transportObserver: {
            onOutput: () => {
              if (!canUpdate() || segmenter) return;
              hasReceivedStreamData = true;
              (activeStreamNode.metadata ??= {}).firstTokenTime ??= Date.now();
            },
            onRequest: () => {
              if (!canUpdate()) return;
              meter?.reset();
              if (nativePreview) {
                nativePreview.reset();
                ports.reportNativeToolPreview?.();
              }
              if (liveUsage) {
                const metadata = assistantNode.metadata;
                if (metadata) {
                  delete metadata.usage;
                  delete metadata.providerUsage;
                  delete metadata.usageIncomplete;
                  delete metadata.contentTokens;
                }
              }
              liveUsage = undefined;
            },
            onUsage: ({ usage }) => {
              if (
                !canUpdate() ||
                segmenter ||
                usage.isLocalEstimated ||
                usage.providerUsageStatus === "missing"
              )
                return;
              if (!observeVcp) meter?.report(usage);
              liveUsage = mergeTokenUsage(liveUsage, usage);
              if (liveUsage)
                ports.handleStreamUsage?.(session, assistantNode.id, liveUsage);
            },
          },
          ...(hosted || observeVcp || params.nativeTools
            ? {
                ...(observeVcp && {
                  streamOptions: {
                    ...effectiveParams.streamOptions,
                    includeUsage: true,
                  },
                }),
                onResponseChunk: (chunk) => {
                  if (canUpdate()) onResponseChunk(chunk);
                },
              }
            : {}),
          stream: ports.getSettings().uiPreferences.isStreaming,
          signal: abortController.signal,
          timeout: ports.getSettings().requestSettings.timeout,
          onMessagePart:
            ports.handleMessagePart &&
            ports.getSettings().uiPreferences.isStreaming
              ? (event) => {
                  if (!canUpdate() || hasResponseChunks) return;
                  hasReceivedStreamData = true;
                  if (!observeVcp) {
                    if (event.type === "part-delta") meter?.append(event.delta);
                    else if (event.type === "part-start")
                      meter?.append(event.part.text);
                  }
                  ports.handleMessagePart!(session, assistantNode.id, event);
                }
              : undefined,
          onStream: ports.getSettings().uiPreferences.isStreaming
            ? (chunk: string) => {
                if (!canUpdate() || hasResponseChunks) return;
                hasReceivedStreamData = true;
                if (!observeVcp) meter?.append(chunk);
                ports.handleStreamUpdate(
                  session,
                  assistantNode.id,
                  chunk,
                  false
                );
              }
            : undefined,
          onReasoningStream: ports.getSettings().uiPreferences.isStreaming
            ? (chunk: string) => {
                if (!canUpdate() || hasResponseChunks) return;
                hasReceivedStreamData = true;
                if (!observeVcp) meter?.append(chunk);
                ports.handleStreamUpdate(
                  session,
                  assistantNode.id,
                  chunk,
                  true
                );
              }
            : undefined,
          onPartialImage: ports.getSettings().uiPreferences.isStreaming
            ? (base64: string, index: number) => {
                if (!canUpdate()) return;
                // 这是流式预览图，我们存入元数据供 UI 渲染，避免污染正文
                if (!session.nodes || !session.nodes[activeStreamNode.id])
                  return;
                const node = session.nodes[activeStreamNode.id];
                if (!node.metadata) node.metadata = {};
                const previews = [
                  ...(node.metadata.partialImagePreviews || []),
                ];
                previews[index] = base64;
                node.metadata.partialImagePreviews = previews;
              }
            : undefined,
        };
        if (attempt === 0) {
          const metadata = (activeStreamNode.metadata ??= {});
          metadata.waitingPhase = "requesting";
          metadata.requestStartTime = Date.now();
          assistantNode.metadata = metadata;
          await ports.beforeRequest?.();
          throwIfCancelled();
        }
        response = await ports.sendRequest(request, mediaScope);
        activeAttempt = undefined;
        throwIfCancelled();
        break;
      } catch (error) {
        activeAttempt = undefined;
        const isAbort = ports.isAbortError(error, abortController.signal);
        // 检查 error 对象是否为 400 错误或 INVALID_ARGUMENT，避免重试
        const isBadRequest =
          error &&
          typeof error === "object" &&
          (("code" in error && (error as any).code === 400) ||
            ("status" in error &&
              (error as any).status === "INVALID_ARGUMENT"));

        // 识别 429 (限流) 错误
        const isRateLimit =
          error &&
          typeof error === "object" &&
          (("code" in error && (error as any).code === 429) ||
            ("status" in error && (error as any).status === 429) ||
            (error instanceof Error &&
              /429|too many requests|rate limit/i.test(error.message)));

        // 自动重试状态码白名单：有明确状态码且未命中白名单时不再重试
        // （2xx / 504 / 524 始终排除）；无状态码的超时/网络错误不受限。
        const statusCode = readErrorStatusCode(error);
        const retryStatusConfig =
          ports.getSettings().requestSettings.retryStatusCodes ??
          DEFAULT_RETRY_STATUS_CODES;
        const statusAllowsRetry =
          statusCode === undefined ||
          isRetryableStatusCodeFromConfig(statusCode, retryStatusConfig);

        const shouldRetry =
          !(
            error &&
            typeof error === "object" &&
            "retryable" in error &&
            error.retryable === false
          ) &&
          !isAbort &&
          !isBadRequest &&
          !hasReceivedStreamData &&
          statusAllowsRetry &&
          consumeReplyRetry(retryBudget);

        if (shouldRetry) {
          let delayTime =
            retryMode === "exponential"
              ? retryInterval * Math.pow(2, retryBudget.used - 1)
              : retryInterval;

          // 如果是限流错误，追加 5000ms 惩罚性等待
          if (isRateLimit) {
            delayTime += 5000;
            logger.warn(
              `⚠️ 遭遇 429 限流，将进行惩罚性等待 ${delayTime}ms 后重试...`,
              { attempt: attempt + 1, error }
            );
          } else {
            logger.info(`请求失败，准备进行第 ${attempt + 1} 次重试...`, {
              delayTime,
              error,
            });
          }

          await waitForExecutionDelay(delayTime, abortController.signal);
          continue;
        }
        if (
          !statusAllowsRetry &&
          statusCode !== undefined &&
          !isAbort &&
          !isBadRequest
        ) {
          logger.info(`状态码 ${statusCode} 不在自动重试号段内，跳过重试`, {
            attempt,
            statusCode,
          });
        }
        // Flush through the handler that owns the stream buffers before the
        // orchestrator records the error through its separate handler instance.
        const interruptedNodes = segmentNodes.size
          ? segmentNodes.values()
          : [assistantNode];
        for (const node of interruptedNodes) {
          ports.completeStreamSegment(session, node.id);
        }
        throw error;
      }
    }

    const vcpMedia = ports.getVcpMediaResults?.() ?? [];
    try {
      if (response) {
        const consumesNativeToolCalls = Boolean(
          params.nativeTools?.declarations.length && response.toolCalls?.length
        );
        // Attach callback media to its tool segment, or to the assistant in unsplit history.
        for (const image of vcpMedia) {
          const toolSegments =
            segmenter?.segments.filter(({ kind }) => kind === "tool") ?? [];
          const segment =
            toolSegments.find(({ content }) => content.includes(image.id)) ??
            (toolSegments.length === 1 ? toolSegments[0] : undefined);
          const node =
            (segment && segmentNodes.get(segment.index)) || activeStreamNode;
          node.localMedia = [...(node.localMedia ?? []), image];
        }
        if (segmenter?.segments.length) {
          await Promise.all(
            [...segmentUsageUpdates.values()].map((update) => update.promise)
          );
          throwIfCancelled();
          const priorMessages = [...messagesForRequest];
          const lastAssistant = [...segmenter.segments]
            .reverse()
            .find((segment) => segment.kind === "assistant");
          for (const segment of segmenter.segments) {
            const node = segmentNodes.get(segment.index)!;
            if (segment.kind === "tool") {
              ports.completeStreamSegment(session, node.id);
            } else {
              const segmentResponse = {
                ...response,
                parts: segment.parts,
                content: segment.content,
                reasoningContent: segment.reasoningContent,
                reasoningArtifacts:
                  segment === lastAssistant
                    ? response.reasoningArtifacts
                    : undefined,
                usage: segment.usage,
                providerUsage: node.metadata?.providerUsage,
                estimatedUsage: node.metadata?.estimatedUsage,
                finishReason: segment.finishReason,
                images: segment === lastAssistant ? response.images : undefined,
                toolCalls: undefined,
              };
              await ports.validateAndFixUsage(
                segmentResponse,
                agentConfig.modelId,
                priorMessages as any
              );
              throwIfCancelled();
              if (segment === lastAssistant)
                saveUsage(node, segmentResponse.usage);
              await ports.finalizeNode(
                session,
                node.id,
                segmentResponse,
                executionAgent.id,
                // Empty tool rounds are expected; only diagnose the final reply.
                segment !== lastAssistant ||
                  segment.toolRequest === true ||
                  consumesNativeToolCalls
              );
            }
            priorMessages.push({
              role: segment.kind === "tool" ? "user" : "assistant",
              content: segment.content,
              reasoningContent: segment.reasoningContent,
              reasoningArtifacts: undefined,
              prefix: undefined,
            });
          }
        } else {
          await ports.validateAndFixUsage(
            response,
            agentConfig.modelId,
            messagesForRequest as any
          );
          throwIfCancelled();
          saveUsage(
            session.nodes[assistantNode.id] ?? assistantNode,
            response.usage
          );
          await ports.finalizeNode(
            session,
            assistantNode.id,
            response,
            executionAgent.id,
            consumesNativeToolCalls
          );
        }

        throwIfCancelled();
        snapshotRecorder?.supplement(response);

        try {
          const sessionIndex = ports.getSessionIndex(session.id);
          if (
            sessionIndex &&
            !consumesNativeToolCalls &&
            !ports.wasContextCompaction?.()
          ) {
            // 摘要任务独立于本次流式回复收尾；下一次请求在编排层等待。
            void ports
              .checkAndCompress(sessionIndex, session, activeStreamNode.id)
              .catch((error) => {
                logger.warn("自动上下文压缩执行失败", error);
              });
          }
        } catch (error) {
          logger.warn("自动上下文压缩执行失败", error);
        }
      }
    } catch (error) {
      for (const node of segmentNodes.size
        ? segmentNodes.values()
        : [assistantNode]) {
        ports.completeStreamSegment(session, node.id);
      }
      throw error;
    }

    // Earlier VCP receipts have their own history nodes. Pair just the final
    // assistant segment with the local tool result when replaying this call.
    const tail = segmenter?.segments[segmenter.segments.length - 1];
    return {
      response:
        params.toolDelivery?.transport === "vcp_mixed" &&
        response?.toolCalls?.length &&
        tail?.kind === "assistant"
          ? {
              ...response,
              content: tail.content,
              reasoningContent: tail.reasoningContent,
            }
          : response,
      messagesForRequest,
      mediaScope: extendMediaScope(mediaScope, vcpMedia),
    };
  } finally {
    await Promise.allSettled(
      [...segmentUsageUpdates.values()].map((update) => update.promise)
    );
    const replyAttempt = replyObserver
      ? !isStreaming && response
        ? observeNonStreamToolReply(assistantNode, response)
        : replyObserver.snapshot(
            session.nodes[assistantNode.id] ?? assistantNode,
            segmentNodes,
            response ?? undefined
          )
      : {
          text:
            response?.content ??
            getMessageText(session.nodes[assistantNode.id] ?? assistantNode),
          pendingTools: false,
          response: response ?? undefined,
        };
    params.onReplyAttempt?.({
      ...replyAttempt,
      handoff: ports.wasToolHandoff?.(),
      contextCompaction: ports.wasContextCompaction?.(),
    });
    await snapshotRecorder?.flush();
  }
}
