// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { MEDIA_GENERATION_METHODS, MEDIA_TASK_STATUS } from "../../shared/runtime/media-generation";
import { deliverPreviewArtifacts } from "./preview-artifacts";
import { getMessageText } from "../../shared/chat/content";
import { recentUserIntent } from "../../shared/chat/user-intent";
import { buildApprovalConversation } from "../../shared/chat/approval-context";
import { llmHttpFetch } from "../../background-runtime/host/network/node-fetch";
import { observeVcpHandoff } from "./vcp-stream-handoff";
import os from "node:os";
import { version } from "../../../package.json";
import type { ChatTranscriptionPreparation } from "./transcription-preparation";
import type { BackendServices } from "../services";
import type { ChatSessionIndex } from "../../shared/chat/session";
import type { ChatPipelineScope } from "./pipeline-runtime";
import type { ChatResponseRuntime } from "./response-runtime";
import type { ChatMaintenanceRuntime } from "./maintenance-runtime";
import type { ChannelModelServices } from "../../llm-apis/execution/modelServices";
import type { ChatGenerationSessionScope } from "./generation-session-runtime";
import type { OrchestrateParams } from "./execution/types";
import {
  runChatOrchestration,
  type ChatOrchestrationPorts,
} from "./execution/chat-orchestrator";
import type { SingleNodeExecuteParams } from "./execution/types";
import { resolveChatToolPlan } from "./execution/tool-plan";
import {
  executeSingleNode,
  type SingleNodeExecutionPorts,
} from "./execution/single-node-executor";
import { buildEffectiveParameters } from "../../shared/chat/parameter-config";
import { createPortableSnapshotRecorder } from "./execution/request-snapshot-recorder";
import { CONTEXT_ANCHORS } from "../../shared/chat/anchors";
import { isAbortError } from "../../llm-apis/errors";
import { waitForOwnerOperation } from "../../utils/waitForOwnerOperation";
import { executionNodes } from "./execution-nodes";
import { AsyncLocalStorage } from "node:async_hooks";
import type { ToolMediaScope } from "../tools/types";
import type { LocalMediaReference } from "../../types/local-media";
import type { VcpImageResultProjection } from "../vcp/tools";
import { agentImageUnavailable } from "./image-references";
import { prepareTokenInput } from "./context-utils/token-input-runtime";
import { chatMediaTokenOptions } from "./media-input";
import { fail, sessionIndex } from "./document";
import { createModuleLogger } from "../logging";
import { createAgentCompactionRuntime } from "./agent-compaction-runtime";
import { ContextCompacted } from "./execution/agent-compaction";
const logger = createModuleLogger("backend/chat/single-node");
export interface BackendSingleNodeOptions {
  /** Prepared from saved backend state before the generation was accepted. Ownership transfers on success. */
  pipeline: ChatPipelineScope;
}
/** Production single-model-turn assembly. Public sending and full orchestration are assembled separately. */
export class ChatSingleNodeRuntime {
  private scopes = new Map<() => Promise<void>, () => void>();
  private stopping?: Promise<void>;
  constructor(
    private backend: BackendServices,
    private responses: ChatResponseRuntime,
    private maintenance: ChatMaintenanceRuntime,
    private models: () => ChannelModelServices | undefined,
    private transcriptions: ChatTranscriptionPreparation,
    private resolveControlProxy: (url: string) => Promise<string> = async () =>
      ""
  ) {}
  createScope(
    owner: ChatGenerationSessionScope,
    options: BackendSingleNodeOptions
  ) {
    if (this.stopping) fail("CHAT_GENERATION_STOPPED", "聊天执行服务正在退出");
    owner.signal.throwIfAborted();
    const { pipeline } = options,
      binding = owner.snapshot.binding;
    if (
      pipeline.agent.id !== binding.agentId ||
      pipeline.agent.repositoryRevision !== binding.agentRevision ||
      pipeline.profile.id !== binding.profileId ||
      !pipeline.profile.models.some((model) => model.id === binding.modelId)
    )
      fail(
        "CHAT_GENERATION_BINDING_CONFLICT",
        "生成绑定已变化，请重新发起生成"
      );
    const lifetime = new AbortController(),
      signal = AbortSignal.any([
        owner.signal,
        pipeline.signal,
        lifetime.signal,
      ]);
    const executionController = new AbortController();
    const abortExecution = () => executionController.abort(signal.reason);
    signal.addEventListener("abort", abortExecution, { once: true });
    if (signal.aborted) abortExecution();
    const known = new Set(owner.snapshot.nodeIds),
      streamed = new Set<string>();
    const writes = new Set<Promise<unknown>>(),
      background = new Set<Promise<unknown>>();
    let failure: unknown, disposed: Promise<void> | undefined;
    let modelScope: ReturnType<ChannelModelServices["createScope"]> | undefined;
    const requestContext = new AsyncLocalStorage<{
      nodeId: string;
      mediaScope: ToolMediaScope;
      projectImageResult: VcpImageResultProjection;
    }>();
    let executing = false,
      sealing = false;
    const executions = new Set<Promise<unknown>>();
    const trackWrite = (task: Promise<unknown>) => {
      writes.add(task);
      void task.then(
        () => writes.delete(task),
        (error) => {
          writes.delete(task);
          failure ??= error;
          lifetime.abort(error);
        }
      );
    };
    const registerNode = (id: string) => {
      if (known.has(id)) return;
      known.add(id);
      trackWrite(owner.persistSession(owner.session));
    };
    const completeBuffers = () => {
      for (const id of streamed) response.flushStreamBuffers(owner.session, id);
    };
    const response = this.responses.createScope({
      signal,
      getRequestSettings: () => pipeline.settings.requestSettings,
      calculateTokens: (...args) =>
        pipeline.tokenPorts
          .getContextTokenCalculator()
          .calculateTokens(...args),
      publishDelta: (delta) => owner.publishDelta(delta),
      persistSession: async (session, first) => {
        if (sealing) return;
        // Publish the transition to generating, including first-token metadata.
        // Later text deltas are durable already; compact only their journal.
        completeBuffers();
        if (first) await owner.persistSession(session);
        else await owner.compactStreams();
      },
    });
    const closeBuffers = () => {
      for (const id of streamed) {
        const node = owner.session.nodes[id],
          status = node?.status;
        response.completeStreamSegment(owner.session, id);
        if (node) node.status = status;
      }
    };
    owner.beforeStop(() => {
      sealing = true;
      closeBuffers();
    });
    const maintenance = this.maintenance.createScope({
      pipeline,
      modelId: binding.modelId,
      signal,
      speedTask: owner.speedTask,
      persistSession: async (index, detail) => {
        completeBuffers();
        await owner.persistSession({ ...detail, ...index });
        index.repositoryRevision = detail.repositoryRevision =
          owner.snapshot.sessionRevision;
      },
    });
    void maintenance.catch(() => {});
    const getModels = () => {
      signal.throwIfAborted();
      if (!modelScope) {
        const models = this.models();
        if (!models)
          fail(
            "CHAT_MODELS_UNAVAILABLE",
            "后台模型服务尚未连接，请重新启动应用"
          );
        modelScope = models.createScope({
          signal,
          vcpWsUrl: pipeline.vcpWsUrl,
          bindVcpCallback: (url, requestSignal) =>
            this.backend.vcpRuntime.bindAgentCallback(
              url,
              {
                agent: { id: binding.agentId },
                owner: {
                  kind: "chatGeneration",
                  sessionId: owner.receipt.sessionId,
                  generationId: owner.receipt.id,
                },
                ...requestContext.getStore()?.mediaScope,
                recentUserMessage: recentUserIntent(
                  executionNodes.getNodePath(
                    owner.session,
                    requestContext.getStore()?.nodeId ??
                      owner.receipt.assistantNodeId
                  )
                )?.slice(0, 8192),
                conversation: buildApprovalConversation(
                  executionNodes.getNodePath(
                    owner.session,
                    requestContext.getStore()?.nodeId ??
                      owner.receipt.assistantNodeId
                  )
                ),
              },
              requestSignal,
              requestContext.getStore()?.projectImageResult
            ),
          headers: {
            appName: "AIO Hub",
            appVersion: version,
            userAgent: `AIOHub/${version}`,
            secChUa: '"AIO Hub"',
            secChUaPlatform: os.platform(),
            acceptLanguage: Intl.DateTimeFormat().resolvedOptions().locale,
          },
        });
      }
      return modelScope;
    };
    const currentIndex = () =>
      sessionIndex(owner.session, owner.snapshot.sessionRevision);
    const publishIndex = (index: ChatSessionIndex) =>
      Object.assign(owner.session, index, {
        repositoryRevision: owner.snapshot.sessionRevision,
      });
    const compaction = createAgentCompactionRuntime({
      owner,
      pipeline,
      claimUserHandoff: () =>
        this.backend.chatSessions.claimToolHandoff(
          owner.receipt.id,
          owner.receipt.sessionId
        ),
      persist: async (draft) => {
        completeBuffers();
        await owner.persistSession(draft);
      },
      runCompression: async (count, operation) =>
        (await maintenance).runAgentCompression(
          owner.session.id,
          () => owner.snapshot.sessionRevision,
          count,
          operation,
          async () => {
            await owner.refreshSession();
            const tail =
              owner.snapshot.nodeIds.slice(-1)[0] ??
              owner.snapshot.assistantNodeId;
            throw new ContextCompacted(
              owner.session.nodes[tail]?.parentId ?? tail,
              false
            );
          }
        ),
      registerBackground: (_count, ids, cancel) =>
        this.maintenance.registerBackgroundCompression(
          owner.session.id,
          owner.snapshot.sessionRevision,
          ids,
          cancel
        ),
      withCommit: async (operation) => {
        const controller = new AbortController();
        const lock = await this.maintenance.acquireCompression(
          owner.session.id,
          signal,
          () => controller.abort()
        );
        try {
          if (lock.waited) await owner.refreshSession();
          return await operation(AbortSignal.any([signal, controller.signal]));
        } finally {
          lock.release();
        }
      },
      sendSummary: async (request) => {
        const models = await waitForOwnerOperation(getModels, signal);
        return models.sendRequest(request, {
          toolId: "llm-chat",
          purpose: "context-compress",
          sessionId: owner.session.id,
          agentId: pipeline.agent.id,
          agentName: pipeline.agent.displayName || pipeline.agent.name,
          taskId: owner.speedTask?.id ?? owner.snapshot.id,
          speedTask: owner.speedTask,
        });
      },
    });
    const flush = async () => {
      completeBuffers();
      await response.flush();
      await Promise.allSettled(writes);
      await owner.flush();
      if (failure) throw failure;
    };
    const dispose = () =>
      (disposed ??= (async () => {
        closeBuffers();
        compaction.cancel();
        lifetime.abort();
        try {
          await Promise.allSettled(executions);
          await response.dispose();
          await Promise.allSettled(writes);
          await maintenance.then(
            (scope) => scope.dispose(),
            () => {}
          );
          await modelScope?.then(
            (scope) => scope.dispose(),
            () => {}
          );
          await pipeline.dispose();
        } finally {
          signal.removeEventListener("abort", abortExecution);
          this.scopes.delete(dispose);
        }
      })());
    owner.defer(dispose);
    this.scopes.set(dispose, completeBuffers);
    const execute = async (params: SingleNodeExecuteParams) => {
      signal.throwIfAborted();
      if (executing)
        fail("CHAT_GENERATION_BUSY", "本次生成仍在执行，请等待当前请求完成");
      if (
        params.session !== owner.session ||
        owner.session.nodes[params.assistantNode.id] !== params.assistantNode
      )
        fail(
          "CHAT_GENERATION_BINDING_CONFLICT",
          "请求需要使用本次生成的会话与消息"
        );
      executing = true;
      let toolHandoff = false;
      let contextHandoff = false;
      let compressionContext:
        import("../../shared/chat/pipeline/types").PipelineContext | undefined;
      let compactionBudget:
        { limit: number; tokens: number; threshold: number } | undefined;
      let metadataCheckpoint: ReturnType<typeof setTimeout> | undefined;
      const vcpMedia = new Map<string, LocalMediaReference>();
      const task = (async () => {
        try {
          const upkeep = await waitForOwnerOperation(() => maintenance, signal);
          // beforeRequest publishes a reserved assistant once it becomes visible.
          if (params.assistantNode.metadata?.waitingPhase !== "preparing")
            registerNode(params.assistantNode.id);
          const ports: SingleNodeExecutionPorts = {
            beforeRequest: async () => {
              await waitForOwnerOperation(getModels, signal);
              signal.throwIfAborted();
              params.assistantNode.metadata!.requestStartTime = Date.now();
              await owner.persistSession(owner.session);
              known.add(params.assistantNode.id);
            },
            getSettings: () => pipeline.settings,
            getSessionIndex: (id) =>
              id === owner.session.id ? currentIndex() : undefined,
            getProfileById: (id) =>
              pipeline.profiles.find((profile) => profile.id === id),
            buildEffectiveParameters,
            getAvailableAnchors: () => CONTEXT_ANCHORS,
            loadWorldbooks: (ids) => pipeline.loadWorldbooks(ids),
            getAssetById: (id) => pipeline.attachments.getAssetById(id),
            ensureTranscriptions: async (
              assets,
              modelId,
              profileId,
              forceAssetIds,
              generatedAssetIds
            ) => {
              try {
                return await this.transcriptions.ensure({
                  operationId: owner.snapshot.id,
                  assets,
                  modelId,
                  profileId,
                  forceAssetIds,
                  optionalAssetIds: generatedAssetIds,
                  settings: pipeline.settings,
                  profiles: pipeline.profiles,
                  signal,
                });
              } finally {
                await pipeline.attachments.invalidateAssets(
                  assets.map((asset) => asset.id)
                );
              }
            },
            executePipeline: async (context) => {
              if (
                pipeline.agent.parameters?.contextCompression?.enabled &&
                pipeline.agent.parameters?.contextCompression?.autoTrigger !==
                  false
              ) {
                const budget = context.sharedData.get("requestBudget");
                budget.beforeLimit = compaction.beforeLimit(params);
              }
              context.reportPreparation = owner.reportPreparation;
              owner.reportPreparation("正在准备上下文…");
              try {
                await pipeline.execute(context);
                compressionContext = context;
              } finally {
                owner.reportPreparation();
              }
              compactionBudget = context.sharedData.get("compactionBudget");
              // Accepted send inputs own their statistics; transcriptions and slicing are now ready.
              const model = pipeline.profile.models.find(
                (model) => model.id === binding.modelId
              )!;
              const mediaOptions = chatMediaTokenOptions(
                pipeline.profile,
                model.id,
                model.capabilities,
                pipeline.agent.parameters?.imageCompression
              );
              const refreshed = context.sharedData.get("updatedAssetsMap") as
                | Map<string, import("../../types/asset-management").Asset>
                | undefined;
              let updated = false;
              for (const id of owner.snapshot.inputNodeIds ?? []) {
                signal.throwIfAborted();
                const node = owner.session.nodes[id];
                if (
                  !node ||
                  node.role !== "user" ||
                  node.metadata?.contentTokens !== undefined
                )
                  continue;
                try {
                  const prepared = await waitForOwnerOperation(
                    () =>
                      prepareTokenInput(
                        {
                          text: getMessageText(node),
                          modelId: model.id,
                          profileId: pipeline.profile.id,
                          hasVision: model.capabilities?.vision === true,
                          assets: (node.attachments ?? []).map(
                            (asset) => refreshed?.get(asset.id) ?? asset
                          ),
                          virtualAttachments: node.virtualAttachments,
                        },
                        pipeline.attachments
                      ),
                    signal
                  );
                  const tokens = await waitForOwnerOperation(
                    () =>
                      pipeline.tokens.calculateMessageTokens(
                        prepared.combinedText,
                        model.id,
                        prepared.mediaAttachments,
                        mediaOptions
                      ),
                    signal
                  );
                  signal.throwIfAborted();
                  node.metadata = {
                    ...node.metadata,
                    contentTokens: tokens.count,
                  };
                  updated = true;
                } catch (error) {
                  signal.throwIfAborted();
                  logger.warn("发送消息 Token 统计暂未完成", {
                    sessionId: owner.session.id,
                    nodeId: id,
                    error,
                  });
                }
              }
              if (updated) await owner.persistSession(owner.session);
            },
            sendRequest: async (request, mediaScope) => {
              const model = await waitForOwnerOperation(getModels, signal);
              if (compressionContext && pipeline.profile.type !== "virtual")
                pipeline.rememberCompressionContext?.(
                  compressionContext,
                  request
                );
              const projectImageResult: VcpImageResultProjection = async (
                value,
                callbackSignal,
                readText,
                method
              ) => {
                const result = value as
                  | {
                      localMedia?: LocalMediaReference[];
                      success?: boolean;
                      question?: string;
                      task_id?: string;
                    }
                  | undefined;
                const media =
                  result?.localMedia?.filter((item) => item.assetPath) ?? [];
                const assetIds = media.map((item) => item.id);
                // A generation owns its gallery. Inspection reuses the existing asset.
                const generated =
                  (MEDIA_GENERATION_METHODS.includes(method) ||
                    method === MEDIA_TASK_STATUS) &&
                  result?.task_id &&
                  result.success === true;
                if (generated)
                  for (const item of media) vcpMedia.set(item.id, item);
                const images = media.filter((item) => item.agentImageResult);
                if (!images.length) return { value, assetIds };
                const { modelId, profileId } = request;
                const receiver = pipeline.profiles
                  .find((profile) => profile.id === profileId)
                  ?.models.find((model) => model.id === modelId);
                const remaining = new Set(result!.localMedia);
                const { localMedia: _localMedia, ...receipt } = result!;
                const notes: string[] = [];
                for (const image of images) {
                  if (image.agentImageResult === "receipt") continue;
                  const config = pipeline.settings.transcription;
                  if (
                    receiver?.capabilities?.vision &&
                    (image.agentImageResult === "inspect" ||
                      !config.enabled ||
                      (config.strategy !== "always" &&
                        !config.smartPrioritizeTranscription))
                  )
                    continue;
                  let note: string | undefined;
                  try {
                    if (config.enabled) {
                      const asset = await pipeline.attachments.getAssetById(
                        image.id
                      );
                      if (
                        asset &&
                        !pipeline.attachments.transcription.computeWillUseTranscription(
                          asset,
                          modelId,
                          profileId
                        )
                      )
                        continue;
                      if (asset) {
                        const updated = await this.transcriptions.ensure({
                          operationId: owner.snapshot.id,
                          assets: [asset],
                          modelId,
                          profileId,
                          settings: pipeline.settings,
                          profiles: pipeline.profiles,
                          signal: callbackSignal,
                        });
                        await pipeline.attachments.invalidateAssets([asset.id]);
                        const relative = updated.get(image.id)?.metadata
                          ?.derived?.transcription?.path;
                        if (relative) {
                          const text = await readText(
                            await pipeline.resolveAssetPath(relative)
                          );
                          if (text.trim())
                            note = `\n[转写: ${image.name}]\n${text}\n`;
                        }
                      }
                    }
                  } catch (error) {
                    callbackSignal.throwIfAborted();
                    logger.warn("VCP 生成图片转写未送达", error);
                  }
                  remaining.delete(image);
                  notes.push(note ?? agentImageUnavailable(image.name));
                }
                return {
                  assetIds,
                  value: notes.length
                    ? {
                        ...result,
                        localMedia: [...remaining],
                        content: [
                          {
                            type: "text",
                            text:
                              JSON.stringify({
                                ...receipt,
                                success: true,
                                ...(result?.task_id && {
                                  task_id: result.task_id,
                                }),
                                count: assetIds.length,
                                assetIds,
                                ...(result?.question
                                  ? { question: result.question }
                                  : {}),
                              }) + notes.join(""),
                          },
                        ],
                      }
                    : value,
                };
              };
              const transport = params.toolDelivery?.transport;
              let userDemand = false,
                capacityDemand = false;
              let remoteDemand: ((wanted: boolean) => void) | undefined;
              const contextLimit = compactionBudget?.limit ?? 0;
              const capacityEnabled =
                contextLimit > 0 &&
                pipeline.agent.parameters?.contextCompression?.autoTrigger !==
                  false;
              let observedInput = compactionBudget?.tokens ?? 0,
                observedGrowth = 0;
              const observeCapacity = () => {
                if (
                  capacityEnabled &&
                  observedInput + observedGrowth >=
                    (compactionBudget?.threshold ??
                      Math.floor(contextLimit * 0.85))
                ) {
                  capacityDemand = true;
                  remoteDemand?.(true);
                }
              };
              const handoff =
                pipeline.profile.type !== "virtual" &&
                request.stream &&
                params.splitVcpResponses &&
                (transport === "upstream_managed" ||
                  transport === "vcp_distributed_text" ||
                  transport === "vcp_mixed")
                  ? observeVcpHandoff(
                      {
                        subscribe: (demand) => {
                          remoteDemand = demand;
                          return this.backend.chatSessions.observeRemoteHandoff(
                            owner.receipt.id,
                            owner.receipt.sessionId,
                            (wanted) => {
                              userDemand = wanted;
                              demand(userDemand || capacityDemand);
                            }
                          );
                        },
                        stop: (current, dispatch) =>
                          this.backend.chatSessions.stopAtRemoteBoundary(
                            owner.receipt.id,
                            owner.receipt.sessionId,
                            current,
                            () => {
                              toolHandoff = true;
                              return dispatch();
                            },
                            capacityDemand
                              ? async () => {
                                  contextHandoff = true;
                                  const stopped = await dispatch();
                                  if (!stopped) contextHandoff = false;
                                  return stopped;
                                }
                              : undefined
                          ),
                      },
                      request.signal ?? signal,
                      (url, init) =>
                        llmHttpFetch(
                          url,
                          {
                            ...init,
                            body: new TextEncoder().encode(String(init.body)),
                          },
                          {
                            bodyKind: "raw",
                            expandJson: false,
                            proxy: model.proxy,
                            relaxIdCerts:
                              pipeline.profile.relaxIdCerts === true,
                          },
                          this.resolveControlProxy
                        )
                    )
                  : undefined;
              try {
                return await requestContext.run(
                  {
                    nodeId: params.assistantNode.id,
                    mediaScope,
                    projectImageResult,
                  },
                  () =>
                    model.sendRequest(
                      {
                        ...request,
                        ...(handoff && {
                          transportObserver: {
                            ...handoff?.observer,
                            onRequest: (event) => {
                              request.transportObserver?.onRequest?.(event);
                              handoff.observer.onRequest?.(event);
                            },
                            onUsage: (event) => {
                              request.transportObserver?.onUsage?.(event);
                              if (event.usage.promptTokens > 0) {
                                observedInput = event.usage.promptTokens;
                                observedGrowth =
                                  event.usage.completionTokens ?? 0;
                                observeCapacity();
                              }
                            },
                          },
                          onResponseChunk: (chunk) => {
                            request.onResponseChunk?.(chunk);
                            if (capacityEnabled && chunk.content) {
                              // Growth is an estimate; the next provider input usage replaces its anchor.
                              observedGrowth +=
                                (chunk.content.length +
                                  (chunk.content.match(/[\u3400-\u9fff]/g)
                                    ?.length ?? 0)) /
                                3;
                              observeCapacity();
                            }
                            handoff?.chunk(chunk);
                          },
                        }),
                        signal: request.signal
                          ? AbortSignal.any([request.signal, signal])
                          : signal,
                      },
                      {
                        toolId: "llm-chat",
                        purpose: params.toolFollowup
                          ? "tool-followup"
                          : owner.snapshot.delegationDepth
                            ? "sub-agent"
                            : "chat",
                        sessionId: owner.session.id,
                        nodeId: params.assistantNode.id,
                        agentId: pipeline.agent.id,
                        agentName:
                          pipeline.agent.displayName || pipeline.agent.name,
                        taskId: owner.speedTask?.id ?? owner.snapshot.id,
                        speedTask: owner.speedTask,
                      }
                    )
                );
              } finally {
                await handoff?.dispose();
              }
            },
            // Segment identity, calls and receipts must reach windows even
            // while the upstream stream waits without text or periodic saves.
            wasToolHandoff: () => toolHandoff,
            wasContextCompaction: () => contextHandoff,
            publishStreamMetadata: () => {
              if (metadataCheckpoint) return;
              metadataCheckpoint = setTimeout(() => {
                metadataCheckpoint = undefined;
                if (sealing || signal.aborted) return;
                completeBuffers();
                trackWrite(owner.persistSession(owner.session));
              }, 100);
            },
            getVcpMediaResults: () => [...vcpMedia.values()],
            getPreviewImages: (node) =>
              this.backend.visualPreviews.images(owner.receipt.id, node),
            reportNativeToolPreview: owner.reportNativeToolPreview,
            reportContextUsage: owner.reportContextUsage,
            handleStreamUsage: response.handleStreamUsage,
            handleStreamUpdate: (session, id, chunk, reasoning) => {
              registerNode(id);
              streamed.add(id);
              response.handleStreamUpdate(session, id, chunk, reasoning);
            },
            handleMessagePart: (session, id, event) => {
              registerNode(id);
              streamed.add(id);
              response.handleMessagePart(session, id, event);
            },
            completeStreamSegment: response.completeStreamSegment,
            validateAndFixUsage: response.validateAndFixUsage,
            finalizeNode: async (...args) => {
              completeBuffers();
              await flush();
              await response.finalizeNode(...args);
              await owner.replaceOutput(args[0], [args[1]]);
            },
            checkAndCompress: (index, detail, targetLeafId) => {
              if (compaction.hasManagedCycle())
                return Promise.resolve({
                  success: false,
                  failureReason: "not-needed" as const,
                });
              const operation = upkeep
                .checkAndCompress(index, detail, undefined, targetLeafId)
                .then((result) => {
                  publishIndex(index);
                  return result;
                });
              background.add(operation);
              void operation
                .finally(() => background.delete(operation))
                .catch(() => {});
              return operation;
            },
            isAbortError: (error) => signal.aborted || isAbortError(error),
            nodes: executionNodes,
            snapshots: {
              prepare: (id) => this.backend.sessions.snapshots.prepare(id),
              reportError: (error) => logger.warn("保存请求诊断失败", error),
              createRecorder: (context) =>
                createPortableSnapshotRecorder(context, {
                  repository: this.backend.sessions.snapshots,
                  reportError: (error) =>
                    logger.warn("保存请求诊断失败", error),
                }),
            },
            logger,
          };
          const result = await executeSingleNode(
            {
              ...params,
              agentConfig: {
                profileId: binding.profileId,
                modelId: binding.modelId,
                parameters: pipeline.agent.parameters ?? {},
              },
              executionAgent: pipeline.agent,
              effectiveUserProfile: pipeline.userProfile ?? null,
              abortController: executionController,
              onResponseNode: (node) => {
                registerNode(node.id);
                params.onResponseNode?.(node);
              },
            },
            ports
          );
          await flush();
          return result;
        } finally {
          clearTimeout(metadataCheckpoint);
          executing = false;
        }
      })();
      executions.add(task);
      try {
        return await task;
      } finally {
        executions.delete(task);
      }
    };
    let orchestrating = false;
    const orchestrate = async (
      params: OrchestrateParams,
      requestApproval?: ChatOrchestrationPorts["requestApproval"]
    ) => {
      signal.throwIfAborted();
      if (orchestrating || executing)
        fail("CHAT_GENERATION_BUSY", "本次生成仍在执行，请等待完成");
      if (params.session !== owner.session)
        fail("CHAT_GENERATION_BINDING_CONFLICT", "编排需要使用本次生成的会话");
      orchestrating = true;
      let requestTitle = false;
      const tools = this.backend.chatTools.createScope(owner);
      try {
        const result = await runChatOrchestration(
          {
            ...params,
            toolPlan:
              params.toolPlan ??
              resolveChatToolPlan({
                profile: pipeline.profile,
                profiles: pipeline.profiles,
                modelId: binding.modelId,
                config: pipeline.agent.toolCallConfig,
                compression: pipeline.agent.parameters?.contextCompression,
                vcpWsUrl: pipeline.vcpWsUrl,
                registration: this.backend.vcpRuntime.distributedRegistration,
                discover: pipeline.macros.getToolDefinitions,
                searchContext: pipeline.macros.searchContext,
              }),
            session: owner.session,
            executionAgent: pipeline.agent,
            effectiveUserProfile: pipeline.userProfile ?? null,
            agentConfig: {
              profileId: binding.profileId,
              modelId: binding.modelId,
              parameters: pipeline.agent.parameters ?? {},
            },
            abortController: executionController,
          },
          {
            executeSingleNode: execute,
            getRequestSettings: () => pipeline.settings.requestSettings,
            resetReplyOutput: (id) => {
              completeBuffers();
              response.completeStreamSegment(owner.session, id);
            },
            publishReplyOutput: (id) =>
              owner.replaceOutput(owner.session, [id]),
            claimToolHandoff: () =>
              this.backend.chatSessions.claimToolHandoff(
                owner.receipt.id,
                owner.receipt.sessionId
              ),
            readToolConfig: async () =>
              (await this.backend.agents.get(binding.agentId))?.toolCallConfig,
            observeHistory: owner.observeHistory,
            readHistorySession: async (id) => (await this.backend.sessions.get(id))?.detail,
            readHistoryTags: async (id) => (await this.backend.agents.get(id))?.llmThinkRules?.map((rule) => rule.tagName) ?? [],
            isSilent: () => owner.snapshot.isSilent === true,
            ...tools,
            compactContext: (throughNodeId, summary, callerSignal) =>
              compaction.commit(throughNodeId, summary, callerSignal),
            adoptContextCompression: (tailId, callerSignal) =>
              compaction.adoptReady(tailId, callerSignal),
            requestApproval,
            waitForContextCompression: async (id, callerSignal) => {
              const waited = await this.maintenance.waitForContextCompression(
                id,
                callerSignal
              );
              if (waited) await owner.refreshSession();
              return waited;
            },
            getNodePath: executionNodes.getNodePath,
            updateActiveLeaf: executionNodes.updateActiveLeaf,
            persistSession: async (session) => {
              completeBuffers();
              await owner.persistSession(session);
            },
            handleNodeError: response.handleNodeError,
            generateSessionTopic: () => {
              requestTitle = true;
            },
            logger,
          }
        );
        if (result.status !== "cancelled")
          await compaction.finish(result.nodeId, signal);
        else compaction.cancel();
        await Promise.allSettled(background);
        await tools.flush();
        await flush();
        const final = owner.session.nodes[result.nodeId];
        const run = this.backend.visualPreviews.run(owner.receipt.id);
        if (
          run &&
          result.status === "complete" &&
          !result.stopReason &&
          final?.role === "assistant"
        ) {
          const metadata = (final.metadata ??= {});
          if (run.snapshots.size) {
            try {
              const { artifacts, assets } = await deliverPreviewArtifacts(
                getMessageText(final),
                run.snapshots,
                response.importAssetFromBytes,
                signal
              );
              if (artifacts.length) {
                metadata.previewArtifacts = artifacts;
                metadata.previewAssets = assets;
              }
            } catch (error) {
              signal.throwIfAborted();
              logger.warn("作品资源保存失败，保留其余回复", error);
            }
          }
          const drafts = await this.backend.finishCanvasDrafts(
            owner.receipt.id
          );
          if (drafts.length)
            metadata.canvasReviews = drafts.map(({ canvasId, id }) => ({
              canvasId,
              draftId: id,
            }));
          if (drafts.length || metadata.previewArtifacts?.length)
            await owner.persistSession(owner.session);
        }
        if (result.status === "cancelled") await owner.cancel();
        else
          await owner.finish(
            result.status === "complete" ? "completed" : "error",
            result.error instanceof Error
              ? result.error.message
              : result.error === undefined
                ? undefined
                : String(result.error)
          );
        if (requestTitle && owner.snapshot.status === "completed")
          void maintenance
            .then((scope) =>
              scope.autoName(
                this.backend.sessions,
                currentIndex(),
                owner.session
              )
            )
            .catch((error) => logger.warn("自动命名失败", error));
        return result;
      } finally {
        orchestrating = false;
      }
    };
    return {
      execute,
      orchestrate,
      flush,
      dispose,
      async drainMaintenance() {
        const ids = owner.snapshot.nodeIds;
        const tailId = ids[ids.length - 1] ?? owner.snapshot.assistantNodeId;
        await compaction.finish(tailId, signal);
        await Promise.allSettled(background);
      },
      async generateTopic() {
        const scope = await maintenance;
        const index = currentIndex();
        const result = await scope.generateTopicName(index, owner.session);
        publishIndex(index);
        return result;
      },
      waitForContextCompression: (
        sessionId: string,
        callerSignal: AbortSignal
      ) => this.maintenance.waitForContextCompression(sessionId, callerSignal),
      handleNodeError: response.handleNodeError,
    };
  }
  shutdown(reason?: "restart") {
    if (this.stopping) return this.stopping;
    for (const flush of this.scopes.values()) flush();
    return (this.stopping = (async () => {
      await this.backend.chatSessions.shutdown(reason);
      await Promise.all([...this.scopes.keys()].map((dispose) => dispose()));
    })());
  }
}
