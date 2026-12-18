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

import { imageParamProtocol } from "../adapters/openai/image-params";
import { omitNativeToolParameters } from "../tool-parameters";
import { isVcpRequestChannel } from "../../shared/chat/channel-tool-handling";
import { prepareResultContract } from "../text-result";
import type { KeyFailureOptions } from "../configuration/keyProtocol";
import { waitForKeyOperation } from "../configuration/keyOperation";
import { getEmbeddingInput } from "../embedding-input";
import { getTranscriptionInput } from "../transcription-input";
import type {
  LlmMessageContent,
  LlmRequestOptions,
  LlmResponse,
  MediaGenerationOptions,
} from "../types";
import { isAbortError, isTimeoutError } from "../errors";
import {
  resolveModelExecution,
  listAdaptersForOperation,
  decorateLlmError,
  type ChannelCandidateResolution,
  type LlmOperation,
} from "@aiohub/llm-core";
import {
  getModelFamily,
  filterParametersByCapabilities,
} from "../request-builder";
import { buildDecodedToolDiagnostics } from "../tool-diagnostics";
import { getKeyHealthActionForError } from "../key-health-policy";
import type { LlmProfile } from "../../types/llm-profiles";
import type { LlmAdapter } from "../adapters/types";
import type {
  InspectorContextMetadata,
  InspectorToolDiagnostics,
} from "../../tools/llm-inspector/types/hooks";
import {
  getRequestOperation,
  sendChannelRequest,
} from "./channelRequestExecutor";
import {
  getContinuationThinkingOptions,
  prepareContinuationMessages,
} from "../continuation";

import type { AttemptTiming, CallObservation } from "./callObservation";
import {
  checkModelRequest,
  ModelRequestCheckError,
  type BeforeModelRequest,
} from "./modelRequestCheck";

export interface ModelRequestPorts {
  beforeModelRequest?: BeforeModelRequest;
  onChannelExecution?: (
    execution: import("@aiohub/llm-core").ChannelExecution
  ) => void;
  getProfiles(): LlmProfile[];
  resolveChannelCandidates?(input: {
    profile: LlmProfile;
    modelId: string;
    operation: LlmOperation;
    profiles: readonly LlmProfile[];
    requiredCapabilities?: readonly string[];
    allowDisabledProfile?: boolean;
  }): Promise<ChannelCandidateResolution>;
  getVcpWsUrl(): string;
  keys: {
    pickKey(
      profile: LlmProfile,
      sessionId?: string
    ): string | undefined | Promise<string | undefined>;
    reportSuccess(profileId: string, key: string): void | Promise<void>;
    reportFailure(
      profileId: string,
      key: string,
      error: unknown,
      options?: KeyFailureOptions
    ): void | Promise<void>;
  };
  adapters: Record<string, LlmAdapter | undefined>;
  inspector: {
    shouldCaptureInternal(): boolean;
    setContext(id: string, context: InspectorContextMetadata): void;
    getContext(id: string): InspectorContextMetadata | undefined;
    deleteContext(id: string): void;
  };
  makeToolDiagnostics(
    value: InspectorToolDiagnostics
  ): InspectorToolDiagnostics;
  interruptFetch(
    url: string,
    options: RequestInit & {
      forceProxy?: boolean;
      relaxIdCerts?: boolean;
      http1Only?: boolean;
      networkStrategy?: "auto" | "native" | "proxy";
    },
    timeout?: number
  ): Promise<Response>;
  logger: {
    debug(message: string, ...details: unknown[]): void;
    info(message: string, ...details: unknown[]): void;
    warn(message: string, ...details: unknown[]): void;
  };
  errors: {
    error(
      error: unknown,
      message: string,
      options?: { context?: Record<string, unknown>; showToUser?: boolean }
    ): unknown;
    warn(
      error: unknown,
      message: string,
      options?: { context?: Record<string, unknown>; showToUser?: boolean }
    ): unknown;
  };
}

/** The same physical routing, key policy, capture and continuation middleware for each execution host. */
export function createModelRequestExecutor(ports: ModelRequestPorts) {
  const getProfileById = (id: string) =>
    ports.getProfiles().find((profile) => profile.id === id);
  const { pickKey, reportSuccess, reportFailure } = ports.keys;
  const {
    adapters,
    logger,
    errors: errorHandler,
    inspector: inspectorHookRegistry,
    interruptFetch: fetchWithTimeout,
  } = ports;
  /**
   * 获取指定配置的网络策略
   */
  const getNetworkStrategy = (profileId: string) => {
    const profile = getProfileById(profileId);
    return profile?.networkStrategy || "auto";
  };

  /**
   * 发送 LLM 请求
   */
  const sendPhysicalRequest = async (
    options: LlmRequestOptions | MediaGenerationOptions,
    profiles: readonly LlmProfile[],
    timing?: AttemptTiming,
    sessionId?: string
  ): Promise<LlmResponse> => {
    options.signal?.throwIfAborted();
    const getProfileById = (id: string) =>
      profiles.find((profile) => profile.id === id);
    const affinitySessionId = options.apiKey ? undefined : sessionId;
    let selectedApiKey: string | undefined;
    let requestDispatched = false;
    let dispatchedTarget:
      | {
          baseUrl: string;
          forceProxy?: boolean;
          relaxIdCerts?: boolean;
          http1Only?: boolean;
          networkStrategy?: "auto" | "native" | "proxy";
        }
      | undefined;
    const markDispatched = (
      profile: LlmProfile,
      network: LlmRequestOptions | MediaGenerationOptions
    ) => {
      requestDispatched = true;
      timing?.start(network);
      dispatchedTarget = {
        baseUrl: profile.baseUrl,
        forceProxy: network.forceProxy,
        relaxIdCerts: network.relaxIdCerts ?? profile.relaxIdCerts,
        http1Only: network.http1Only ?? profile.http1Only,
        networkStrategy: network.networkStrategy ?? profile.networkStrategy,
      };
    };
    let capture:
      ReturnType<NonNullable<LlmRequestOptions["requestCapture"]>> | undefined;

    // 自动包装 prompt 为 messages（仅对非媒体生成请求）
    // 如果是媒体生成请求（带有 prompt 且目标模型有生成能力），我们保持 prompt 独立以便适配器处理
    const isMediaRequest = !!(
      (options as MediaGenerationOptions).prompt &&
      ((options as any).inputAttachments ||
        (options as any).mask ||
        (options as any).attachments)
    );

    if (
      (options as MediaGenerationOptions).prompt &&
      !options.messages &&
      !isMediaRequest
    ) {
      options.messages = [
        { role: "user", content: (options as MediaGenerationOptions).prompt! },
      ];
    }

    // 优先复用调用方已生成的 requestId（可能用于主动停止），否则生成新的
    if (!options.requestId) {
      options.requestId =
        typeof crypto !== "undefined" && "randomUUID" in crypto
          ? crypto.randomUUID()
          : `req-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    }

    // 为抛出的错误补充渠道与模型上下文，便于定位失败来源
    const contextProfile = getProfileById(options.profileId);
    const contextModel = contextProfile?.models.find(
      (m) => m.id === options.modelId
    );
    const errorContext = {
      profileName: contextProfile?.name,
      modelName: contextModel?.name || options.modelId,
    };

    // ============ LLM Inspector 上下文透传（B3）============
    // 自动补全 requestId（若调用方未传），并合并 inspectorContext 后写入
    // hookRegistry 的 contextStore，供 fetchWithTimeout 通过 X-Request-ID
    // header 反查。开关 OFF 时跳过整个写入流程，零开销。
    // 注意：requestId 必须在调用 adapter 之前确定，因为 buildOpenAiHeaders
    // 等会把它放入 X-Request-ID header。
    const captureInspector = inspectorHookRegistry.shouldCaptureInternal();
    let inspectorRequestId: string | undefined;
    if (captureInspector) {
      inspectorRequestId = options.requestId;

      // 合并：调用方传的 inspectorContext（toolName/sessionId/purpose 等）
      // + 运行时自动补的 profileId/modelId/requestId
      const mergedContext: InspectorContextMetadata = {
        ...(options.inspectorContext || {}),
        profileId: options.profileId,
        modelId: options.modelId,
        requestId: options.requestId,
      };
      inspectorHookRegistry.setContext(inspectorRequestId, mergedContext);
    }

    try {
      logger.info("发送 LLM 请求", {
        profileId: options.profileId,
        modelId: options.modelId,
        messageCount: options.messages?.length || 0,
      });

      // 获取配置
      const profile: LlmProfile | undefined = getProfileById(options.profileId);
      if (!profile) {
        const error = new Error(`未找到配置 ID: ${options.profileId}`);
        errorHandler.error(error, "配置不存在", {
          context: { profileId: options.profileId },
        });
        throw error;
      }
      // 检查配置是否启用。设置页测试请求允许绕过，便于验证未启用渠道。
      if (!profile.enabled && !options.allowDisabledProfile) {
        const error = new Error(`配置 "${profile.name}" 未启用`);
        errorHandler.error(error, "配置未启用", {
          context: {
            profileId: options.profileId,
            profileName: profile.name,
          },
        });
        throw error;
      }

      // 验证模型
      const model = profile.models.find((m) => m.id === options.modelId);
      if (!model) {
        const error = new Error(`未找到模型 ID: ${options.modelId}`);
        errorHandler.error(error, "模型不存在", {
          context: {
            profileId: options.profileId,
            modelId: options.modelId,
            availableModels: profile.models.map((m) => m.id),
          },
        });
        throw error;
      }

      logger.debug("开始调用 API", {
        providerType: profile.type,
        modelId: options.modelId,
      });

      const embeddingInput =
        options.embeddingInput !== undefined
          ? getEmbeddingInput(options)
          : undefined;

      // 获取 API Key：优先使用 options 中显式指定的，否则调用 pickKey
      selectedApiKey =
        options.apiKey ||
        (await waitForKeyOperation(
          () => pickKey(profile, affinitySessionId),
          options.signal
        ));

      options.signal?.throwIfAborted();

      // 构造临时 Profile 对象，注入选中的 Key
      // 如果没有获取到 Key（例如 Profile 没配置 Key），则保持原样，让下游报错
      const keyProfile: LlmProfile = {
        ...profile,
        // 覆盖 apiKeys 为选中的单个 Key，确保下游 Provider 只看到这一个
        apiKeys: selectedApiKey ? [selectedApiKey] : profile.apiKeys || [],
      };

      // 补全请求检查：如果不是特种请求，且不是媒体生成请求，必须有 messages
      const isMediaGeneration =
        model.capabilities?.imageGeneration ||
        model.capabilities?.videoGeneration ||
        model.capabilities?.audioGeneration ||
        model.capabilities?.musicGeneration;

      if (
        !options.messages &&
        !isMediaGeneration &&
        options.embeddingInput === undefined &&
        options.rerankQuery === undefined &&
        options.transcriptionInput === undefined &&
        options.decisionInput === undefined &&
        options.musicAction === undefined
      ) {
        throw new Error("聊天请求缺少 messages 参数");
      }

      // 自动检测 local-file:// 协议，如果发现则强制设置 hasLocalFile
      // 这是为了兼容那些没有显式设置 hasLocalFile 但内容中包含本地文件的场景
      if (!options.hasLocalFile) {
        const hasLocalFileProtocol = (content: any): boolean => {
          if (typeof content === "string") {
            return content.includes("local-file://");
          }
          if (Array.isArray(content)) {
            return content.some((item) => hasLocalFileProtocol(item));
          }
          if (content && typeof content === "object") {
            return Object.values(content).some((val) =>
              hasLocalFileProtocol(val)
            );
          }
          return false;
        };
        if (options.messages?.some((m) => hasLocalFileProtocol(m.content))) {
          options.hasLocalFile = true;
          logger.debug("自动检测到本地文件协议，已开启 Rust 代理模式");
        }
      }
      // 检查是否为强制对话模式 (例如在媒体生成中心中，用户选择了“对话迭代”模式)
      // 或者模型能力中显式指定了偏好 Chat 接口 (如原生多模态生图模型)
      const forceChatMode =
        (options as any)._forceChatMode === true ||
        !!(options.textResult || options.jsonResult) ||
        model.capabilities?.preferChat === true;
      const operation = getRequestOperation(options, profile);
      const execution = resolveModelExecution({
        profile: keyProfile,
        model,
        operation,
      });
      const effectiveProfile = execution.effectiveProfile;

      if (inspectorRequestId) {
        inspectorHookRegistry.setContext(inspectorRequestId, {
          ...inspectorHookRegistry.getContext(inspectorRequestId),
          channelType: profile.type,
          effectiveAdapterId: execution.adapterId,
          executionOperation: operation,
          routeSource: execution.routeSource,
        });
      }

      // A logical image request may select a chat-style physical member. Build
      // its multimodal message here, after routing, without changing fallback.
      const media = options as MediaGenerationOptions;
      if (
        media.mediaOperation === "image" &&
        operation === "chat" &&
        effectiveProfile.type !== "openai-responses" &&
        !options.messages?.length &&
        media.prompt
      ) {
        const content: LlmMessageContent[] = [
          { type: "text", text: media.prompt },
        ];
        for (const attachment of media.inputAttachments ?? []) {
          if (attachment.type !== "image") continue;
          if (attachment.b64)
            content.push({ type: "image", imageBase64: attachment.b64 });
          else if (attachment.url)
            content.push({ type: "image", imageBase64: attachment.url });
          else
            throw new Error(
              "当前对话式生图渠道需要可发送的参考图内容，请重新选择图片"
            );
        }
        options = {
          ...media,
          messages: [
            {
              role: "user",
              content: content.length > 1 ? content : media.prompt,
            },
          ],
          inputAttachments: undefined,
        } as MediaGenerationOptions;
      }

      // 根据 Provider 和 Model 能力智能过滤参数
      // 使用 any 避开 LlmRequestOptions 和 MediaGenerationOptions 之间 responseFormat 的类型冲突
      let filteredOptions = filterParametersByCapabilities(
        options,
        effectiveProfile,
        model
      ) as any;
      filteredOptions.vcpRequest = isVcpRequestChannel(
        keyProfile,
        ports.getVcpWsUrl()
      );

      // 确保 signal 被透传，filterParametersByCapabilities 可能会漏掉它
      if (options.signal) {
        filteredOptions.signal = options.signal;
      }

      // 确保 requestId 被透传，filterParametersByCapabilities 可能会漏掉它
      if (options.requestId) {
        filteredOptions.requestId = options.requestId;
      }

      try {
        capture = options.requestCapture?.({
          actualProfileId: options.profileId,
          actualModelId: options.modelId,
          providerType: effectiveProfile.type,
          adapterId: execution.adapterId,
          channelType: profile.type,
          executionOperation: operation,
          routeSource: execution.routeSource,
        });
      } catch (error) {
        logger.warn("请求诊断初始化失败", error);
      }
      const notifyCapture = (callback: (() => void) | undefined) => {
        try {
          callback?.();
        } catch (error) {
          logger.warn("请求诊断回调失败", error);
        }
      };
      const combinedObserver:
        import("@aiohub/llm-core").TransportObserver | undefined = capture
        ? {
            onOutput: (kind) => options.transportObserver?.onOutput?.(kind),
            onUsage: (event) => {
              options.transportObserver?.onUsage?.(event);
              notifyCapture(() => capture?.observer.onUsage?.(event));
            },
            onRequest: (event) => {
              options.transportObserver?.onRequest?.(event);
              notifyCapture(() => capture?.observer.onRequest?.(event));
            },
            onResponseStart: (event) => {
              options.transportObserver?.onResponseStart?.(event);
              notifyCapture(() => capture?.observer.onResponseStart?.(event));
            },
            onResponseChunk: (event) => {
              options.transportObserver?.onResponseChunk?.(event);
              notifyCapture(() => capture?.observer.onResponseChunk?.(event));
            },
            onError: (event) => {
              options.transportObserver?.onError?.(event);
              notifyCapture(() => capture?.observer.onError?.(event));
            },
          }
        : options.transportObserver;
      filteredOptions.transportObserver = combinedObserver;
      if (options.musicAction !== undefined) {
        if (effectiveProfile.type !== "minimax-music")
          throw new Error("翻唱预处理需要选择 MiniMax Music 模型");
        filteredOptions.musicAction = options.musicAction;
      }
      if (operation === "rerank") {
        filteredOptions.rerankQuery = options.rerankQuery;
        filteredOptions.rerankDocuments = options.rerankDocuments;
        if (options.rerankTopN !== undefined)
          filteredOptions.rerankTopN = options.rerankTopN;
      }
      if (operation === "decision")
        filteredOptions.decisionInput = options.decisionInput;
      if (operation === "transcription")
        filteredOptions.transcriptionInput = options.transcriptionInput;
      filteredOptions.onPartialImage = options.onPartialImage;

      // 透传异步媒体任务进度回调，filterParametersByCapabilities 不会复制函数字段
      if (options.onMediaProgress) {
        filteredOptions.onMediaProgress = options.onMediaProgress;
      }

      // 合并模型的自定义参数
      // customParameters 的优先级低于用户在 options 中明确设置的参数
      if (model.customParameters) {
        filteredOptions = {
          ...model.customParameters,
          ...filteredOptions,
        };
      }

      filteredOptions.hostedVcpCalls = options.hostedVcpCalls;
      if (options.omitNativeToolParameters)
        filteredOptions = omitNativeToolParameters(filteredOptions);

      if (options.managedNativeTools) {
        if (
          execution.adapterId !== options.managedNativeTools ||
          (options.tools?.length && filteredOptions.tools !== options.tools)
        )
          throw new Error(
            "当前模型渠道无法发送原生工具。请检查渠道设置后重试。"
          );
        filteredOptions.managedNativeTools = options.managedNativeTools;
        filteredOptions.tools = options.tools;
        filteredOptions.toolChoice = options.disableManagedToolCalls
          ? "none"
          : undefined;
        filteredOptions.parallelToolCalls = undefined;
      }

      // 注入渠道的代理行为配置
      // 强制同步网络控制字段，确保适配器和 fetchWithTimeout 能接收到这些标志
      filteredOptions.hasLocalFile = options.hasLocalFile;
      filteredOptions.forceProxy = options.forceProxy;
      filteredOptions.relaxIdCerts = options.relaxIdCerts;
      filteredOptions.http1Only = options.http1Only;

      if (profile.networkStrategy !== undefined) {
        filteredOptions.networkStrategy = profile.networkStrategy;

        // 如果强制原生，则绝对不开启后端代理负载模式
        if (profile.networkStrategy === "native") {
          options.hasLocalFile = false;
          filteredOptions.hasLocalFile = false;
        }
      }
      if (profile.relaxIdCerts !== undefined) {
        filteredOptions.relaxIdCerts = profile.relaxIdCerts;
      }
      if (profile.http1Only !== undefined) {
        filteredOptions.http1Only = profile.http1Only;
      }

      // 自动开启代理：如果是本地地址或 IP 地址，强制走 Rust 代理以绕过前端 Capabilities 限制
      const isLocalOrIp = (url: string): boolean => {
        const lowerUrl = url.toLowerCase();
        return (
          lowerUrl.includes("localhost") ||
          lowerUrl.includes("127.0.0.1") ||
          // 匹配 IPv4 正则
          /\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}/.test(url)
        );
      };

      if (profile.baseUrl && isLocalOrIp(profile.baseUrl)) {
        filteredOptions.forceProxy = true;
        logger.debug("检测到本地或 IP 地址，已强制开启 Rust 代理模式");
      }

      logger.debug("参数过滤完成", {
        originalParams: Object.keys(options).length,
        filteredParams: Object.keys(filteredOptions).length,
      });

      // A1：先记录能力过滤后的工具意图；底层 fetch 会再以最终 JSON 请求体覆写为准。
      if (inspectorRequestId) {
        const inspectorContext =
          inspectorHookRegistry.getContext(inspectorRequestId);
        if (inspectorContext) {
          const requestedToolCount = Array.isArray(filteredOptions.tools)
            ? filteredOptions.tools.length
            : 0;
          inspectorContext.toolDiagnostics = ports.makeToolDiagnostics({
            adapterId: execution.adapterId,
            requestToolCount: requestedToolCount,
            hasNativeTools: requestedToolCount > 0,
          });
        }
      }

      // 根据提供商类型调用对应的适配器
      const adapter = adapters[effectiveProfile.type];
      if (!adapter) {
        const error = new Error(`不支持的提供商类型: ${effectiveProfile.type}`);
        errorHandler.error(error, "不支持的提供商类型", {
          context: { providerType: effectiveProfile.type },
        });
        throw error;
      }

      if (media.providerParams) {
        const protocol =
          operation === "image" &&
          imageParamProtocol(execution.adapterId, effectiveProfile, model.id);
        if (!protocol)
          throw new ModelRequestCheckError(
            `${effectiveProfile.name} / ${model.id} 无法发送图片扩展参数，请改用该模型的常规参数`
          );
        if (protocol === "openai-responses" && (media.n ?? 1) !== 1)
          throw new ModelRequestCheckError(
            "params.n：Responses 图片工具每次只接受一张图片"
          );
      }
      if (ports.beforeModelRequest)
        await checkModelRequest(
          ports.beforeModelRequest,
          effectiveProfile,
          model.id,
          options.signal
        );
      options.signal?.throwIfAborted();
      // 根据模型能力分发请求
      let response: LlmResponse;

      logger.debug("准备分发请求", {
        targetModelId: filteredOptions.modelId,
        channelType: profile.type,
        effectiveAdapterId: execution.adapterId,
        routeSource: execution.routeSource,
        adapterProfileType: effectiveProfile.type,
        operation,
        isMediaGeneration,
        hasPrompt: !!(filteredOptions as any).prompt,
      });

      if (operation === "embedding") {
        if (
          !adapter.embedding ||
          embeddingInput === undefined ||
          !listAdaptersForOperation("embedding").includes(execution.adapterId)
        )
          throw new Error("该模型尚未配置向量协议，请检查模型路由");
        markDispatched(effectiveProfile, filteredOptions);
        const result = await adapter.embedding(effectiveProfile, {
          modelId: options.modelId,
          input: embeddingInput,
          requestId: options.requestId,
          timeout: options.timeout,
          signal: options.signal,
          transportObserver: combinedObserver,
          forceProxy: filteredOptions.forceProxy,
          relaxIdCerts: filteredOptions.relaxIdCerts,
          http1Only: filteredOptions.http1Only,
        });
        response = {
          content: `[Embedding] 已成功生成向量，维度: ${result.data?.[0]?.embedding?.length || "未知"}`,
          providerUsage: result.providerUsage,
          usage: {
            promptTokens: result.usage.promptTokens,
            completionTokens: 0,
            totalTokens: result.usage.totalTokens,
          },
        };
      } else if (operation === "transcription") {
        if (
          !model.capabilities?.asr ||
          !adapter.transcribe ||
          !listAdaptersForOperation("transcription").includes(
            execution.adapterId
          )
        )
          throw new Error("该模型尚未配置语音转写协议，请检查模型能力与路由");
        const input = getTranscriptionInput(filteredOptions);
        markDispatched(effectiveProfile, filteredOptions);
        const transcription = await adapter.transcribe(effectiveProfile, {
          ...filteredOptions,
          ...input,
          modelId: options.modelId,
        });
        response = { content: transcription.text, transcription };
      } else if (operation === "decision") {
        if (
          !adapter.decision ||
          !listAdaptersForOperation("decision").includes(execution.adapterId)
        )
          throw new Error("该模型尚未配置结构化决策协议，请检查模型路由");
        markDispatched(effectiveProfile, filteredOptions);
        response = await adapter.decision(effectiveProfile, filteredOptions);
      } else if (operation === "rerank") {
        if (
          !adapter.rerank ||
          !listAdaptersForOperation("rerank").includes(execution.adapterId)
        )
          throw new Error("该模型尚未配置重排协议，请检查模型路由");
        markDispatched(effectiveProfile, filteredOptions);
        response = await adapter.rerank(effectiveProfile, filteredOptions);
      } else if (options.musicAction !== undefined) {
        if (!adapter.audio) throw new Error("当前渠道不支持翻唱预处理");
        markDispatched(effectiveProfile, filteredOptions);
        response = await adapter.audio(
          effectiveProfile,
          filteredOptions as MediaGenerationOptions
        );
      } else if (
        (options as MediaGenerationOptions).mediaOperation &&
        operation !== "chat"
      ) {
        const handler =
          operation === "video"
            ? adapter.video
            : operation === "image"
              ? adapter.image
              : adapter.audio;
        if (
          !handler ||
          !listAdaptersForOperation(operation).includes(execution.adapterId)
        )
          throw new Error("所选渠道无法按指定类型生成媒体，请检查模型路由");
        markDispatched(effectiveProfile, filteredOptions);
        response = await handler(
          effectiveProfile,
          filteredOptions as MediaGenerationOptions
        );
      } else if (
        !forceChatMode &&
        model.capabilities?.videoGeneration &&
        adapter.video
      ) {
        markDispatched(effectiveProfile, filteredOptions);
        response = await adapter.video(
          effectiveProfile,
          filteredOptions as MediaGenerationOptions
        );
      } else if (
        !forceChatMode &&
        model.capabilities?.imageGeneration &&
        adapter.image
      ) {
        markDispatched(effectiveProfile, filteredOptions);
        response = await adapter.image(
          effectiveProfile,
          filteredOptions as MediaGenerationOptions
        );
      } else if (
        !forceChatMode &&
        (model.capabilities?.audioGeneration ||
          model.capabilities?.musicGeneration) &&
        adapter.audio
      ) {
        markDispatched(effectiveProfile, filteredOptions);
        response = await adapter.audio(
          effectiveProfile,
          filteredOptions as MediaGenerationOptions
        );
      } else {
        Object.assign(
          filteredOptions,
          getContinuationThinkingOptions(
            { ...filteredOptions, continuation: options.continuation },
            effectiveProfile.type === "deepseek" ||
              getModelFamily(
                options.modelId,
                model.provider ?? effectiveProfile.type,
                model
              ) === "deepseek"
          )
        );
        filteredOptions.messages = prepareContinuationMessages(
          filteredOptions.messages,
          effectiveProfile,
          model,
          options.continuation
        );
        markDispatched(effectiveProfile, filteredOptions);
        const textResult =
          options.textResult || options.jsonResult
            ? prepareResultContract(
                {
                  ...filteredOptions,
                  textResult: options.textResult,
                  jsonResult: options.jsonResult,
                },
                effectiveProfile,
                model
              )
            : undefined;
        response = await adapter.chat(
          effectiveProfile,
          textResult?.request ?? (filteredOptions as LlmRequestOptions)
        );
        if (textResult) response = textResult.complete(response);
      }

      timing?.end();
      options.signal?.throwIfAborted();
      if (inspectorRequestId) {
        const toolDiagnostics =
          inspectorHookRegistry.getContext(inspectorRequestId)?.toolDiagnostics;
        if (toolDiagnostics) {
          Object.assign(toolDiagnostics, buildDecodedToolDiagnostics(response));
        }
      }

      logger.info("LLM 请求成功", {
        profileId: options.profileId,
        modelId: options.modelId,
        contentLength: response.content.length,
        usage: response.usage,
      });

      // 报告成功，重置错误状态
      if (selectedApiKey) {
        await waitForKeyOperation(
          () => reportSuccess(options.profileId, selectedApiKey!),
          options.signal
        );
        options.signal?.throwIfAborted();
      }

      try {
        capture?.complete(response);
      } catch (error) {
        logger.warn("请求诊断收尾失败", error);
      }
      return response;
    } catch (caught) {
      // An adapter may surface a broken socket as AbortError. Only the caller's
      // signal authorizes sending an interrupt to the upstream VCP request.
      const stopped = options.signal?.aborted === true;
      const error =
        stopped && options.signal?.reason instanceof Error
          ? options.signal.reason
          : requestDispatched &&
              !stopped &&
              !isTimeoutError(caught) &&
              !(
                caught &&
                typeof caught === "object" &&
                ("status" in caught || "statusCode" in caught)
              ) &&
              isAbortError(caught)
            ? Object.assign(new Error("模型响应连接中断"), {
                cause: caught,
                code: "STREAM_INTERRUPTED",
              })
            : caught;
      if (requestDispatched) timing?.end();
      try {
        capture?.error(error);
      } catch (captureError) {
        logger.warn("请求诊断收尾失败", captureError);
      }
      const suppressErrorLog = options.suppressErrorLog === true;

      // 所有非静默失败先统一分类。与 Key 无关的错误只记录最近状态，
      // 主动取消完全忽略；是否自动熔断最终仍由 Key 管理器总开关决定。
      if (
        selectedApiKey &&
        !suppressErrorLog &&
        !(error instanceof ModelRequestCheckError)
      ) {
        const keyHealthAction = getKeyHealthActionForError(
          error,
          options.signal
        );
        switch (keyHealthAction) {
          case "authentication-failure":
            await reportFailure(options.profileId, selectedApiKey, error, {
              forceBroken: true,
              rotateSessionId: affinitySessionId,
            });
            break;
          case "rate-limit-failure":
            await reportFailure(options.profileId, selectedApiKey, error, {
              rotateSessionId: affinitySessionId,
            });
            break;
          case "transient-failure":
            await reportFailure(options.profileId, selectedApiKey, error, {
              treatRateLimitAsImmediateBreak: false,
            });
            break;
          case "record-only":
            await reportFailure(options.profileId, selectedApiKey, error, {
              allowAutoDisable: false,
              countTowardThreshold: false,
            });
            break;
          case "success":
          case "ignore":
            break;
        }
      }

      // B3: 此处先继续既有错误处理；inspectorContext 清理在 finally 中统一执行
      if (isTimeoutError(error, options.signal)) {
        logger.warn("LLM 请求超时", {
          requestId: options.requestId,
          profileId: options.profileId,
          modelId: options.modelId,
          timeout: options.timeout,
        });
      } else if (stopped) {
        logger.info("LLM 请求已取消", {
          profileId: options.profileId,
          modelId: options.modelId,
          reason: (error as any)?.message || String(error),
          signalReason: options.signal?.reason,
        });

        // 如果提供了 requestId 且不是因为超时导致的取消，尝试发送主动停止信号到上游
        if (
          requestDispatched &&
          options.requestId &&
          !isTimeoutError(error, options.signal)
        ) {
          if (dispatchedTarget?.baseUrl) {
            // 构造停止端点：/v1/interrupt
            // 需要与 openAiUrlHandler.buildUrl 保持一致的智能路径处理，
            // 避免 baseUrl 已包含 /v1 时产生 /v1/v1/interrupt 的重复路径
            const baseHost = dispatchedTarget.baseUrl.endsWith("/")
              ? dispatchedTarget.baseUrl
              : `${dispatchedTarget.baseUrl}/`;
            const hasVersionPath =
              baseHost.includes("/v1") ||
              baseHost.includes("/v2") ||
              baseHost.includes("/v3") ||
              baseHost.includes("/api/v");
            const interruptUrl = hasVersionPath
              ? `${baseHost}interrupt`
              : `${baseHost}v1/interrupt`;

            logger.debug("发送主动停止信号到上游", {
              requestId: options.requestId,
              url: interruptUrl,
            });

            // 补发停止请求，通过 Rust 代理发送以保证与正常请求相同的网络路径
            // 使用独立的 AbortController（不使用原有已中止的 signal），超时 5 秒
            fetchWithTimeout(
              interruptUrl,
              {
                method: "POST",
                headers: {
                  "Content-Type": "application/json",
                  // 带上 API Key 用于 VCP Bearer Token 认证
                  ...(selectedApiKey
                    ? { Authorization: `Bearer ${selectedApiKey}` }
                    : {}),
                },
                body: JSON.stringify({
                  requestId: options.requestId,
                }),
                forceProxy: dispatchedTarget.forceProxy,
                relaxIdCerts: dispatchedTarget.relaxIdCerts,
                http1Only: dispatchedTarget.http1Only,
                networkStrategy: dispatchedTarget.networkStrategy,
              },
              5000 // 5 秒超时，interrupt 不应该等太久
            ).catch((e) => {
              logger.warn("发送主动停止信号失败", {
                error: String(e),
                requestId: options.requestId,
              });
            });
          }
        }
      } else {
        if (suppressErrorLog) {
          logger.debug("LLM 请求失败但已按调用方要求静默", {
            profileId: options.profileId,
            modelId: options.modelId,
            error: error instanceof Error ? error.message : String(error),
          });
        } else {
          errorHandler.error(error, "LLM 请求失败", {
            showToUser: false,
            context: {
              profileId: options.profileId,
              modelId: options.modelId,
            },
          });
        }
      }
      throw stopped ? error : decorateLlmError(error, errorContext);
    } finally {
      // B3: 清理 inspector 上下文存储，防止内存泄露。
      // 即使 setContext 没写入（开关 OFF 时 inspectorRequestId 为 undefined），
      // deleteContext 内部会判空，安全无副作用。
      if (inspectorRequestId) {
        inspectorHookRegistry.deleteContext(inspectorRequestId);
      }
    }
  };

  const sendRequest = async (
    options: LlmRequestOptions | MediaGenerationOptions,
    observation?: CallObservation,
    sessionId?: string
  ) => {
    options.signal?.throwIfAborted();
    // Persisted profile DTOs are JSON data; this also unwraps Renderer reactive proxies.
    // Keep credentials, endpoints and model metadata on the same request-local snapshot.
    const profiles = JSON.parse(
      JSON.stringify(ports.getProfiles())
    ) as LlmProfile[];
    return sendChannelRequest(
      options,
      () => profiles,
      (request, timing) =>
        sendPhysicalRequest(request, profiles, timing, sessionId),
      ports.getVcpWsUrl,
      ports.resolveChannelCandidates,
      ports.onChannelExecution,
      observation
    );
  };

  return {
    sendRequest,
    getNetworkStrategy,
  };
}
