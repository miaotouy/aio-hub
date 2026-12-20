import {
  classifyProbeError,
  isOpenRouterProfile,
  resolveProbePlan,
  validateProbeResponse,
  type ProbePlan,
  type TransportObserver,
} from "@aiohub/llm-core";
import { getHostCapability } from "@/platform/core/capabilities";
import type { createDesktopChannelClient } from "@/services/desktop-channel-client";
import type { LlmAdapter } from "@/llm-apis/adapters";
import type {
  LlmRequestOptions,
  LlmResponse,
  MediaGenerationOptions,
} from "@/llm-apis/common";
import type { EmbeddingResponse } from "@/llm-apis/embedding-types";
import { fetchModelsFromApi } from "@/llm-apis/model-fetcher";
import type { callDecisionApi } from "@/llm-apis/system-one-core";
import type { LlmModelInfo, LlmProfile } from "@/types/llm-profiles";
import { inspectorHookRegistry } from "@/tools/llm-inspector/core/hookRegistry";
import {
  resolveEffectiveProbeEndpointType,
  resolveProbeTarget,
} from "./endpoint-options";
import { runToolProbe } from "./tool-probe";
import type {
  ToolProbeRequest,
  BatchProbeRequest,
  KeyBatchProbeRequest,
  ChannelProbeRequest,
  ChannelProbeResult,
  ProbeEndpointType,
} from "./types";

const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_CONCURRENCY = 8;

export type ProbeBackgroundClient = Pick<
  ReturnType<typeof createDesktopChannelClient>,
  "sendProbeRequest" | "sendProbeEmbedding"
>;
export interface ChannelProbeServiceDependencies {
  background?: ProbeBackgroundClient | null;
  adapters?: Record<string, LlmAdapter>;
  fetchModels?: typeof fetchModelsFromApi;
  callSystemOne?: typeof callDecisionApi;
  now?: () => number;
  monotonicNow?: () => number;
}

export function createChannelProbeService(
  dependencies: ChannelProbeServiceDependencies = {}
) {
  const fetchModels = dependencies.fetchModels ?? fetchModelsFromApi;
  const now = dependencies.now ?? Date.now;
  const monotonicNow =
    dependencies.monotonicNow ??
    (() =>
      typeof performance === "undefined" ? Date.now() : performance.now());

  function prepareDraft(
    target: ReturnType<typeof resolveProbeTarget>,
    request: ChannelProbeRequest
  ) {
    // An explicit endpoint is an isolated draft; auto probes retain model bindings
    // so the owner can resolve the actual protocol from the submitted snapshot.
    const executionProfile = withExplicitKey(target.profile, request.apiKey);
    if (request.endpointType && request.endpointType !== "auto") {
      executionProfile.models = executionProfile.models.map((item) =>
        item.id === request.modelId ? { ...item, routing: undefined } : item
      );
    }
    return executionProfile;
  }

  async function prepareExecutor(
    executionProfile: LlmProfile,
    model: LlmModelInfo,
    plan: ProbePlan,
    request: ChannelProbeRequest,
    requestId: string
  ) {
    let executor: ProbeBackgroundClient | undefined;
    let browserAdapterId: string | undefined;
    if (dependencies.background !== undefined)
      executor = dependencies.background ?? undefined;
    else if (getHostCapability("backgroundJsRuntime").available)
      executor = (
        await import("@/services/desktop-channel-client")
      ).createDesktopChannelClient();
    if (!executor) {
      const browser = await (
        await import("./browser-probe-executor")
      ).prepareBrowserProbe({
        profile: executionProfile,
        model,
        plan,
        request,
        adapters: dependencies.adapters,
        callSystemOne: dependencies.callSystemOne,
      });
      executor = browser.executor;
      browserAdapterId = browser.route.adapterId;
      executionProfile = browser.route.effectiveProfile;
      if (inspectorHookRegistry.shouldCaptureInternal()) {
        inspectorHookRegistry.setContext(requestId, {
          ...inspectorHookRegistry.getContext(requestId),
          channelType: request.profile.type,
          effectiveAdapterId: browser.route.adapterId,
          executionOperation: browser.route.operation,
          routeSource: browser.route.routeSource,
        });
      }
    }
    return { executor, browserAdapterId, profile: executionProfile };
  }

  async function probeTools(input: ToolProbeRequest) {
    const request: ChannelProbeRequest = {
      ...input,
      kind: "inference",
      capability: "chat",
      profile: cloneProfile(input.profile),
    };
    const target = resolveProbeTarget(request.profile, request.endpointType);
    const profile = prepareDraft(target, request);
    return runToolProbe(
      { ...input, profile },
      now,
      monotonicNow,
      async (requestId, observer) => {
        const selected = requireModel(profile, input.modelId);
        const plan = resolveProbePlan(selected, { capability: "chat" });
        const prepared = await prepareExecutor(
          profile,
          selected,
          plan,
          request,
          requestId
        );
        const options = baseProbeOptions({
          ...prepared,
          model: selected,
          plan,
          request,
          requestId,
          observer,
        });
        return (chat: Partial<LlmRequestOptions>) =>
          prepared.executor.sendProbeRequest(prepared.profile, {
            ...options,
            ...chat,
          });
      }
    );
  }

  async function probe(
    request: ChannelProbeRequest
  ): Promise<ChannelProbeResult> {
    const startedAt = monotonicNow();
    const profile = cloneProfile(request.profile);
    const requestId = `probe-${profile.id}-${now()}-${Math.random().toString(36).slice(2)}`;
    let firstByteMs: number | undefined;
    let resultCapability = request.capability;
    let resultEndpointType = request.endpointType ?? "auto";
    const observer: TransportObserver = {
      onResponseStart: () => {
        firstByteMs ??= Math.max(0, monotonicNow() - startedAt);
      },
    };

    if (request.signal?.aborted) {
      return failureResult(request, startedAt, {
        category: "cancelled",
        phase: "prepare",
        message: "检查已取消",
      });
    }

    if (inspectorHookRegistry.shouldCaptureInternal()) {
      inspectorHookRegistry.setContext(requestId, {
        toolName: "settings-llm-service",
        purpose: "system-probe",
        profileId: profile.id,
        modelId: request.modelId,
        requestId,
        probeKind: request.kind,
        probeCapability: request.capability,
        probeEndpointType: request.endpointType ?? "auto",
      });
    }

    try {
      if (request.kind === "model-list") {
        const result = await fetchModels(profile, {
          apiKey: request.apiKey,
          requestId,
          timeoutMs: request.timeoutMs ?? DEFAULT_TIMEOUT_MS,
          signal: request.signal,
          observer,
          silent: true,
        });
        return successResult(request, startedAt, firstByteMs, {
          responsePreview: `返回 ${result.models.length} 个模型`,
        });
      }

      const model = requireModel(profile, request.modelId);
      const target = resolveProbeTarget(
        profile,
        request.endpointType ?? "auto"
      );
      const plan = resolveProbePlan(model, {
        capability: request.capability ?? target.capability,
        stream: target.supportsStream && request.stream,
      });
      resultCapability = plan.capability;
      resultEndpointType = resolveEffectiveProbeEndpointType(
        profile,
        plan.capability,
        request.endpointType
      );
      if (!plan.supported) {
        return failureResult(request, startedAt, {
          category: "unsupported-capability",
          phase: "prepare",
          message: `${capabilityLabel(plan.capability)}不支持自动检查`,
          capability: plan.capability,
          endpointType: resultEndpointType,
        });
      }
      if (plan.requiresExplicitConsent && !request.allowCostlyMedia) {
        return failureResult(request, startedAt, {
          category: "configuration",
          phase: "prepare",
          message: "图片和音频检查会产生真实调用费用，需显式确认",
          capability: plan.capability,
          endpointType: resultEndpointType,
        });
      }

      const {
        executor,
        browserAdapterId,
        profile: executionProfile,
      } = await prepareExecutor(
        prepareDraft(target, request),
        model,
        plan,
        request,
        requestId
      );
      const execution = await executePlan({
        executor,
        model,
        plan,
        profile: executionProfile,
        request,
        requestId,
        observer,
      });
      const attempts = execution.response.channelExecution?.attempts;
      const adapterId =
        attempts?.[attempts.length - 1]?.adapterId ?? browserAdapterId;
      if (
        plan.capability === "decision" &&
        (!request.endpointType || request.endpointType === "auto") &&
        (adapterId === "openrouter-decisions" ||
          adapterId === "typesafe-system-one")
      ) {
        resultEndpointType = adapterId;
      }
      const validation = validateProbeResponse(execution.validation);
      if (!validation.valid) {
        return failureResult(request, startedAt, {
          category: "provider",
          phase: "semantic-validation",
          message: validation.errorMessage ?? "响应语义校验失败",
          capability: plan.capability,
          endpointType: resultEndpointType,
          firstByteMs,
        });
      }
      return successResult(request, startedAt, firstByteMs, {
        capability: plan.capability,
        endpointType: resultEndpointType,
        responsePreview: validation.preview,
        usage: execution.response?.usage,
      });
    } catch (error) {
      if (
        error &&
        typeof error === "object" &&
        "name" in error &&
        error.name === "UnresolvedModelRouteError"
      ) {
        return failureResult(request, startedAt, {
          category: "configuration",
          phase: "prepare",
          message: `该模型尚未选择${capabilityLabel(resultCapability ?? request.capability ?? "chat")}协议：请在模型编辑器中设置协议，或选择具体端点后重试`,
          detail: error instanceof Error ? error.message : String(error),
          capability: resultCapability,
          endpointType: resultEndpointType,
          firstByteMs,
        });
      }
      const classified = classifyProbeError(error, request.signal);
      return failureResult(request, startedAt, {
        ...classified,
        firstByteMs,
        capability: resultCapability,
        endpointType: resultEndpointType,
      });
    } finally {
      inspectorHookRegistry.deleteContext(requestId);
    }
  }

  async function probeBatch(
    request: BatchProbeRequest
  ): Promise<ChannelProbeResult[]> {
    const profile = cloneProfile(request.profile);
    const modelIds = [...request.modelIds];
    const results = new Array<ChannelProbeResult>(modelIds.length);
    const concurrency = Math.max(
      1,
      Math.min(MAX_CONCURRENCY, request.concurrency ?? 3, modelIds.length || 1)
    );
    let nextIndex = 0;
    let completed = 0;

    const worker = async () => {
      while (true) {
        const index = nextIndex++;
        if (index >= modelIds.length) return;
        const modelId = modelIds[index];
        const result = await probe({
          kind: "batch-model",
          profile,
          modelId,
          endpointType: request.endpointType,
          stream: request.stream,
          timeoutMs: request.timeoutMs,
          signal: request.signal,
          allowCostlyMedia: request.allowCostlyMedia,
        });
        results[index] = result;
        completed += 1;
        request.onResult?.(result, completed, modelIds.length);
        if (request.signal?.aborted) return;
      }
    };

    await Promise.all(Array.from({ length: concurrency }, worker));
    for (let index = 0; index < modelIds.length; index += 1) {
      results[index] ??= cancelledResult(
        modelIds[index],
        now(),
        request.endpointType ?? "auto"
      );
    }
    return results;
  }

  async function probeKeyBatch(request: KeyBatchProbeRequest) {
    // Credentials, endpoint and model belong to the whole batch, including delayed work.
    const profile = cloneProfile(request.profile);
    const keys = [...request.keys];
    const modelId = request.modelId;
    const results: ChannelProbeResult[] = [];
    for (const key of keys) {
      if (request.signal?.aborted) break;
      const result = await probe({
        kind: "key",
        profile,
        modelId,
        apiKey: key,
        signal: request.signal,
      });
      results.push(result);
      await request.onResult?.(key, result);
      if (request.signal?.aborted) break;
    }
    return results;
  }

  return { probe, probeTools, probeBatch, probeKeyBatch };

  function successResult(
    request: ChannelProbeRequest,
    startedAt: number,
    firstByteMs: number | undefined,
    values: Partial<ChannelProbeResult>
  ): ChannelProbeResult {
    return {
      success: true,
      kind: request.kind,
      modelId: request.modelId,
      endpointType: request.endpointType ?? "auto",
      phase: "semantic-validation",
      totalMs: Math.max(0, monotonicNow() - startedAt),
      firstByteMs,
      testedAt: now(),
      ...values,
    };
  }

  function failureResult(
    request: ChannelProbeRequest,
    startedAt: number,
    values: {
      category: ChannelProbeResult["category"];
      phase: ChannelProbeResult["phase"];
      message: string;
      detail?: string;
      status?: number;
      firstByteMs?: number;
      capability?: ChannelProbeResult["capability"];
      endpointType?: ProbeEndpointType;
    }
  ): ChannelProbeResult {
    return {
      success: false,
      kind: request.kind,
      capability: values.capability,
      modelId: request.modelId,
      endpointType: values.endpointType ?? request.endpointType ?? "auto",
      phase: values.phase,
      category: values.category,
      status: values.status,
      totalMs: Math.max(0, monotonicNow() - startedAt),
      firstByteMs: values.firstByteMs,
      errorMessage: values.message,
      errorDetail: values.detail ?? values.message,
      testedAt: now(),
    };
  }
}

interface ExecutePlanOptions {
  executor: ProbeBackgroundClient;
  model: LlmModelInfo;
  plan: ProbePlan;
  profile: LlmProfile;
  request: ChannelProbeRequest;
  requestId: string;
  observer: TransportObserver;
}

function baseProbeOptions(options: ExecutePlanOptions) {
  const { model, plan, profile, request, requestId, observer } = options;
  return {
    ...(model.customParameters ?? {}),
    profileId: profile.id,
    modelId: model.id,
    apiKey: request.apiKey,
    timeout: request.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    signal: request.signal,
    requestId,
    allowDisabledProfile: true,
    suppressErrorLog: true,
    inspectorContext: inspectorHookRegistry.shouldCaptureInternal()
      ? {
          ...inspectorHookRegistry.getContext(requestId),
          channelType: profile.type,
          executionOperation: plan.capability,
        }
      : undefined,
    transportObserver: observer,
    networkStrategy: profile.networkStrategy,
    relaxIdCerts: profile.relaxIdCerts,
    http1Only: profile.http1Only,
  };
}

async function executePlan(options: ExecutePlanOptions) {
  const { executor, plan, profile } = options;
  const baseOptions = baseProbeOptions(options);
  if (plan.capability === "decision") {
    const probeResponse = await executor.sendProbeRequest(profile, {
      ...baseOptions,
      decisionInput: {
        state: plan.decision!.state,
        questions: plan.decision!.questions,
      },
    });
    const response = probeResponse.decision;
    if (!response) throw new Error("决策服务未返回结构化结果");
    const answerCount = Object.keys(response.answers).length;
    return {
      response: {
        ...probeResponse,
        content: `返回 ${answerCount} 项结构化决策`,
        usage: {
          promptTokens: response.usage.inputTokens,
          completionTokens: response.usage.outputTokens,
          totalTokens: response.usage.inputTokens + response.usage.outputTokens,
        },
      } satisfies LlmResponse,
      validation: { capability: plan.capability, decision: response },
    };
  }

  switch (plan.capability) {
    case "chat": {
      let streamDeltaReceived = false;
      const chatOptions: LlmRequestOptions = {
        ...baseOptions,
        _forceChatMode: true,
        messages: [{ role: "user", content: plan.chat!.prompt }],
        maxTokens: plan.chat!.maxTokens,
        stream: plan.stream,
        onStream: (chunk) => {
          if (chunk.length > 0) streamDeltaReceived = true;
        },
      };
      const response = await executor.sendProbeRequest(profile, chatOptions);
      return {
        response,
        validation: {
          capability: plan.capability,
          stream: plan.stream,
          streamDeltaReceived,
          response,
        },
      };
    }
    case "embedding": {
      // Authentication belongs to the prepared profile, never to the ordinary embedding DTO.
      const { apiKey: _apiKey, ...embeddingBaseOptions } = baseOptions;
      const embeddingOptions = {
        ...embeddingBaseOptions,
        input: plan.embedding!.input,
      };
      const embedding = await executor.sendProbeEmbedding(
        profile,
        embeddingOptions
      );
      return {
        response: embeddingToResponse(embedding),
        validation: { capability: plan.capability, embedding },
      };
    }
    case "rerank": {
      const probeResponse = await executor.sendProbeRequest(profile, {
        ...baseOptions,
        rerankQuery: plan.rerank!.query,
        rerankDocuments: plan.rerank!.documents,
      });
      const rerank = probeResponse.rerank;
      if (!rerank) throw new Error("重排服务未返回排序结果");
      return {
        response: probeResponse,
        validation: {
          capability: plan.capability,
          rerank,
          rerankDocumentCount: plan.rerank!.documents.length,
        },
      };
    }
    case "image": {
      const imageOptions: MediaGenerationOptions = {
        ...baseOptions,
        prompt: plan.media!.prompt,
        size: "1024x1024",
        n: 1,
      };
      const response = await executor.sendProbeRequest(profile, imageOptions);
      return {
        response,
        validation: { capability: plan.capability, response },
      };
    }
    case "audio": {
      const audioOptions: MediaGenerationOptions = {
        ...baseOptions,
        prompt: plan.media!.prompt,
        audioConfig: {
          voice: isOpenRouterProfile(profile) ? undefined : "alloy",
          responseFormat: "mp3",
        },
      };
      const response = await executor.sendProbeRequest(profile, audioOptions);
      return {
        response,
        validation: { capability: plan.capability, response },
      };
    }
    case "video":
    case "music":
      throw new Error("该能力不支持自动检查");
  }
}

function requireModel(profile: LlmProfile, modelId?: string): LlmModelInfo {
  const model = profile.models.find((item) => item.id === modelId);
  if (!model) throw new Error(`未找到模型 ID: ${modelId ?? ""}`);
  return model;
}

function withExplicitKey(profile: LlmProfile, apiKey?: string): LlmProfile {
  return {
    ...profile,
    apiKeys: apiKey !== undefined ? [apiKey] : [...profile.apiKeys],
  };
}

function cloneProfile(profile: LlmProfile): LlmProfile {
  return JSON.parse(JSON.stringify(profile));
}

function embeddingToResponse(response: EmbeddingResponse): LlmResponse {
  return {
    content: `向量维度 ${response.data[0]?.embedding.length ?? 0}`,
    usage: {
      promptTokens: response.usage.promptTokens,
      completionTokens: 0,
      totalTokens: response.usage.totalTokens,
    },
  };
}

function cancelledResult(
  modelId: string,
  testedAt: number,
  endpointType: ProbeEndpointType
): ChannelProbeResult {
  return {
    success: false,
    kind: "batch-model",
    modelId,
    endpointType,
    phase: "prepare",
    category: "cancelled",
    totalMs: 0,
    errorMessage: "检查已取消",
    errorDetail: "检查已取消",
    testedAt,
  };
}

function capabilityLabel(capability: string): string {
  return (
    { video: "视频", music: "音乐", decision: "决策" }[capability] ?? capability
  );
}
