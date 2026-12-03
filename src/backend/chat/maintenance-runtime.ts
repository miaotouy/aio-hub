// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { textMessageParts } from "../../shared/chat/content";
import os from "node:os";
import type { ChatCompressionSnapshot } from "../../shared/runtime/chat-compression";
import { version } from "../../../package.json";
import type { ChannelModelServices } from "../../llm-apis/execution/modelServices";
import type { ChatPipelineScope } from "./pipeline-runtime";
import type {
  ChatSessionDetail,
  ChatSessionIndex,
} from "../../shared/chat/session";
import type { ChatMessageNode } from "../../shared/chat/types/message";
import type { ContextCompressionConfig } from "../../shared/chat/llm";
import type {
  CompressionResult,
  ContextCompressionTaskView,
} from "../../shared/chat/types/contextCompression";
import { createContextCompressor } from "./execution/context-compressor";
import { compressionErrorMessage } from "../../shared/chat/types/contextCompression";
import { createTopicNamer } from "./execution/topic-namer";
import { ChatContextConfiguration } from "./context-configuration";
import { createModuleLogger } from "../logging";
import { awaitWithSignal } from "../../shared/async/await-with-signal";
import { fail, identity } from "./document";
import { assertArguments } from "../tools/types";
import type { SessionRepository } from "./repository";
import { stripLlmSecrets } from "../../utils/llm-secret/profiles";
import { resolveChatInputBudget } from "../../shared/chat/request-budget";
const logger = createModuleLogger("backend/chat/maintenance");
export interface ChatMaintenanceScopeOptions {
  pipeline: ChatPipelineScope;
  /** 当前请求临时指定的模型；省略时沿用 Agent 绑定。 */
  modelId?: string;
  speedTask?: import("../../shared/runtime/call-logs").CallContext["speedTask"];
  signal?: AbortSignal;
  onCompressionProgress?(messageCount: number): void;
  getContextStats?():
    { totalTokenCount?: number; savedTokenCount?: number } | null | undefined;
  /** The session actor persists the supplied draft before publishing it. */
  persistSession(
    index: ChatSessionIndex,
    detail: ChatSessionDetail
  ): Promise<void>;
}
function getNodePath(detail: ChatSessionDetail, id: string): ChatMessageNode[] {
  const path: ChatMessageNode[] = [],
    seen = new Set<string>();
  for (let current: string | null = id; current;) {
    if (seen.has(current))
      fail("INVALID_SESSION_TREE", "会话消息关系异常，请重新加载");
    seen.add(current);
    const node: ChatMessageNode | undefined = detail.nodes[current];
    if (!node) break;
    if (node.isEnabled !== false) path.unshift(node);
    current = node.parentId;
  }
  return path;
}
/** Storage acknowledgements advance revisions without changing the maintenance input. */
function draftState(index: ChatSessionIndex, detail: ChatSessionDetail) {
  return JSON.stringify([
    { ...index, repositoryRevision: undefined },
    { ...detail, repositoryRevision: undefined },
  ]);
}
/** Applies accepted tree changes while preserving the executing nodes' identities. */
function publishDraft(
  index: ChatSessionIndex,
  detail: ChatSessionDetail,
  nextIndex: ChatSessionIndex,
  next: ChatSessionDetail
) {
  const nodes = detail.nodes;
  for (const id of Object.keys(nodes)) if (!next.nodes[id]) delete nodes[id];
  for (const [id, node] of Object.entries(next.nodes)) {
    if (!nodes[id]) nodes[id] = node;
    else {
      for (const key of Object.keys(nodes[id]))
        if (!(key in node)) delete (nodes[id] as any)[key];
      Object.assign(nodes[id], node);
    }
  }
  Object.assign(index, nextIndex);
  Object.assign(detail, next, { nodes });
}
/** Compression/title work belongs to the backend lifetime, independent of observing windows. */
export class ChatMaintenanceRuntime {
  private configuration: ChatContextConfiguration;
  private closing = false;
  private stopping?: Promise<void>;
  private lifetimes = new Set<AbortController>();
  private preparing = new Set<Promise<unknown>>();
  private scopes = new Set<() => Promise<void>>();
  private compressionTasks = new Map<
    string,
    {
      owner: symbol;
      controller: AbortController;
      promise: Promise<CompressionResult>;
      view: ContextCompressionTaskView;
    }
  >();
  private heldCompressions = new Map<
    string,
    { completion: Promise<unknown>; cancel(): void }
  >();
  private automaticStates = new Map<string, ChatCompressionSnapshot>();
  private namingSessions = new Set<string>();
  private unsupportedTitleModels = new Set<string>();
  constructor(
    root: string,
    private models: () => Pick<ChannelModelServices, "createScope"> | undefined
  ) {
    this.configuration = new ChatContextConfiguration(root);
  }
  private async readThinkTags(signal: AbortSignal) {
    const saved = await this.configuration.read(
      "rich-text-renderer/tester-config.json",
      signal
    );
    const rules = saved?.llmThinkRules;
    if (
      rules !== undefined &&
      (!Array.isArray(rules) ||
        rules.some(
          (rule) =>
            !rule ||
            typeof rule !== "object" ||
            (rule.tagName !== undefined && typeof rule.tagName !== "string")
        ))
    )
      throw new Error("思考规则格式无效，请重新保存渲染设置");
    return (
      (rules as Array<{ tagName?: string }> | undefined)
        ?.map((rule) => rule.tagName)
        .filter((tag): tag is string => !!tag) ?? []
    );
  }
  private namingScope(
    signal: AbortSignal,
    settings: ChatPipelineScope["settings"],
    vcpWsUrl: string | undefined,
    thinkTagNames: string[],
    options: {
      speedTask?: ChatMaintenanceScopeOptions["speedTask"];
      agentName?: string;
      reportError?: (error: unknown, id: string) => void;
    }
  ) {
    const { speedTask, agentName } = options;
    let modelScope: ReturnType<ChannelModelServices["createScope"]> | undefined;
    const getModels = () => {
      signal.throwIfAborted();
      if (!modelScope) {
        const models = this.models();
        if (!models) throw new Error("后台模型服务尚未连接，请重启应用后重试");
        modelScope = models.createScope({
          signal,
          vcpWsUrl,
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
    const sendRequest: Parameters<
      typeof createTopicNamer
    >[0]["sendRequest"] = async (request, context) => {
      const combined = request.signal
        ? AbortSignal.any([signal, request.signal])
        : signal;
      const model = await awaitWithSignal(getModels(), combined);
      return awaitWithSignal(
        model.sendRequest(
          { ...request, signal: combined },
          speedTask
            ? {
                ...context,
                agentName,
                taskId: speedTask.id,
                speedTask,
              }
            : context
        ),
        combined
      );
    };
    let namingProfiles: ChatPipelineScope["profiles"] = [];
    const namer = createTopicNamer({
      logger,
      signal,
      sendRequest,
      getSettings: () => settings,
      loadSettings: async () => {
        signal.throwIfAborted();
      },
      loadProfiles: async () => {
        const model = await awaitWithSignal(getModels(), signal);
        namingProfiles = stripLlmSecrets(model.getProfiles());
      },
      getProfileById: (id) =>
        namingProfiles.find((profile) => profile.id === id),
      getThinkTagNames: () => thinkTagNames,
      getNodePath,
      generatingSessionIds: this.namingSessions,
      unsupportedStructuredOutputModelKeys: this.unsupportedTitleModels,
      updateSession: (id, updates, indices, details) => {
        const now = new Date().toISOString();
        Object.assign(indices.get(id)!, updates, { updatedAt: now });
        Object.assign(details.get(id)!, { updatedAt: now });
      },
      reportError:
        options.reportError ??
        ((error, sessionId) =>
          logger.error("生成会话标题失败", { error, sessionId })),
    });
    return {
      namer,
      sendRequest,
      closeModels: () =>
        modelScope?.then(
          (model) => model.dispose(),
          () => {}
        ),
    };
  }
  async nameSession(
    sessions: SessionRepository,
    payload: unknown,
    timeoutMs: number
  ) {
    assertArguments(payload);
    const { sessionId, activeLeafId, expectedRevision } = payload;
    identity(sessionId);
    identity(activeLeafId);
    if (
      typeof expectedRevision !== "number" ||
      !Number.isSafeInteger(expectedRevision) ||
      expectedRevision < 1
    )
      fail("INVALID_SESSION_REVISION", "请先保存会话后再生成标题");
    if (this.closing) fail("CHAT_STOPPED", "会话维护服务正在退出");
    const lifetime = new AbortController();
    this.lifetimes.add(lifetime);
    const signal = AbortSignal.any([
      lifetime.signal,
      AbortSignal.timeout(timeoutMs),
    ]);
    try {
      const source = await sessions.get(sessionId);
      if (!source || source.index.repositoryRevision !== expectedRevision)
        fail("SESSION_REVISION_CONFLICT", "会话已更新，请刷新后再生成标题");
      if (
        !Object.prototype.hasOwnProperty.call(source.detail.nodes, activeLeafId)
      )
        fail("NODE_NOT_FOUND", "当前分支已变化，请重新选择消息");
      source.detail.activeLeafId = activeLeafId;
      const [settings, vcp, tags] = await Promise.all([
        this.configuration.loadSettings(signal),
        this.configuration.read("vcp-connector/config.json", signal),
        this.readThinkTags(signal),
      ]);
      const scope = this.namingScope(
        signal,
        settings,
        typeof vcp?.wsUrl === "string" ? vcp.wsUrl : undefined,
        tags,
        {
          reportError(error) {
            throw error;
          },
        }
      );
      try {
        return await scope.namer.generateTopicName(
          source.detail,
          new Map([[sessionId, source.index]]),
          new Map([[sessionId, source.detail]]),
          async (index) => {
            signal.throwIfAborted();
            await sessions.updateIndex({
              id: sessionId,
              expectedRevision,
              operationId: crypto.randomUUID(),
              index,
            });
          }
        );
      } finally {
        await scope.closeModels();
      }
    } finally {
      lifetime.abort();
      this.lifetimes.delete(lifetime);
    }
  }
  createScope(options: ChatMaintenanceScopeOptions) {
    if (this.closing)
      return Promise.reject(new Error("后台会话维护服务正在退出"));
    const lifetime = new AbortController();
    this.lifetimes.add(lifetime);
    const signal = AbortSignal.any([
      lifetime.signal,
      options.pipeline.signal,
      ...(options.signal ? [options.signal] : []),
    ]);
    const opening = (async () => {
      try {
        const thinkTagNames = await this.readThinkTags(signal);
        const { pipeline } = options;
        const owner = Symbol("maintenance-scope");
        let invalidatedStats:
          | { totalTokenCount?: number; savedTokenCount?: number }
          | null
          | undefined;
        const pending = new Set<Promise<unknown>>();
        const track = <T>(operation: Promise<T>): Promise<T> => {
          pending.add(operation);
          void operation.then(
            () => pending.delete(operation),
            () => pending.delete(operation)
          );
          return operation;
        };
        const { sendRequest, namer, closeModels } = this.namingScope(
          signal,
          pipeline.settings,
          pipeline.vcpWsUrl,
          thinkTagNames,
          {
            speedTask: options.speedTask,
            agentName: pipeline.agent.displayName || pipeline.agent.name,
          }
        );
        const saveDraft = async (
          index: ChatSessionIndex,
          detail: ChatSessionDetail,
          nextIndex: ChatSessionIndex,
          nextDetail: ChatSessionDetail,
          baseline: string,
          commitSignal: AbortSignal = signal
        ) => {
          commitSignal.throwIfAborted();
          if (draftState(index, detail) !== baseline)
            fail(
              "SESSION_REVISION_CONFLICT",
              "会话已更新，请重新执行压缩或命名"
            );
          // Serialize the execution draft once, at the strict repository DTO boundary.
          const dto = JSON.parse(JSON.stringify([nextIndex, nextDetail])) as [
            ChatSessionIndex,
            ChatSessionDetail,
          ];
          await options.persistSession(...dto);
          if (draftState(index, detail) !== baseline)
            fail(
              "SESSION_REVISION_CONFLICT",
              "会话已有新编辑，已保存的维护结果可重新加载"
            );
          publishDraft(index, detail, ...dto);
        };
        const compress = (
          index: ChatSessionIndex,
          detail: ChatSessionDetail,
          manual: boolean,
          config?: ContextCompressionConfig,
          targetLeafId?: string
        ) => {
          signal.throwIfAborted();
          const existing = this.compressionTasks.get(detail.id);
          if (existing) {
            if (existing.owner !== owner)
              return Promise.reject(
                new Error("此会话正在压缩，请等待完成后重试")
              );
            return existing.promise;
          }
          const controller = new AbortController();
          const combined = AbortSignal.any([signal, controller.signal]);
          const view: ContextCompressionTaskView = {
            status: "running",
            messageCount: 0,
            visible: false,
          };
          const id = crypto.randomUUID(),
            now = Date.now();
          const automatic: ChatCompressionSnapshot | undefined = manual
            ? undefined
            : {
                id,
                operationId: id,
                automatic: true,
                sessionId: detail.id,
                status: "running",
                acceptedSessionRevision: index.repositoryRevision ?? 1,
                acceptedAt: now,
                updatedAt: now,
                messageCount: 0,
                visible: false,
              };
          if (automatic) this.automaticStates.set(detail.id, automatic);
          const baseline = draftState(index, detail);
          const nextIndex = structuredClone(index),
            nextDetail = structuredClone(detail);
          const compressor = createContextCompressor({
            logger,
            getNodePath,
            sendRequest,
            getAgentBinding: (id) =>
              !id || id === pipeline.agent.id ? pipeline.agent : undefined,
            getAgentCompressionConfig: () =>
              pipeline.agent.parameters?.contextCompression,
            getInputBudget: () =>
              resolveChatInputBudget(
                pipeline.profile?.models.find(
                  (model) =>
                    model.id === (options.modelId ?? pipeline.agent.modelId)
                )?.tokenLimits?.contextLength,
                pipeline.agent.parameters?.contextManagement?.maxContextTokens
              ),
            getContextStats: () => {
              const stats = options.getContextStats?.();
              return stats === invalidatedStats ? undefined : stats;
            },
            createNode: (config) => ({
              ...config,
              content:
                typeof config.content === "string"
                  ? textMessageParts(config.content)
                  : config.content,
              id: crypto.randomUUID(),
              childrenIds: [],
              timestamp: new Date().toISOString(),
              status: config.status ?? "complete",
              isEnabled: config.isEnabled !== false,
              metadata: config.metadata ?? {},
            }),
            addNodeToSession: (session, node) => {
              session.nodes[node.id] = node;
              if (node.parentId)
                session.nodes[node.parentId].childrenIds.push(node.id);
            },
            calculateTokens: (text, modelId) =>
              awaitWithSignal(
                pipeline.tokenPorts
                  .getContextTokenCalculator()
                  .calculateTokens(text, modelId),
                combined
              ),
            runContextCompression: (_, operation) =>
              operation(combined, (count) => {
                view.messageCount = count;
                view.visible = true;
                if (automatic)
                  Object.assign(automatic, {
                    messageCount: count,
                    visible: true,
                    updatedAt: Date.now(),
                  });
                options.onCompressionProgress?.(count);
              }),
            persistSession: (nextIndex, nextDetail) =>
              saveDraft(
                index,
                detail,
                nextIndex,
                nextDetail,
                baseline,
                combined
              ),
            refreshContextStats: () => {
              invalidatedStats = options.getContextStats?.();
            },
            reportError: (error, message) => logger.error(message, error),
          });
          const promise = Promise.resolve()
            .then(() => {
              combined.throwIfAborted();
              return manual
                ? compressor.manualCompress(nextIndex, nextDetail, targetLeafId)
                : compressor.checkAndCompress(
                    nextIndex,
                    nextDetail,
                    config,
                    targetLeafId
                  );
            })
            .catch((error): CompressionResult => {
              if (!combined.aborted) logger.error("上下文压缩任务失败", error);
              return {
                success: false,
                failureReason: combined.aborted
                  ? "cancelled"
                  : "request-failed",
                error: combined.aborted
                  ? undefined
                  : compressionErrorMessage(error),
              };
            })
            .then((result) => {
              view.error = result.error;
              if (automatic)
                Object.assign(automatic, {
                  status:
                    result.success || result.failureReason === "not-needed"
                      ? "completed"
                      : result.failureReason === "cancelled"
                        ? "cancelled"
                        : "failed",
                  result,
                  error: result.error,
                  sessionRevision: result.success
                    ? index.repositoryRevision
                    : undefined,
                  updatedAt: Date.now(),
                });
              return result;
            })
            .finally(() => {
              if (this.compressionTasks.get(detail.id)?.promise === promise)
                this.compressionTasks.delete(detail.id);
            });
          this.compressionTasks.set(detail.id, {
            owner,
            controller,
            promise,
            view,
          });
          return track(promise);
        };
        let draining: Promise<void> | undefined;
        const dispose = () => {
          if (draining) return draining;
          draining = Promise.resolve().then(async () => {
            await Promise.allSettled(pending);
            await closeModels();
            signal.removeEventListener("abort", onAbort);
            this.scopes.delete(dispose);
            this.lifetimes.delete(lifetime);
          });
          lifetime.abort(
            new DOMException("会话维护作用域已释放", "AbortError")
          );
          return draining;
        };
        const onAbort = () => {
          void dispose();
        };
        signal.addEventListener("abort", onAbort, { once: true });
        this.scopes.add(dispose);
        return {
          runAgentCompression: <T>(
            sessionId: string,
            getRevision: () => number,
            messageCount: number,
            operation: (signal: AbortSignal) => Promise<T>
          ): Promise<T> => {
            signal.throwIfAborted();
            // Admission stays synchronous until holdCompression registers the task.
            if (this.heldCompressions.has(sessionId))
              fail("COMPRESSION_BUSY", "此会话正在压缩，请等待完成后重试");
            const controller = new AbortController();
            const combined = AbortSignal.any([signal, controller.signal]);
            const id = crypto.randomUUID(),
              now = Date.now();
            const state: ChatCompressionSnapshot = {
              id,
              operationId: id,
              automatic: true,
              sessionId,
              status: "running",
              acceptedSessionRevision: getRevision(),
              acceptedAt: now,
              updatedAt: now,
              messageCount,
              visible: true,
            };
            this.automaticStates.set(sessionId, state);
            const task = Promise.resolve()
              .then(() => operation(combined))
              .then(
                (result) => {
                  Object.assign(state, {
                    status: "completed",
                    sessionRevision: getRevision(),
                    result: { success: true, messageCount },
                    updatedAt: Date.now(),
                  });
                  return result;
                },
                (error) => {
                  Object.assign(state, {
                    status: combined.aborted ? "cancelled" : "failed",
                    result: {
                      success: false,
                      failureReason: combined.aborted
                        ? "cancelled"
                        : "request-failed",
                    },
                    error:
                      error instanceof Error ? error.message : String(error),
                    updatedAt: Date.now(),
                  });
                  throw error;
                }
              );
            const release = this.holdCompression(sessionId, task, () =>
              controller.abort()
            );
            return track(task.finally(release));
          },
          checkAndCompress: (
            index: ChatSessionIndex,
            detail: ChatSessionDetail,
            config?: ContextCompressionConfig,
            targetLeafId?: string
          ) => compress(index, detail, false, config, targetLeafId),
          manualCompress: (
            index: ChatSessionIndex,
            detail: ChatSessionDetail,
            targetLeafId?: string
          ) => compress(index, detail, true, undefined, targetLeafId),
          shouldAutoName: (
            index: ChatSessionIndex,
            detail: ChatSessionDetail
          ) => namer.shouldAutoName(detail, new Map([[index.id, index]])),
          generateTopicName: (
            index: ChatSessionIndex,
            detail: ChatSessionDetail
          ) => {
            signal.throwIfAborted();
            const baseline = draftState(index, detail);
            const nextIndex = structuredClone(index),
              nextDetail = structuredClone(detail);
            return track(
              namer.generateTopicName(
                nextDetail,
                new Map([[index.id, nextIndex]]),
                new Map([[detail.id, nextDetail]]),
                (i, d) => saveDraft(index, detail, i, d, baseline)
              )
            );
          },
          dispose,
        };
      } catch (error) {
        lifetime.abort();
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
  holdCompression(
    sessionId: string,
    completion: Promise<unknown>,
    cancel: () => void
  ) {
    if (this.heldCompressions.has(sessionId))
      fail("COMPRESSION_BUSY", "此会话正在压缩，请等待完成后重试");
    const entry = { completion, cancel };
    this.heldCompressions.set(sessionId, entry);
    return () => {
      if (this.heldCompressions.get(sessionId) === entry)
        this.heldCompressions.delete(sessionId);
    };
  }
  getAutomaticCompressions(sessionId?: string): ChatCompressionSnapshot[] {
    return [...this.automaticStates.values()]
      .filter((task) => sessionId === undefined || task.sessionId === sessionId)
      .map((task) => structuredClone(task));
  }
  cancelAutomaticCompression(id: string): ChatCompressionSnapshot | null {
    const task = [...this.automaticStates.values()].find(
      (task) => task.id === id
    );
    if (!task) return null;
    if (task.status === "running") {
      this.heldCompressions.get(task.sessionId)?.cancel();
      this.compressionTasks.get(task.sessionId)?.controller.abort();
      Object.assign(task, {
        status: "cancelled",
        updatedAt: Date.now(),
        result: { success: false, failureReason: "cancelled" },
      });
    }
    return structuredClone(task);
  }
  getCompressionState(sessionId: string) {
    const task = this.compressionTasks.get(sessionId);
    return task ? { ...task.view } : null;
  }
  cancelCompression(sessionId: string) {
    this.heldCompressions.get(sessionId)?.cancel();
    this.compressionTasks.get(sessionId)?.controller.abort();
  }
  async waitForContextCompression(
    sessionId: string,
    signal?: AbortSignal
  ): Promise<boolean> {
    signal?.throwIfAborted();
    const task =
      this.heldCompressions.get(sessionId)?.completion ??
      this.compressionTasks.get(sessionId)?.promise;
    if (!task) return false;
    await awaitWithSignal(task, signal);
    signal?.throwIfAborted();
    return true;
  }
  shutdown(): Promise<void> {
    if (this.stopping) return this.stopping;
    this.closing = true;
    for (const task of this.heldCompressions.values()) task.cancel();
    for (const lifetime of this.lifetimes)
      lifetime.abort(new DOMException("会话维护服务已退出", "AbortError"));
    return (this.stopping = (async () => {
      await Promise.allSettled(
        [...this.heldCompressions.values()].map((task) => task.completion)
      );
      await Promise.allSettled(this.preparing);
      await Promise.allSettled([...this.scopes].map((dispose) => dispose()));
    })());
  }
}
