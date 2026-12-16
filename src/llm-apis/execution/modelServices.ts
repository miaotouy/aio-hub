// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { RepositoryOwnerScope } from "../../shared/runtime/repository-owner";
import { resolveChannelCandidates, type LlmTransport } from "@aiohub/llm-core";
import type { LlmProxySettings } from "../transports/capabilities";
import {
  createModelRequestExecutor,
  type ModelRequestPorts,
} from "./modelRequestExecutor";
import { createDeepSeekToolExecutor } from "./deepseekToolExecutor";
import { combineCaptures, type InternalCapturePort } from "./internalCapture";
import type { DeepSeekSearchOptions } from "../adapters/deepseek/tool-protocol";
import {
  observeCall,
  snapshotTarget,
  type CallLogPort,
} from "./callObservation";
import { getRequestOperation } from "./channelRequestExecutor";
import type { CallContext } from "../../shared/runtime/call-logs";
import { executeModelList } from "./modelListExecutor";
import { createChatAdapters } from "./chatAdapters";
import {
  createEmbeddingRequestExecutor,
  type EmbeddingCaptureFactory,
} from "./embeddingRequestExecutor";
import { executeConfiguredChannelRequest } from "./configuredChannelExecutor";
import { createEmbeddingAdapters } from "./embeddingAdapters";
import {
  resolveHeaderTemplates,
  type HeaderTemplateContext,
} from "./headerTemplates";
import type { LlmRequestOptions, MediaGenerationOptions } from "../types";
import type { LlmProfile } from "../../types/llm-profiles";
import type { EmbeddingRequestOptions } from "../embedding-types";

import { VCP_AGENT_CALLBACK_HEADER } from "../../shared/vcp/tools";
import { waitForOwnerOperation } from "../../utils/waitForOwnerOperation";
import type { ModelPreferences } from "./modelPreferences";
import type { LlmProfilesSnapshot } from "../configuration/profiles";
import type { BeforeModelRequest } from "./modelRequestCheck";

export type ModelScopeOptions = {
  /** Backend-only, checked separately for each physical attempt. */
  beforeModelRequest?: BeforeModelRequest;
  signal?: AbortSignal;
  onChannelExecution?: ModelRequestPorts["onChannelExecution"];
  onEmbeddingCapture?: EmbeddingCaptureFactory;
  headers: HeaderTemplateContext;
  proxy?: LlmProxySettings;
  vcpWsUrl?: string;
  /** Backend chat only. Never accepted through channel task RPCs. */
  bindVcpCallback?(
    url: string,
    signal: AbortSignal
  ): { header: string; dispose(): void } | undefined;
};
type Diagnostics = Pick<ModelRequestPorts, "logger" | "errors">;
/** Task-scoped channel/header/network snapshots over the shared production model middleware. */
export interface ModelServicePorts {
  openVideo?: import("./chatAdapterPorts").ChatAdapterPorts["openVideo"];
  loadConfiguration(signal?: AbortSignal): Promise<LlmProfilesSnapshot>;
  /** Production hosts load persisted policy per scope; internal callers can inject explicit snapshots. */
  loadPreferences?(signal?: AbortSignal): Promise<ModelPreferences>;
  keys: ModelRequestPorts["keys"];
  createTransport(scope: {
    proxy: LlmProxySettings;
    signal: AbortSignal;
  }): LlmTransport & { dispose(): void };
  diagnostics: Diagnostics;
  callLogs?: CallLogPort;
  inspector?: InternalCapturePort;
}
export class ChannelModelServices {
  private scopes = new Set<() => Promise<void>>();
  private preparing = new Set<Promise<unknown>>();
  private closing = false;
  private stopping?: Promise<void>;
  private archive = new RepositoryOwnerScope(
    () => this.scopes.size > 0 || this.preparing.size > 0,
    "REPOSITORY_MODELS_ACTIVE",
    "请先完成或停止模型请求，再导入配置"
  );
  withRepositoryRestore<T>(action: () => Promise<T>) {
    return this.archive.restore(action);
  }
  constructor(private ports: ModelServicePorts) {}
  createScope(options: ModelScopeOptions) {
    return this.prepareScope(options);
  }
  /** A read-only physical draft has isolated key selection; the settings caller applies probe health results. */
  createProbeScope(options: ModelScopeOptions, profile: LlmProfile) {
    return this.prepareScope(
      options,
      structuredClone({ ...profile, enabled: true })
    );
  }
  private prepareScope(options: ModelScopeOptions, draft?: LlmProfile) {
    try {
      this.archive.assertAvailable();
    } catch (error) {
      return Promise.reject(error);
    }
    if (this.closing) return Promise.reject(new Error("后台模型服务已关闭"));
    const input = {
      ...options,
      headers: { ...options.headers },
      proxy: { ...(options.proxy ?? { mode: "system" as const }) },
      vcpWsUrl: options.vcpWsUrl ?? "",
    };
    const lifetime = new AbortController();
    const signal = input.signal
      ? AbortSignal.any([input.signal, lifetime.signal])
      : lifetime.signal;
    const requests = new Set<Promise<unknown>>();
    let transport: (LlmTransport & { dispose(): void }) | undefined;
    let disposed = false;
    let disposedTask: Promise<void> | undefined;
    const dispose = (): Promise<void> => {
      if (disposedTask) return disposedTask;
      disposed = true;
      lifetime.abort(new DOMException("后台任务已释放", "AbortError"));
      transport?.dispose();
      disposedTask = Promise.allSettled([...requests]).then(() => {
        this.scopes.delete(dispose);
      });
      return disposedTask;
    };
    this.scopes.add(dispose);
    const operation = (async () => {
      try {
        const [snapshot, preferences] = await waitForOwnerOperation(
          () =>
            Promise.all([
              draft
                ? Promise.resolve({
                    profiles: [draft],
                    revision: "probe:" + crypto.randomUUID(),
                  })
                : this.ports.loadConfiguration(signal),
              this.ports.loadPreferences?.(signal),
            ]),
          signal
        );
        if (preferences) {
          input.proxy = { ...preferences.proxy };
          input.vcpWsUrl = preferences.vcpWsUrl;
        }
        signal.throwIfAborted();
        const profiles = structuredClone(snapshot.profiles);
        const keys = draft
          ? {
              pickKey: (profile: LlmProfile) => profile.apiKeys[0],
              reportSuccess() {},
              reportFailure() {},
            }
          : this.ports.keys;
        const contexts = new Map<
          string,
          ReturnType<ModelRequestPorts["inspector"]["getContext"]>
        >();
        const native = (transport = this.ports.createTransport({
          proxy: input.proxy,
          signal,
        }));
        const track = <T>(task: Promise<T>): Promise<T> => {
          requests.add(task);
          void task.then(
            () => requests.delete(task),
            () => requests.delete(task)
          );
          return task;
        };
        const resolveCandidates: NonNullable<
          ModelRequestPorts["resolveChannelCandidates"]
        > = async (request) => ({
          configurationRevision: snapshot.revision,
          candidates: resolveChannelCandidates(request).map(
            ({ profile, model, adapterId }) => ({
              profileId: profile.id,
              modelId: model.id,
              adapterId,
            })
          ),
        });
        const modelTransport: LlmTransport = input.bindVcpCallback
          ? {
              async send(request, options) {
                const requestSignal = options.signal
                  ? AbortSignal.any([options.signal, signal])
                  : signal;
                const binding =
                  request.method === "POST"
                    ? input.bindVcpCallback!(request.url, requestSignal)
                    : undefined;
                if (!binding) return native.send(request, options);
                try {
                  const response = await native.send(
                    {
                      ...request,
                      headers: {
                        ...Object.fromEntries(
                          Object.entries(request.headers).filter(
                            ([key]) =>
                              key.toLowerCase() !== VCP_AGENT_CALLBACK_HEADER
                          )
                        ),
                        [VCP_AGENT_CALLBACK_HEADER]: binding.header,
                      },
                    },
                    {
                      ...options,
                      observer: options.observer && {
                        ...options.observer,
                        onRequest: (event) =>
                          options.observer?.onRequest?.({ ...event, request }),
                      },
                    }
                  );
                  return {
                    ...response,
                    body: (async function* () {
                      try {
                        yield* response.body;
                      } finally {
                        binding.dispose();
                      }
                    })(),
                  };
                } catch (error) {
                  binding.dispose();
                  throw error;
                }
              },
            }
          : native;
        const adapterPorts = {
          openVideo: this.ports.openVideo,
          transport: modelTransport,
          resolveCustomHeaders: (headers: LlmProfile["customHeaders"]) =>
            resolveHeaderTemplates(headers, input.headers),
        };
        const embeddingAdapters = createEmbeddingAdapters(adapterPorts);
        const adapters = createChatAdapters(adapterPorts);
        for (const [provider, embedding] of Object.entries(embeddingAdapters)) {
          const adapter = adapters[provider];
          if (adapter) adapters[provider] = { ...adapter, embedding };
        }
        const executor = createModelRequestExecutor({
          beforeModelRequest: input.beforeModelRequest,
          onChannelExecution: input.onChannelExecution,
          resolveChannelCandidates: resolveCandidates,
          ...this.ports.diagnostics,
          getProfiles: () => profiles,
          getVcpWsUrl: () => input.vcpWsUrl,
          keys,
          adapters,
          inspector: {
            shouldCaptureInternal: () => false,
            setContext: (id, value) => contexts.set(id, value),
            getContext: (id) => contexts.get(id),
            deleteContext: (id) => {
              contexts.delete(id);
            },
          },
          makeToolDiagnostics: (value) => value,
          // Shared middleware uses this for the upstream VCP stop request only.
          interruptFetch: (url, init, timeout = 5000) =>
            track(
              (async () => {
                if (disposed)
                  throw new DOMException("后台任务已释放", "AbortError");
                const response = await native.send(
                  {
                    url,
                    method: "POST",
                    streaming: false,
                    headers: Object.fromEntries(
                      new Headers(init.headers).entries()
                    ),
                    body:
                      typeof init.body === "string"
                        ? { kind: "text", value: init.body }
                        : undefined,
                  },
                  {
                    requestId: crypto.randomUUID(),
                    timeoutMs: timeout,
                    network: {
                      strategy: init.forceProxy
                        ? "proxy"
                        : init.networkStrategy,
                      relaxInvalidCerts: init.relaxIdCerts,
                      http1Only: init.http1Only,
                    },
                  }
                );
                // The request is fire-and-forget at the middleware boundary, but its body is owned here.
                for await (const _chunk of response.body) {
                  /* drain */
                }
                return new Response(null, {
                  status: response.status,
                  headers: response.headers,
                });
              })()
            ),
        });

        const embeddingPorts: Parameters<
          typeof createEmbeddingRequestExecutor
        >[0] = {
          beforeModelRequest: input.beforeModelRequest,
          warn: (error) =>
            this.ports.diagnostics.logger.warn("向量请求诊断失败", error),
          // Task scopes route physical embeddings through the same channel/key owner.
          executePhysicalChannel: !!input.onChannelExecution,
          executeChannel: (request) => {
            // Dynamic probes use the saved physical channel with a scope-local model, preserving key ownership and attribution.
            const profile =
              request.profile.type !== "virtual" &&
              !request.profile.models.some(
                (model) => model.id === request.modelId
              )
                ? {
                    ...request.profile,
                    models: [
                      ...request.profile.models,
                      { id: request.modelId, name: request.modelId },
                    ],
                  }
                : request.profile;
            const routingProfiles = profiles.map((item) =>
              item.id === profile.id ? profile : item
            );
            return executeConfiguredChannelRequest(
              { ...request, profile },
              {
                getProfiles: () => routingProfiles,
                keys,
                onChannelExecution: input.onChannelExecution,
                resolveChannelCandidates: resolveCandidates,
              }
            );
          },
          getAdapter: (provider) =>
            (
              embeddingAdapters as Record<
                string,
                typeof embeddingAdapters.openai | undefined
              >
            )[provider],
        };
        const internalCapture = (
          request: Pick<
            LlmRequestOptions,
            "profileId" | "modelId" | "requestId" | "inspectorContext"
          >,
          context?: CallContext
        ) =>
          this.ports.inspector?.capture(
            {
              profileId: request.profileId,
              modelId: request.modelId,
              requestId: request.requestId,
              inspectorContext: {
                toolName: context?.toolId,
                purpose: context?.purpose,
                sessionId: context?.sessionId,
                ...request.inspectorContext,
              },
            },
            profiles
          );
        return {
          revision: snapshot.revision,
          proxy: input.proxy,
          getProfiles: () => structuredClone(profiles),
          sendRequest: (
            request: LlmRequestOptions | MediaGenerationOptions,
            callContext?: CallContext
          ) => {
            if (disposed)
              return Promise.reject(
                new DOMException("后台任务已释放", "AbortError")
              );
            const combined = request.signal
              ? AbortSignal.any([signal, request.signal])
              : signal;
            const options = { ...request, signal: combined };
            const capture = internalCapture(options, callContext);
            if (capture)
              options.requestCapture = (route) =>
                combineCaptures(
                  request.requestCapture?.(route),
                  capture(route)
                );
            const profile = profiles.find(({ id }) => id === request.profileId);
            const operation = getRequestOperation(options, profile);
            // Keep routing metadata out of adapter options and independent of diagnostic capture.
            const affinitySessionId =
              operation === "chat" &&
              callContext?.toolId === "llm-chat" &&
              [
                "chat",
                "tool-followup",
                "sub-agent",
                "context-compress",
              ].includes(callContext.purpose ?? "")
                ? callContext.sessionId
                : undefined;
            return track(
              observeCall(
                this.ports.callLogs,
                {
                  operation,
                  requested: snapshotTarget(
                    request.profileId,
                    request.modelId,
                    profile
                  ),
                  configurationRevision: snapshot.revision,
                },
                options,
                callContext,
                !!draft,
                (observation) =>
                  executor.sendRequest(options, observation, affinitySessionId)
              )
            );
          },
          fetchDeepSeek: (
            profileId: string | undefined,
            request: { url: string; timeout?: number; signal?: AbortSignal }
          ) => {
            if (disposed)
              return Promise.reject(
                new DOMException("后台任务已释放", "AbortError")
              );
            return track(
              createDeepSeekToolExecutor(
                { ...adapterPorts, profiles, keys },
                profileId
              ).fetch({
                ...request,
                signal: request.signal
                  ? AbortSignal.any([signal, request.signal])
                  : signal,
              })
            );
          },
          searchDeepSeek: (
            profileId: string | undefined,
            request: DeepSeekSearchOptions
          ) => {
            if (disposed)
              return Promise.reject(
                new DOMException("后台任务已释放", "AbortError")
              );
            return track(
              createDeepSeekToolExecutor(
                { ...adapterPorts, profiles, keys },
                profileId
              ).search({
                ...request,
                signal: request.signal
                  ? AbortSignal.any([signal, request.signal])
                  : signal,
              })
            );
          },
          sendModelList: (
            profileId: string,
            request: import("./modelListExecutor").ModelListExecutionOptions,
            callContext?: CallContext
          ) => {
            if (disposed)
              return Promise.reject(
                new DOMException("后台任务已释放", "AbortError")
              );
            const profile = profiles.find((item) => item.id === profileId);
            const missingProfile = () => Error(`模型渠道不存在: ${profileId}`);
            const combined = request.signal
              ? AbortSignal.any([signal, request.signal])
              : signal;
            const options = { ...request, signal: combined };
            const capture = internalCapture(
              { ...options, profileId, modelId: "" },
              callContext
            );
            if (capture)
              options.requestCapture = (route) =>
                combineCaptures(
                  request.requestCapture?.(route),
                  capture(route)
                );
            const target = snapshotTarget(
              profileId,
              undefined,
              profile,
              "models"
            );
            return track(
              observeCall(
                this.ports.callLogs,
                {
                  operation: "models",
                  requested: target,
                  configurationRevision: snapshot.revision,
                },
                options,
                callContext,
                true,
                async (observation) => {
                  combined.throwIfAborted();
                  if (!profile) throw missingProfile();
                  const execute = (
                    observer?: import("@aiohub/llm-core").TransportObserver
                  ) =>
                    executeModelList(
                      profile,
                      options,
                      {
                        transport: native,
                        resolveCustomHeaders: (headers) =>
                          resolveHeaderTemplates(headers, input.headers),
                      },
                      observer
                    );
                  return observation
                    ? observation.attempt(
                        target,
                        options.requestId,
                        combined,
                        ({ observer }) => execute(observer)
                      )
                    : execute();
                }
              )
            );
          },
          sendEmbedding: (
            profileId: string,
            request: EmbeddingRequestOptions,
            callContext?: CallContext
          ) => {
            if (disposed)
              return Promise.reject(
                new DOMException("后台任务已释放", "AbortError")
              );
            const profile = profiles.find((item) => item.id === profileId);
            const missingProfile = () => Error(`模型渠道不存在: ${profileId}`);
            const combined = request.signal
              ? AbortSignal.any([signal, request.signal])
              : signal;
            const options = { ...request, signal: combined };
            const capture = internalCapture(
              { ...options, profileId },
              callContext
            );
            const sendEmbedding = createEmbeddingRequestExecutor({
              ...embeddingPorts,
              capture: (route) =>
                combineCaptures(
                  input.onEmbeddingCapture?.(route),
                  capture?.(route)
                ),
            });
            return track(
              observeCall(
                this.ports.callLogs,
                {
                  operation: "embedding",
                  requested: snapshotTarget(
                    profileId,
                    options.modelId,
                    profile
                  ),
                  configurationRevision: snapshot.revision,
                },
                options,
                callContext,
                !!draft,
                async (observation) => {
                  combined.throwIfAborted();
                  if (!profile) throw missingProfile();
                  return sendEmbedding(profile, options, false, observation);
                }
              )
            );
          },
          dispose,
        };
      } catch (error) {
        await dispose();
        throw error;
      }
    })();
    this.preparing.add(operation);
    void operation.then(
      () => this.preparing.delete(operation),
      () => this.preparing.delete(operation)
    );
    return operation;
  }
  shutdown(): Promise<void> {
    if (this.stopping) return this.stopping;
    this.closing = true;
    this.stopping = Promise.allSettled([
      ...this.preparing,
      ...[...this.scopes].map((dispose) => dispose()),
    ]).then(() => {});
    return this.stopping;
  }
}
