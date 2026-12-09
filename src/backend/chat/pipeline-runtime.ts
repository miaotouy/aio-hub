// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type {
  ToolRuntimeRpc,
  ToolAgentReference,
} from "../../shared/runtime/tools";
import { randomUUID } from "node:crypto";
import { createBackendToolsClient } from "../../shared/runtime/tool-client";
import type { ChannelModelServices } from "../../llm-apis/execution/modelServices";
import type { LlmConfiguration } from "../../llm-apis/configuration/configurationRuntime";
import type { BackgroundContextServices } from "../../background-runtime/context/services";
import type { ContextRecallPort } from "../../background-runtime/host/context-recall";
import type { BackendServices } from "../services";
import type { PipelineContext } from "../../shared/chat/pipeline/types";
import { CONTEXT_ANCHORS } from "../../shared/chat/anchors";
import { stripLlmSecrets } from "../../utils/llm-secret/profiles";
import { ChatContextConfiguration } from "./context-configuration";
import { createContextAttachments } from "./context-attachments";
import { ChatContextDiagnostics } from "./context-diagnostics";
import { createBackendRecallScope } from "./recall";
import { ContextDependencyError } from "../../shared/chat/context-errors";
import { createContextProcessors } from "./pipeline/createContextProcessors";
import { executeContextPipeline } from "./pipeline/executeContextPipeline";
import { assertAssembledChatBudget } from "./pipeline/processors/token-limiter";
import { createPresetAttachmentResolver } from "../../shared/chat/pipeline/preset-attachments";
import { freezeDatetimeDisplay } from "./macro-engine/macros/datetime";
import { createModuleLogger } from "../logging";
import { toPipelineAttachment } from "../../shared/chat/pipeline-attachment";
import { projectAsyncTask } from "../../shared/runtime/async-task-projection";
import { ToolRuntimeError } from "../tools/types";
import { AsyncOperationOwner } from "../../utils/asyncOperationOwner";
import { waitForOwnerOperation } from "../../utils/waitForOwnerOperation";
import { resolveChatToolPlan } from "./execution/tool-plan";
import {
  captureSummaryMaterial,
  markSummaryTail,
} from "./execution/summary-material";
import type {
  SummaryAssemblyInput,
  SummaryAssemblyResult,
} from "./execution/compression-summary";
import type { PipelineAttachment } from "../../shared/chat/pipeline-attachment";
import { resolveEffectiveImageMaxDimension } from "../../shared/chat/image-dimensions";
import { CompressionContextCache } from "./execution/compression-context-cache";
const logger = createModuleLogger("backend/chat/pipeline");
export interface ChatPipelineScopeOptions {
  themeVariables?: Record<string, string>;
  agent: ToolAgentReference;
  profileId?: string;
  statistics?: boolean;
  signal?: AbortSignal;
}
/** Shared production assembly for previews and accepted chat turns. Flags stay on each caller's context. */
export class ChatPipelineRuntime {
  private compressionContexts = new CompressionContextCache();
  private diagnostics: ChatContextDiagnostics;
  private configuration: ChatContextConfiguration;
  private closing = false;
  private stopping?: Promise<void>;
  private lifetimes = new Set<AbortController>();
  private preparing = new Set<Promise<unknown>>();
  private scopes = new Set<() => Promise<void>>();
  constructor(
    root: string,
    private backend: BackendServices,
    private resources: BackgroundContextServices,
    private llm: Pick<LlmConfiguration, "load">,
    private recallHost?: ContextRecallPort,
    private models: () => ChannelModelServices | undefined = () => undefined
  ) {
    this.configuration = new ChatContextConfiguration(root);
    this.diagnostics = new ChatContextDiagnostics(root);
  }
  createScope(options: ChatPipelineScopeOptions) {
    if (this.closing)
      return Promise.reject(new Error("后台上下文服务正在退出，请稍后重试"));
    options = { ...options, agent: { ...options.agent } };
    const lifetime = new AbortController();
    this.lifetimes.add(lifetime);
    const signal = options.signal
      ? AbortSignal.any([options.signal, lifetime.signal])
      : lifetime.signal;
    const run = <T>(operation: () => T | Promise<T>) =>
      waitForOwnerOperation(operation, signal);
    const preparation = new AsyncOperationOwner(signal);
    const opening = (async () => {
      let macros:
        | Awaited<ReturnType<BackendServices["createAgentMacroScope"]>>
        | undefined;
      let scope:
        | Awaited<ReturnType<BackgroundContextServices["createScope"]>>
        | undefined;
      const recall = createBackendRecallScope({
        configuration: this.configuration,
        invoke: this.recallHost,
        models: this.models,
        signal,
      });
      try {
        await run(() => this.backend.initialize());
        await run(() => this.backend.pluginRuntime.contextReady(signal));
        const extensions = this.backend.pluginRuntime.contextProcessors();
        const pluginSettings =
          this.backend.pluginRuntime.chatSettingsCatalogue();
        macros = await preparation.run(() =>
          this.backend.createAgentMacroScope(
            options.agent,
            signal,
            options.themeVariables
          )
        );
        const [{ settings, pipeline }, saved, vcp] = await Promise.all([
          preparation.run(() =>
            this.configuration.load(
              signal,
              extensions.map(
                ({ execute: _execute, ...descriptor }) => descriptor
              ),
              pluginSettings
            )
          ),
          run(() => this.llm.load()),
          preparation.run(() =>
            this.configuration.read("vcp-connector/config.json", signal)
          ),
        ]);
        const profiles = stripLlmSecrets(saved.profiles);
        const profileId = options.profileId || macros.agent.profileId;
        const profile = profiles.find((profile) => profile.id === profileId);
        if (!profile)
          throw new ContextDependencyError(
            "使用的模型渠道已变化，请在智能体或消息中重新选择模型"
          );
        scope = await this.resources.createScope({
          models: profile.models,
          signal,
          slicing: settings.requestSettings.longImageSlicing,
          statistics: options.statistics,
          logger,
        });
        signal.throwIfAborted();
        const attachments = createContextAttachments(
          scope,
          settings,
          profiles,
          logger
        );
        const tokenPorts = {
          logger,
          getContextTokenCalculator: () => scope!.tokens,
        };
        const diagnostics = {
          logger,
          errorHandler: {
            handle(error: unknown) {
              logger.error("上下文处理失败", error);
            },
          },
        };
        const processors = createContextProcessors({
          sessionLoader: tokenPorts,
          regexProcessor: { logger },
          worldbookProcessor: { logger },
          variableProcessor: { logger },
          tokenLimiter: tokenPorts,
          messageFormatter: tokenPorts,
          injectionAssembler: {
            ...macros,
            logger,
            freezeDatetimeDisplay,
            resolvePresetAttachments: createPresetAttachmentResolver({
              logger,
            }),
          },
          recallProcessor: {
            resolvePlaceholderRetrieval: recall.resolvePlaceholderRetrieval,
          },
          vcpContextProcessor: {
            resolveContext: async (request, requestSignal) => {
              requestSignal?.throwIfAborted();
              const tools = createBackendToolsClient({
                call: <M extends keyof ToolRuntimeRpc>(
                  method: M,
                  payload: ToolRuntimeRpc[M]["params"]
                ) =>
                  this.backend.call(method, payload) as Promise<
                    ToolRuntimeRpc[M]["result"]
                  >,
              });
              const receipt = await tools.submit({
                operationId: `vcp-context-${randomUUID()}`,
                toolId: "vcp:AIOContextBridge",
                method: "ResolveContext",
                args: { ...request },
              });
              try {
                const task = await tools.waitForTask(receipt.id, {
                  signal: requestSignal,
                });
                if (task.status !== "completed")
                  throw new Error(task.error?.message ?? "VCP 记忆检索失败");
                return task.result;
              } finally {
                await tools.cancelAndDrain(receipt.id);
              }
            },
          },
          asyncTaskProcessor: {
            logger,
            resolveAsset: async (id) => {
              const asset = await run(() => attachments.getAssetById(id));
              return asset ? toPipelineAttachment(asset) : null;
            },
            getTasks: () => ({
              getTask: async (id) => {
                try {
                  return projectAsyncTask(
                    (await run(() => this.backend.tools.read(id))).snapshot
                  );
                } catch (cause) {
                  if (
                    cause instanceof ToolRuntimeError &&
                    cause.code === "TASK_NOT_FOUND"
                  )
                    return undefined;
                  throw cause;
                }
              },
            }),
          },
          transcriptionProcessor: {
            ...diagnostics,
            ...attachments,
            getTranscriptionManager: () => attachments.transcription,
          },
          assetResolver: {
            ...diagnostics,
            ...scope,
            getAttachmentBuffer: attachments.read,
            convertPdfToImages: scope.convertPdfToImages,
          },
        });
        processors.push(...extensions);
        const enabled = pipeline.enabledProcessorIds;
        processors.forEach((p) => {
          p.priority = (pipeline.orderedProcessorIds.indexOf(p.id) + 1) * 100;
        });
        const selectedProcessors = processors
          .filter((p) => enabled.includes(p.id))
          .sort((a, b) => a.priority - b.priority);
        let executing = false;
        const operations = new Set<Promise<unknown>>();
        const track = <T>(operation: Promise<T>): Promise<T> => {
          operations.add(operation);
          void operation.then(
            () => operations.delete(operation),
            () => operations.delete(operation)
          );
          return operation;
        };
        let draining: Promise<void> | undefined;
        const dispose = (): Promise<void> => {
          if (draining) return draining;
          lifetime.abort(new DOMException("上下文作用域已释放", "AbortError"));
          draining = Promise.allSettled([
            ...operations,
            scope!.dispose(),
            macros!.dispose(),
            recall.dispose(),
          ]).then(() => {
            this.scopes.delete(dispose);
            this.lifetimes.delete(lifetime);
          });
          return draining;
        };
        this.scopes.add(dispose);
        return {
          ...scope,
          signal,
          attachments,
          tokenPorts,
          processorIds: selectedProcessors.map((p) => p.id),
          settings,
          profiles,
          profile,
          agent: macros.agent,
          userProfile: macros.userProfile,
          macros,
          rememberCompressionContext: this.compressionContexts.remember.bind(
            this.compressionContexts
          ),
          getCompressionContext: (input: SummaryAssemblyInput) =>
            profile.type === "virtual"
              ? undefined
              : this.compressionContexts.read(input, macros!.agent.id),
          vcpWsUrl: typeof vcp?.wsUrl === "string" ? vcp.wsUrl : undefined,
          loadWorldbooks: (ids: string[]) =>
            track(this.configuration.worldbooks([...ids], signal)),
          countCompressionInput: async (
            binding: SummaryAssemblyInput["binding"],
            inputs: { text: string; attachments?: PipelineAttachment[] }[],
            parameters: SummaryAssemblyInput["parameters"],
            requestSignal: AbortSignal
          ) => {
            const target = profiles.find(
              (entry) => entry.id === binding.profileId
            );
            const model = target?.models.find(
              (entry) => entry.id === binding.modelId
            );
            if (!model || target?.enabled === false)
              throw new ContextDependencyError(
                "摘要使用的渠道或模型已变化，请重新选择"
              );
            const resources = await this.resources.createScope({
              models: [model],
              signal: requestSignal,
              logger,
            });
            try {
              const maxImageDimension = resolveEffectiveImageMaxDimension(
                model.capabilities,
                parameters?.imageCompression
              );
              const counts = await Promise.all(
                inputs.map((input) =>
                  resources.tokens.calculateMessageTokens(
                    input.text,
                    binding.modelId,
                    input.attachments,
                    { maxImageDimension }
                  )
                )
              );
              return counts.reduce((sum, count) => sum + count.count, 0);
            } finally {
              await resources.dispose();
            }
          },
          assembleCompression: async (
            input: SummaryAssemblyInput
          ): Promise<SummaryAssemblyResult> => {
            const summary = await this.createScope({
              agent: options.agent,
              profileId: input.binding.profileId,
              signal: input.signal,
            });
            try {
              const model = summary.profile.models.find(
                (model) => model.id === input.binding.modelId
              );
              if (!model || summary.profile.enabled === false)
                throw new ContextDependencyError(
                  "摘要使用的渠道或模型已变化，请重新选择"
                );
              const agentConfig = {
                ...macros!.agent,
                profileId: summary.profile.id,
                modelId: model.id,
                parameters: input.parameters ?? macros!.agent.parameters,
              };
              const plan = resolveChatToolPlan({
                profile: summary.profile,
                profiles: summary.profiles,
                modelId: model.id,
                config: agentConfig.toolCallConfig,
                compression: agentConfig.parameters?.contextCompression,
                vcpWsUrl: summary.vcpWsUrl,
                discover: summary.macros.getToolDefinitions,
              });
              const selected = new Set(input.selected.map((node) => node.id));
              const sharedData = new Map<string, any>([
                ["model", model],
                ["profile", summary.profile],
                ["anchorDefinitions", structuredClone(CONTEXT_ANCHORS)],
                ["compressionSelectedIds", selected],
                [
                  "contextPreviewTargetNodeId",
                  input.selected[input.selected.length - 1]?.id,
                ],
                [
                  "requestBudget",
                  {
                    requiredHistoryIds: selected,
                    nativeDeclarations: plan.native?.declarations,
                  },
                ],
              ]);
              const worldbooks = [
                ...new Set([
                  ...(summary.settings.worldbookIds ?? []),
                  ...(summary.userProfile?.worldbookIds ?? []),
                  ...(agentConfig.worldbookIds ?? []),
                ]),
              ];
              if (worldbooks.length)
                sharedData.set(
                  "loadedWorldbooks",
                  await summary.loadWorldbooks(worldbooks)
                );
              const context: PipelineContext = {
                purpose: "compression",
                signal: input.signal,
                messages: [],
                index: structuredClone(input.index),
                detail: structuredClone(input.detail),
                agentConfig,
                userProfile: summary.userProfile,
                settings: summary.settings,
                capabilities: model.capabilities,
                isVcpTextChannel: plan.isVcpTextChannel,
                toolDelivery: plan.delivery,
                nativeToolTurn: plan.native && {
                  target: {
                    adapterId: plan.native.adapterId,
                    ...input.binding,
                  },
                },
                timestamp: Date.now(),
                sharedData,
                logs: [],
              };
              await summary.execute(context);
              markSummaryTail(context.messages);
              const messages = captureSummaryMaterial(
                context.messages,
                selected,
                true
              );
              if (!messages)
                throw new ContextDependencyError(
                  "摘要材料的来源已变化，请重新发起压缩"
                );
              return {
                messages,
                nativeTools: plan.native,
                isVcpTextChannel: plan.isVcpTextChannel,
              };
            } finally {
              await summary.dispose();
            }
          },
          execute: (context: PipelineContext): Promise<void> => {
            signal.throwIfAborted();
            context.signal?.throwIfAborted();
            if (executing)
              return Promise.reject(
                new Error("当前上下文仍在组装，请等待完成后重试")
              );
            if (
              context.agentConfig.id !== macros!.agent.id ||
              context.agentConfig.profileId !== profile.id
            )
              return Promise.reject(
                new ContextDependencyError(
                  "上下文与当前执行绑定已变化，请重新发起请求"
                )
              );
            executing = true;
            const working = {
              ...context,
              signal: context.signal
                ? AbortSignal.any([signal, context.signal])
                : signal,
            };
            const logStart = working.logs.length;
            return track(
              (async () => {
                try {
                  await executeContextPipeline(working, selectedProcessors, {
                    logger,
                    reportProcessorError: async (error, processor) => {
                      logger.error("上下文处理器执行失败", {
                        id: processor.id,
                        error,
                      });
                      this.diagnostics.record(
                        working,
                        working.logs[working.logs.length - 1],
                        error
                      );
                    },
                  });
                  if (working.purpose === "compression") {
                    markSummaryTail(working.messages);
                    const selected = working.sharedData.get(
                      "compressionSelectedIds"
                    ) as Set<string>;
                    const messages = captureSummaryMaterial(
                      working.messages,
                      selected,
                      true
                    );
                    if (!messages)
                      throw new ContextDependencyError(
                        "摘要材料的来源已变化，请重新发起压缩"
                      );
                    working.messages = messages;
                  }
                  await assertAssembledChatBudget(working, scope!.tokens);
                } finally {
                  for (const entry of working.logs.slice(logStart)) {
                    if (
                      entry.processorId === "asset-resolver" &&
                      entry.level !== "error"
                    )
                      this.diagnostics.record(working, entry);
                  }
                  context.messages = working.messages;
                  context.logs = working.logs;
                  executing = false;
                }
              })()
            );
          },
          dispose,
        };
      } catch (error) {
        lifetime.abort();
        await preparation.dispose();
        await Promise.allSettled([
          scope?.dispose(),
          macros?.dispose(),
          recall.dispose(),
        ]);
        this.lifetimes.delete(lifetime);
        throw error;
      }
    })();
    this.preparing.add(opening);
    void opening.then(
      () => this.preparing.delete(opening),
      () => this.preparing.delete(opening)
    );
    return opening;
  }
  shutdown(): Promise<void> {
    if (this.stopping) return this.stopping;
    this.closing = true;
    this.compressionContexts.clear();
    for (const lifetime of this.lifetimes)
      lifetime.abort(new DOMException("后台上下文服务已退出", "AbortError"));
    return (this.stopping = (async () => {
      await Promise.allSettled(this.preparing);
      await Promise.allSettled([...this.scopes].map((dispose) => dispose()));
    })());
  }
}

export type ChatPipelineScope = Awaited<
  ReturnType<ChatPipelineRuntime["createScope"]>
>;
