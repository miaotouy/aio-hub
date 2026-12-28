// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  matchesGenerationOutput,
  mergeGenerationSession,
  ownedGenerationOutput,
} from "./generation-merge";
import { executionNodes } from "./execution-nodes";
import { generationCheckpointSession } from "./generation-preparation";
import { followGenerationQueue, resolveComposerPosition } from "./generation-queue";
import { settleGenerationToolCalls } from "./generation-tool-status";
import type { SessionRepository } from "./repository";
import type { ChatGenerationSeed } from "./generation-journal";
import type { GenerationOwnedOutput } from "./generation-merge";
import type { SessionDocument } from "../../shared/runtime/sessions";
import type {
  NativeToolPreview,
  ChatGenerationCursor,
  ChatGenerationCommand,
  ChatGenerationReceipt,
  ChatGenerationSnapshot,
  ChatGenerationStatus,
} from "../../shared/runtime/chat-generation";
import type { RequestContextUsage } from "../../shared/chat/context-usage";
import type { ChatSessionDetail } from "../../shared/chat/session";
import type { ChatStreamDelta } from "./execution/response-handler";
import { fail, normalizeDocument, sessionIndex } from "./document";
import { waitForOwnerOperation } from "../../utils/waitForOwnerOperation";
import { callLogLabel, type CallContext } from "../../shared/runtime/call-logs";
import type {
  SpeedTask,
  SpeedToolStep,
} from "../../shared/runtime/speed-statistics";
import { createModuleLogger } from "../logging";
const logger = createModuleLogger("backend/chat/generation-sessions");
const terminal = (run: ChatGenerationSnapshot) =>
  ["completed", "cancelled", "error", "interrupted"].includes(run.status);
const code = (error: unknown) =>
  error && typeof error === "object" && "code" in error
    ? String(error.code)
    : undefined;
const message = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).slice(0, 4096);
type Cleanup = () => void | Promise<void>;
/** Preserve live node identities and the lane's reading links while refreshing accepted content. */
function refreshSession(
  session: SessionDocument,
  incomingSession: SessionDocument
) {
  // Refresh content in place: executors retain live node references and branch selection.
  const activeLeafId = session.activeLeafId;
  for (const id of Object.keys(session.nodes)) {
    if (!incomingSession.nodes[id]) delete session.nodes[id];
  }
  for (const [id, incoming] of Object.entries(incomingSession.nodes)) {
    const existing = session.nodes[id];
    if (!existing) {
      session.nodes[id] = incoming;
      continue;
    }
    const selected = existing.lastSelectedChildId;
    for (const key of Object.keys(existing))
      delete (existing as unknown as Record<string, unknown>)[key];
    Object.assign(existing, incoming);
    if (selected && existing.childrenIds.includes(selected))
      existing.lastSelectedChildId = selected;
  }
  const nodes = session.nodes;
  for (const key of Object.keys(session))
    delete (session as unknown as Record<string, unknown>)[key];
  Object.assign(session, incomingSession, {
    nodes,
    activeLeafId: nodes[activeLeafId]
      ? activeLeafId
      : incomingSession.rootNodeId,
  });
}
export interface GenerationPreparation {
  signal: AbortSignal;
  targetNodeId: string;
  defer(cleanup: Cleanup): void;
}
export interface ChatSpeedPort {
  startSpeedTask(task: SpeedTask): void;
  finishSpeedTask(task: SpeedTask): void;
  recordSpeedTool(taskId: string, step: SpeedToolStep): void;
}
type SpeedOrigin = NonNullable<CallContext["speedTask"]>;
interface Lane {
  nativeToolPreview?: NativeToolPreview;
  preparation?: string;
  speed?: { origin: SpeedOrigin; task?: SpeedTask };
  run: ChatGenerationSnapshot;
  contextUsage?: RequestContextUsage;
  session: SessionDocument;
  /** Present only during a batch that requests original messages. */
  observeHistory?: (session: ChatSessionDetail) => void;
  /** Last submitted view; it intentionally excludes concurrent sibling additions. */
  base: SessionDocument;
  output: Record<string, GenerationOwnedOutput>;
  controller: AbortController;
  cleanups: Cleanup[];
  beforeStops: Array<() => void>;
  ending: boolean;
  disposed?: Promise<void>;
  failure?: unknown;
}
export interface ChatGenerationSessionScope {
  readonly receipt: ChatGenerationReceipt;
  readonly snapshot: ChatGenerationSnapshot;
  readonly session: SessionDocument;
  observeHistory(observer?: (session: ChatSessionDetail) => void): void;
  readonly abortController: AbortController;
  readonly signal: AbortSignal;
  readonly speedTask?: SpeedOrigin;
  recordSpeedTool(step: SpeedToolStep): void;
  reportNativeToolPreview(preview?: NativeToolPreview): void;
  reportContextUsage(usage: RequestContextUsage): void;
  reportPreparation(message?: string): void;
  start(): Promise<void>;
  setWaitingApproval(waiting: boolean): Promise<void>;
  refreshSession(): Promise<void>;
  persistSession(session: ChatSessionDetail): Promise<void>;
  replaceOutput(session: ChatSessionDetail, nodeIds: string[]): Promise<void>;
  append(delta: ChatStreamDelta): Promise<void>;
  publishDelta(delta: ChatStreamDelta): void;
  compactStreams(): Promise<void>;
  flush(): Promise<void>;
  finish(status: "completed" | "error", error?: string): Promise<void>;
  cancel(): Promise<void>;
  beforeStop(flush: () => void): void;
  defer(cleanup: Cleanup): void;
}
/** Internal persistence/lifetime owner for full orchestration; model and tool work lives outside its commit queue. */
export class ChatGenerationSessionRuntime {
  private readonly queues = new Map<string, Promise<unknown>>();
  private readonly lanes = new Map<string, Lane>();
  private readonly scopes = new Map<string, ChatGenerationSessionScope>();
  private readonly resourceDrains = new Set<Promise<void>>();
  private readonly lifetime = new AbortController();
  private stopping?: Promise<void>;
  private restoring = false;
  async withRepositoryRestore<T>(action: () => Promise<T>): Promise<T> {
    if (this.stopping) fail("CHAT_GENERATION_STOPPED", "聊天后台正在退出");
    if (
      this.restoring ||
      this.queues.size ||
      this.lanes.size ||
      this.releasing.size ||
      this.resourceDrains.size
    )
      fail("REPOSITORY_CHAT_ACTIVE", "请先停止聊天生成，再导入配置");
    this.restoring = true;
    try {
      return await action();
    } finally {
      this.restoring = false;
    }
  }
  private releasing = new Map<string, Lane>();
  /** Terminal tool results remain leased until their parent generation releases its resources. */
  usesToolResults(generationId: string) {
    return this.lanes.has(generationId) || this.releasing.has(generationId);
  }
  resourceRuns(sessionId: string) {
    return [...this.lanes.values(), ...this.releasing.values()]
      .filter((lane) => lane.run.sessionId === sessionId)
      .map(({ run }) => ({
        id: run.id,
        nodeIds: [
          ...run.nodeIds,
          ...(run.deferredAssistant ? (run.inputNodeIds ?? []) : []),
        ],
      }));
  }
  private released = new Set<() => void>();
  onReleased(listener: () => void) {
    this.released.add(listener);
    return () => this.released.delete(listener);
  }
  constructor(
    private readonly repository: SessionRepository,
    private readonly ready: () => Promise<void> = async () => {},
    private readonly speed: () => ChatSpeedPort | undefined = () => undefined
  ) {}
  private serial<T>(id: string, action: () => Promise<T>): Promise<T> {
    const next = (this.queues.get(id) ?? Promise.resolve())
      .catch(() => {})
      .then(action);
    this.queues.set(id, next);
    void next
      .finally(() => {
        if (this.queues.get(id) === next) this.queues.delete(id);
      })
      .catch(() => {});
    return next;
  }
  getScope(id: string) {
    return this.scopes.get(id);
  }
  async accept(
    command: ChatGenerationCommand,
    prepare: (
      session: SessionDocument,
      context: GenerationPreparation
    ) => Promise<ChatGenerationSeed>,
    parentSpeedTask?: SpeedOrigin
  ): Promise<ChatGenerationReceipt> {
    if (this.stopping) fail("CHAT_GENERATION_STOPPED", "聊天后台正在退出");
    if (this.restoring)
      fail("REPOSITORY_RESTORING", "配置正在恢复，请稍后重试发送");
    const startedAt = Date.now();
    const origin = performance.now();
    command = structuredClone(command);
    return this.serial(command.sessionId, async () => {
      await this.ready();
      this.lifetime.signal.throwIfAborted();
      const journal = this.repository.generations;
      try {
        return await journal.accept(command, undefined, journal.ownerId);
      } catch (error) {
        if (code(error) !== "CHAT_GENERATION_NOT_PREPARED") throw error;
      }
      const saved = await this.repository.get(command.sessionId);
      if (!saved) fail("SESSION_NOT_FOUND", "会话已删除或尚未保存");
      const document = { ...saved.index, ...saved.detail };
      const composerPosition = resolveComposerPosition(command, document);
      const controller = new AbortController();
      const signal = AbortSignal.any([controller.signal, this.lifetime.signal]);
      const cleanups: Cleanup[] = [];
      const defer = (cleanup: Cleanup) => {
        if (signal.aborted)
          void Promise.resolve()
            .then(cleanup)
            .catch((error) => logger.warn("迟到生成资源释放失败", error));
        else cleanups.push(cleanup);
      };
      let transferred = false;
      try {
        const prepared = await waitForOwnerOperation(
          () =>
            prepare(structuredClone(document), {
              targetNodeId:
                composerPosition?.targetNodeId ?? command.targetNodeId,
              signal,
              defer,
            }),
          signal
        );
        signal.throwIfAborted();
        const seed = structuredClone(prepared);
        if (composerPosition) seed.composerPosition = composerPosition;
        const receipt = await journal.accept(command, seed, journal.ownerId);
        const run = await journal.get(receipt.id);
        if (terminal(run)) return receipt;
        const groupedLane = this.lanes.get(run.id);
        if (groupedLane) {
          if (run.pendingBranch) {
            groupedLane.run = run;
            return receipt;
          }
          const accepted = (await this.repository.get(run.sessionId))!;
          const document = { ...accepted.index, ...accepted.detail };
          groupedLane.run = run;
          groupedLane.base = normalizeDocument(document);
          for (const id of run.nodeIds)
            groupedLane.output[id] ??= ownedGenerationOutput(
              document.nodes[id]
            );
          if (run.deferredAssistant) {
            const reserved = groupedLane.session.nodes[run.assistantNodeId];
            reserved.parentId =
              seed.session.nodes[seed.assistantNodeId].parentId;
            executionNodes.addNodeToSession(
              document,
              structuredClone(reserved)
            );
            executionNodes.updateActiveLeaf(document, reserved.id);
          }
          refreshSession(groupedLane.session, document);
          return receipt;
        }
        seed.session.history = saved.detail.history;
        seed.session.historyIndex = saved.detail.historyIndex;
        const base = normalizeDocument(
          run.pendingBranch
            ? { ...saved.index, ...saved.detail }
            : run.deferredAssistant
              ? generationCheckpointSession(seed.session, [
                  ...Object.keys(saved.detail.nodes),
                  ...run.nodeIds,
                ])
              : seed.session
        );
        const session = {
          ...structuredClone(run.pendingBranch ? base : seed.session),
          ...sessionIndex(base, run.sessionRevision),
        };
        const port = this.speed();
        const assistant = session.nodes[run.assistantNodeId];
        const task: SpeedTask | undefined =
          port && !parentSpeedTask
            ? {
                id: run.id,
                moduleId: seed.subAgentOwner ? "sub-agent" : "llm-chat",
                agentId: callLogLabel(run.binding.agentId),
                agentName: callLogLabel(
                  assistant?.metadata?.agentDisplayName ??
                    assistant?.metadata?.agentName
                ),
                startedAt,
                status: "running",
              }
            : undefined;
        if (task) port?.startSpeedTask(task);
        const lane: Lane = {
          speed: port
            ? { origin: parentSpeedTask ?? { id: run.id, origin }, task }
            : undefined,
          run,
          base,
          session,
          controller,
          cleanups,
          beforeStops: [],
          output: Object.create(null),
          ending: false,
        };
        for (const id of run.nodeIds)
          lane.output[id] = ownedGenerationOutput(base.nodes[id]);
        if (this.lifetime.signal.aborted)
          controller.abort(this.lifetime.signal.reason);
        this.lanes.set(run.id, lane);
        this.scopes.set(run.id, this.scope(lane));
        transferred = true;
        return receipt;
      } finally {
        this.refreshRemote(command.sessionId);
        if (!transferred) {
          controller.abort();
          await Promise.allSettled(
            cleanups.map((cleanup) => Promise.resolve().then(cleanup))
          );
        }
      }
    });
  }
  private ensure(lane: Lane) {
    if (terminal(lane.run))
      fail("CHAT_GENERATION_TERMINAL", "生成任务已结束，请读取最新结果");
  }
  private admit(lane: Lane) {
    this.ensure(lane);
    if (lane.ending || lane.controller.signal.aborted)
      fail("CHAT_GENERATION_TERMINAL", "生成任务正在结束");
  }
  private release(lane: Lane) {
    if (lane.disposed) return;
    const task = lane.speed?.task;
    if (task)
      this.speed()?.finishSpeedTask({
        ...task,
        durationMs: performance.now() - lane.speed!.origin.origin,
        status:
          lane.run.status === "completed"
            ? "succeeded"
            : lane.run.status === "cancelled"
              ? "cancelled"
              : lane.run.status === "interrupted"
                ? "interrupted"
                : "failed",
      });
    this.releasing.set(lane.run.id, lane);
    lane.controller.abort();
    this.lanes.delete(lane.run.id);
    this.refreshRemote(lane.run.sessionId);
    this.scopes.delete(lane.run.id);
    const cleanups = lane.cleanups.splice(0);
    // Resource disposal may flush a response handler. It must run outside the commit queue.
    const tail = this.queues.get(lane.run.sessionId);
    const drain = Promise.resolve(tail)
      .catch(() => {})
      .then(async () => {
        const results = await Promise.allSettled(
          cleanups.map((cleanup) => Promise.resolve().then(cleanup))
        );
        for (const result of results)
          if (result.status === "rejected")
            logger.warn("生成资源释放失败", result.reason);
      });
    lane.disposed = drain;
    this.resourceDrains.add(drain);
    void drain
      .finally(() => {
        this.resourceDrains.delete(drain);
        this.releasing.delete(lane.run.id);
        for (const listener of this.released) {
          try {
            listener();
          } catch (error) {
            logger.warn("生成释放通知失败", error);
          }
        }
      })
      .catch(() => {});
  }
  private async failed(lane: Lane, error: unknown) {
    lane.failure ??= error;
    lane.controller.abort();
    lane.ending = true;
    try {
      lane.run = await this.repository.generations.seal(
        lane.run.id,
        lane.run.ownerId,
        "error",
        message(error)
      );
    } finally {
      this.release(lane);
    }
  }
  private nodeIds(lane: Lane, draft: SessionDocument): string[] {
    const ids = new Set(lane.run.nodeIds);
    const added = Object.values(draft.nodes).filter(
      (node) =>
        !Object.prototype.hasOwnProperty.call(lane.base.nodes, node.id) &&
        !node.metadata?.isCompressionNode &&
        ["assistant", "tool"].includes(node.role)
    );
    while (added.length) {
      const belongsToLane = (parentId: string | null) => {
        const seen = new Set<string>();
        while (parentId && !seen.has(parentId)) {
          if (ids.has(parentId)) return true;
          seen.add(parentId);
          const parent = draft.nodes[parentId];
          if (!parent?.metadata?.isCompressionNode) return false;
          parentId = parent.parentId;
        }
        return false;
      };
      const index = added.findIndex(
        (node) =>
          node.id === lane.run.assistantNodeId || belongsToLane(node.parentId)
      );
      if (index < 0)
        fail(
          "CHAT_GENERATION_NODE_OWNERSHIP",
          "生成新增消息需要连接到本次生成分支"
        );
      ids.add(added.splice(index, 1)[0].id);
    }
    return [...ids];
  }
  private async save(
    lane: Lane,
    draft: SessionDocument,
    status?: ChatGenerationStatus,
    error?: string,
    replaceOutputNodes?: string[]
  ) {
    this.ensure(lane);
    draft = generationCheckpointSession(
      draft,
      [...Object.keys(lane.base.nodes), ...lane.run.nodeIds],
      status === "cancelled" || status === "interrupted"
    );
    try {
      const accepted = await this.repository.generations.checkpointSession({
        id: lane.run.id,
        expectedRevision: lane.run.revision,
        expectedSessionRevision: lane.run.sessionRevision,
        ownerId: lane.run.ownerId,
        session: draft,
        rebaseFrom: lane.base,
        expectedOutput: lane.output,
        nodeIds: this.nodeIds(lane, draft),
        ...(status ? { status } : {}),
        ...(error === undefined ? {} : { error }),
        ...(replaceOutputNodes === undefined ? {} : { replaceOutputNodes }),
      });
      lane.run = accepted.snapshot;
      lane.observeHistory?.(accepted.session!);
      // The same checkpoint publishes the assistant requests and their tool child.
      const preview = lane.nativeToolPreview;
      if (
        preview &&
        lane.run.nodeIds.at(-1) !== preview.nodeId &&
        accepted.session!.nodes[preview.nodeId]?.metadata?.toolCallsRequested?.length
      )
        lane.nativeToolPreview = undefined;
      lane.base = normalizeDocument(draft);
      for (const id of lane.run.nodeIds) {
        const node = accepted.session!.nodes[id];
        lane.output[id] = ownedGenerationOutput(node);
      }
      lane.session.repositoryRevision = lane.run.sessionRevision;
    } catch (error) {
      if (code(error) === "COMPRESSION_SOURCE_CHANGED") throw error;
      await this.failed(lane, error);
      throw error;
    }
  }
  private scope(lane: Lane): ChatGenerationSessionScope {
    const persist = (
      input: ChatSessionDetail,
      status?: ChatGenerationStatus,
      replaceOutputNodes?: string[]
    ) => {
      this.admit(lane);
      const draft = JSON.parse(
        JSON.stringify({ ...lane.session, ...input })
      ) as SessionDocument;
      return this.serial(lane.run.sessionId, async () => {
        await this.save(lane, draft, status, undefined, replaceOutputNodes);
        input.repositoryRevision = lane.run.sessionRevision;
      });
    };
    const append = (delta: ChatStreamDelta) => {
      this.admit(lane);
      delta = { ...delta };
      if (delta.sessionId !== lane.run.sessionId)
        fail("INVALID_CHAT_GENERATION", "生成增量所属会话无效");
      return this.serial(lane.run.sessionId, async () => {
        this.ensure(lane);
        try {
          const publish = async (update: ChatStreamDelta["update"]) => {
            lane.run = await this.repository.generations.append({
              id: lane.run.id,
              expectedRevision: lane.run.revision,
              ownerId: lane.run.ownerId,
              nodeId: delta.nodeId,
              update,
            });
          };
          if (delta.update.type !== "part-delta") {
            await publish(delta.update);
          } else {
            const update = delta.update;
            let index = 0;
            while (index < update.delta.length) {
              let end = Math.min(update.delta.length, index + 8192);
              if (
                end < update.delta.length &&
                /[\uD800-\uDBFF]/.test(update.delta[end - 1]) &&
                /[\uDC00-\uDFFF]/.test(update.delta[end])
              )
                end--;
              await publish({
                ...update,
                offset: update.offset + index,
                delta: update.delta.slice(index, end),
              });
              index = end;
            }
          }
        } catch (error) {
          await this.failed(lane, error);
          throw error;
        }
      });
    };
    return {
      receipt: {
        id: lane.run.id,
        operationId: lane.run.operationId,
        sessionId: lane.run.sessionId,
        assistantNodeId: lane.run.assistantNodeId,
        ...(lane.run.userNodeId ? { userNodeId: lane.run.userNodeId } : {}),
        acceptedSessionRevision: lane.run.acceptedSessionRevision,
        acceptedAt: lane.run.acceptedAt,
      },
      get snapshot() {
        return structuredClone(lane.run);
      },
      session: lane.session,
      observeHistory(observer) {
        lane.observeHistory = observer;
      },
      abortController: lane.controller,
      signal: lane.controller.signal,
      reportNativeToolPreview: (preview) => {
        if (lane.ending || (!preview && !lane.nativeToolPreview)) return;
        lane.nativeToolPreview = preview;
        this.repository.generations.notifyChanged(lane.run.id);
      },
      reportContextUsage: (usage) => {
        if (!lane.ending) lane.contextUsage = usage;
      },
      reportPreparation: (message) => {
        if (!lane.ending) lane.preparation = message;
      },
      start: () => {
        this.admit(lane);
        return this.serial(lane.run.sessionId, async () => {
          this.admit(lane);
          if (lane.run.status !== "queued")
            fail("CHAT_GENERATION_BUSY", "生成任务已开始");
          // A newly accepted send already published the user turn. Its reserved
          // assistant stays private until beforeRequest, so only status changes.
          const run = lane.run;
          const reserved = lane.session.nodes[run.assistantNodeId];
          if (
            run.deferredAssistant &&
            !run.pendingBranch &&
            !run.blockedBy?.length &&
            !run.nodeIds.length &&
            reserved?.metadata?.waitingPhase === "preparing"
          ) {
            try {
              lane.run = await this.repository.generations.checkpoint({
                id: run.id,
                expectedRevision: run.revision,
                expectedSessionRevision: run.sessionRevision,
                ownerId: run.ownerId,
                status: "running",
              });
              reserved.status = "waiting";
              delete reserved.metadata.isQueued;
              return;
            } catch (error) {
              // Concurrent edits still need the normal branch merge below.
              if (code(error) !== "SESSION_REVISION_CONFLICT") throw error;
            }
          }
          const saved = await this.repository.get(lane.run.sessionId);
          if (!saved) fail("SESSION_NOT_FOUND", "会话已删除");
          if (lane.run.pendingBranch) {
            const { run, document } =
              await this.repository.generations.admitPending(
                lane.run.id,
                lane.base
              );
            lane.run = run;
            lane.base = normalizeDocument(
              generationCheckpointSession(
                document,
                Object.keys(document.nodes).filter(
                  (nodeId) => nodeId !== run.assistantNodeId
                )
              )
            );
            refreshSession(lane.session, document);
            executionNodes.updateActiveLeaf(lane.session, run.assistantNodeId);
            for (const id of run.nodeIds)
              lane.output[id] = ownedGenerationOutput(document.nodes[id]);
            return;
          }
          const latest = normalizeDocument({ ...saved.index, ...saved.detail });
          const merged = mergeGenerationSession(
            lane.base,
            lane.session,
            latest,
            lane.output
          );
          if (lane.run.blockedBy?.length) {
            const dependencies = await this.repository.generations.dependencies(
              lane.run.blockedBy
            );
            followGenerationQueue(
              merged,
              lane.base,
              lane.run.assistantNodeId,
              dependencies
            );
          }
          refreshSession(lane.session, merged);
          lane.base = latest;
          const assistant = lane.session.nodes[lane.run.assistantNodeId];
          assistant.status = "waiting";
          if (assistant.metadata) delete assistant.metadata.isQueued;
          await this.save(lane, lane.session, "running");
        });
      },
      setWaitingApproval: (waiting) =>
        persist(lane.session, waiting ? "waitingApproval" : "running"),
      persistSession: (input) => persist(input),
      refreshSession: () =>
        this.serial(lane.run.sessionId, async () => {
          this.admit(lane);
          const saved = await this.repository.get(lane.run.sessionId);
          this.admit(lane);
          if (!saved) fail("SESSION_NOT_FOUND", "会话已删除");
          const latest = normalizeDocument({ ...saved.index, ...saved.detail });
          const merged = mergeGenerationSession(
            lane.base,
            lane.session,
            latest,
            lane.output
          );
          refreshSession(lane.session, merged);
          lane.base = latest;
        }),
      replaceOutput: (input, nodeIds) =>
        persist(input, undefined, [...nodeIds]),
      append,
      compactStreams: () => {
        this.admit(lane);
        return this.serial(lane.run.sessionId, async () => {
          const { id, revision, ownerId } = lane.run;
          await this.repository.generations.compactStreams(id, revision, ownerId);
        });
      },
      publishDelta: (delta) => {
        if (!lane.ending && !lane.controller.signal.aborted) {
          try {
            void append(delta).catch((error) => {
              lane.failure ??= error;
            });
          } catch (error) {
            lane.failure ??= error;
          }
        }
      },
      flush: async () => {
        let previous;
        do {
          previous = this.queues.get(lane.run.sessionId);
          await previous?.catch(() => {});
        } while (previous !== this.queues.get(lane.run.sessionId));
        if (lane.failure) throw lane.failure;
      },
      speedTask: lane.speed?.origin,
      recordSpeedTool: (step) => {
        if (lane.speed)
          this.speed()?.recordSpeedTool(lane.speed.origin.id, step);
      },
      finish: (status, error) => this.settle(lane, status, error),
      cancel: () => this.settle(lane, "cancelled", "已取消"),
      beforeStop: (flush) => {
        this.admit(lane);
        lane.beforeStops.push(flush);
      },
      defer: (cleanup) => {
        if (lane.ending || terminal(lane.run))
          void Promise.resolve()
            .then(cleanup)
            .catch((error) => logger.warn("迟到生成资源释放失败", error));
        else lane.cleanups.push(cleanup);
      },
    };
  }
  async list(sessionId?: string, activeOnly = false) {
    await this.ready();
    return this.repository.generations.list(sessionId, activeOnly);
  }
  async read(id: string, cursor?: ChatGenerationCursor) {
    await this.ready();
    // A read already in flight may return the revision just before handoff.
    const previousLane = this.lanes.get(id);
    const previousPreview = previousLane?.nativeToolPreview;
    const read = await this.repository.generations.read(id, cursor);
    const lane = this.lanes.get(id);
    if (lane && !lane.ending && lane.preparation)
      read.preparation = lane.preparation;
    if (lane && !lane.ending && lane.contextUsage)
      read.contextUsage = structuredClone(lane.contextUsage);
    if (!terminal(read.snapshot)) {
      const tail = read.snapshot.nodeIds.at(-1);
      const current = lane?.nativeToolPreview;
      if (current && current.nodeId === tail)
        read.nativeToolPreview = structuredClone(current);
      else if (
        previousPreview &&
        previousPreview.nodeId === tail &&
        previousLane &&
        read.snapshot.revision < previousLane.run.revision
      )
        read.nativeToolPreview = structuredClone(previousPreview);
    }
    if (lane && !lane.ending) {
      read.usage = read.snapshot.nodeIds.flatMap((nodeId) => {
        const metadata = lane.session.nodes[nodeId]?.metadata;
        return metadata?.providerUsage && metadata.usageIncomplete === true
          ? [{
              nodeId,
              providerUsage: structuredClone(metadata.providerUsage),
              incomplete: true,
            }]
          : [];
      });
    }
    return read;
  }
  async setSilent(id: string, isSilent: boolean) {
    await this.ready();
    const run = await this.repository.generations.get(id);
    return this.serial(run.sessionId, async () => {
      const lane = this.lanes.get(id);
      if (!lane || lane.ending)
        fail("CHAT_GENERATION_FINISHED", "本次生成已结束，请查看工具结果");
      this.admit(lane);
      lane.run = await this.repository.generations.setSilent(id, isSilent);
      return structuredClone(lane.run);
    });
  }
  async start(id: string) {
    await this.ready();
    const run = await this.repository.generations.get(id);
    return this.serial(run.sessionId, async () => {
      const resumed = await this.repository.generations.start(id);
      const lane = this.lanes.get(id);
      if (lane) lane.run = resumed;
      this.refreshRemote(run.sessionId);
      return resumed;
    });
  }
  async changeQueue(
    id: string,
    action: "interject" | "wait" | "remove",
    inputId?: string
  ) {
    const saved = await this.repository.generations.get(id);
    return this.serial(saved.sessionId, async () => {
      const lane = this.lanes.get(id);
      const dismiss =
        action === "remove" &&
        (saved.status === "error" || saved.status === "interrupted");
      if ((!lane || lane.ending) && !dismiss)
        fail("CHAT_QUEUE_MOVED", "这条消息已开始处理");
      const run = await this.repository.generations.editPending(
        id,
        (record) => {
          const pending = record.pendingBranch!;
          if (action !== "remove") {
            if (
              action === "interject" &&
              !pending.localHandoff &&
              !this.remoteFor(record)
            )
              fail("CHAT_QUEUE_NO_BOUNDARY", "当前回复没有可接续的工具步骤");
            if (record.awaitingStart)
              fail("CHAT_QUEUE_HELD", "请先启动手动排队的回复");
            pending.interject = action === "interject";
          } else {
            const index = pending.entries.findIndex(
              (e) => e.user.id === inputId
            );
            if (index < 0) fail("CHAT_QUEUE_MOVED", "这条消息已移出队列");
            pending.entries.splice(index, 1);
            record.inputNodeIds = pending.entries.map((e) => e.user.id);
            if (!pending.entries.length) {
              record.status = "cancelled";
              delete record.awaitingStart;
              delete record.pendingBranch;
            }
          }
        },
        dismiss
      );
      if (!lane) return run;
      lane.run = run;
      this.refreshRemote(run.sessionId);
      if (terminal(run)) {
        lane.ending = true;
        lane.controller.abort();
        this.release(lane);
      }
      return run;
    });
  }
  private readonly remote = new Map<
    string,
    { sessionId: string; demand: (value: boolean) => void }
  >();
  private remoteFor(run: ChatGenerationSnapshot) {
    return run.blockedBy?.find(
      (id) => this.remote.has(id) && this.handoffHead(id)?.run.id === run.id
    );
  }
  /** Keep network controls out of the session write queue. Capability is scoped to one physical request. */
  observeRemoteHandoff(
    id: string,
    sessionId: string,
    demand: (value: boolean) => void
  ) {
    const slot = { sessionId, demand };
    this.remote.set(id, slot);
    this.refreshRemote(sessionId);
    return () => {
      if (this.remote.get(id) === slot) {
        this.remote.delete(id);
        this.refreshRemote(sessionId, true);
      }
    };
  }
  private refreshRemote(sessionId: string, closing = false) {
    if (!closing && !this.remote.size) return;
    void this.serial(sessionId, async () => {
      for (const [id, slot] of this.remote)
        if (slot.sessionId === sessionId)
          slot.demand(!!this.handoffHead(id)?.run.pendingBranch?.interject);
      for (const lane of this.lanes.values()) {
        const p = lane.run.pendingBranch;
        if (!p || p.claimed || lane.ending || lane.run.sessionId !== sessionId)
          continue;
        const available = !!this.remoteFor(lane.run);
        if (available !== !!p.remoteHandoff)
          lane.run = await this.repository.generations.editPending(
            lane.run.id,
            (r) => {
              if (available) r.pendingBranch!.remoteHandoff = true;
              else delete r.pendingBranch!.remoteHandoff;
            }
          );
      }
    }).catch((error) => logger.warn("VCP 插话状态更新失败", error));
  }
  private handoffHead(id: string) {
    const dependents = [...this.lanes.values()].filter(
      (l) => !l.ending && l.run.blockedBy?.includes(id)
    );
    const first = dependents[0];
    const owner = this.lanes.get(id)?.run;
    if (
      !owner ||
      !first?.run.pendingBranch ||
      first.run.pendingBranch.claimed ||
      first.run.awaitingStart ||
      (!owner.nodeIds.includes(first.run.pendingBranch.targetId) &&
        first.run.branchAnchorId !== owner.branchAnchorId) ||
      dependents.some(
        (l) =>
          !l.run.pendingBranch ||
          l.run.branchAnchorId !== first.run.branchAnchorId
      ) ||
      first.run.blockedBy?.some((dep) => dep !== id && this.lanes.has(dep))
    )
      return undefined;
    return first;
  }
  async claimToolHandoff(id: string, sessionId: string) {
    return this.serial(sessionId, async () => {
      const first = this.handoffHead(id);
      if (!first?.run.pendingBranch?.interject) return false;
      first.run = await this.repository.generations.editPending(
        first.run.id,
        (r) => {
          r.pendingBranch!.claimed = true;
        }
      );
      return true;
    });
  }
  async stopAtRemoteBoundary(
    id: string,
    sessionId: string,
    current: () => boolean,
    stop: () => Promise<boolean>,
    compact?: () => Promise<boolean>
  ) {
    const dispatch = await this.serial(sessionId, async () => {
      const first = this.handoffHead(id);
      if (!current()) return;
      if (!first?.run.pendingBranch?.interject)
        return compact
          ? { lane: undefined, sent: true, ack: compact() }
          : undefined;
      first.run = await this.repository.generations.editPending(
        first.run.id,
        (r) => {
          r.pendingBranch!.claimed = true;
        }
      );
      const sent = current();
      return { lane: first, sent, ack: sent ? stop() : Promise.resolve(false) };
    });
    if (!dispatch) return false;
    if (await dispatch.ack) return true;
    if (!dispatch.lane) return false;
    // After a sent Stop without an ACK, leave the next reply parked for an explicit start.
    await this.serial(sessionId, async () => {
      const lane = dispatch.lane;
      if (
        this.lanes.get(lane.run.id) === lane &&
        lane.run.pendingBranch?.claimed &&
        !lane.ending
      ) {
        lane.run = await this.repository.generations.editPending(
          lane.run.id,
          (r) => {
            delete r.pendingBranch!.claimed;
            if (dispatch.sent) {
              r.awaitingStart = true;
              r.pendingBranch!.stopUnconfirmed = true;
              delete r.pendingBranch!.interject;
            }
          },
          false,
          true
        );
      }
    });
    return false;
  }
  async cancel(id: string) {
    await this.ready();
    const scope = this.scopes.get(id);
    if (scope) await scope.cancel();
    else await this.repository.generations.cancel(id);
  }
  /** Public session commands reconcile accepted edits without changing their successful receipts. */
  async reconcile(sessionId?: string) {
    const active = [...this.lanes.values()].filter(
      (lane) => !sessionId || lane.run.sessionId === sessionId
    );
    await Promise.all(
      active.map((lane) =>
        this.serial(lane.run.sessionId, async () => {
          if (terminal(lane.run)) return;
          try {
            const run = await this.repository.generations.get(lane.run.id);
            if (terminal(run)) {
              lane.run = run;
              this.release(lane);
              return;
            }
            const saved = await this.repository.get(lane.run.sessionId);
            // Public edits may arrive while a tool in the same batch awaits approval.
            if (saved) lane.observeHistory?.(saved.detail);
            if (
              !saved ||
              Object.entries(lane.output).some(([id, output]) => {
                const node = saved.detail.nodes[id];
                return !matchesGenerationOutput(node, output);
              })
            )
              await this.failed(
                lane,
                Object.assign(new Error("生成消息已被编辑，请重新发起生成"), {
                  code: "CHAT_GENERATION_EDIT_CONFLICT",
                })
              );
          } catch (error) {
            logger.warn("生成会话协调失败", error);
            lane.controller.abort();
          }
        })
      )
    );
  }
  private flushBeforeStop(lane: Lane) {
    for (const flush of lane.beforeStops.splice(0)) {
      try {
        flush();
      } catch (error) {
        logger.warn("生成缓冲收尾失败", error);
      }
    }
  }
  private settle(
    lane: Lane,
    status: "completed" | "error" | "cancelled" | "interrupted",
    error?: string
  ): Promise<void> {
    if (terminal(lane.run))
      return lane.failure
        ? Promise.reject(lane.failure)
        : (lane.disposed ?? Promise.resolve());
    this.flushBeforeStop(lane);
    lane.ending = true;
    if (status !== "completed") lane.controller.abort();
    const draft = JSON.parse(JSON.stringify(lane.session)) as SessionDocument;
    return this.serial(lane.run.sessionId, async () => {
      if (terminal(lane.run)) {
        if (lane.failure) throw lane.failure;
        return;
      }
      try {
        if (lane.run.pendingBranch && status !== "completed") {
          lane.run = await this.repository.generations.seal(
            lane.run.id,
            lane.run.ownerId,
            status,
            error ?? "已取消"
          );
          return;
        }
        for (const id of this.nodeIds(lane, draft)) {
          const node = draft.nodes[id];
          if (!node || node.status === "complete") continue;
          if (["waiting", "generating", "queued"].includes(node.status ?? "")) {
            node.status = status === "completed" ? "complete" : "error";
            if (node.metadata) delete node.metadata.isQueued;
            if (status !== "completed")
              (node.metadata ??= {}).error = error ?? "已取消";
          }
          if (status !== "completed")
            settleGenerationToolCalls(
              node,
              status,
              error ?? "已取消",
              node.parentId ? draft.nodes[node.parentId] : undefined
            );
        }
        await this.save(lane, draft, status, error);
      } catch (failure) {
        if (!terminal(lane.run)) await this.failed(lane, failure);
        throw failure;
      } finally {
        this.release(lane);
      }
    }).then(() => lane.disposed);
  }
  shutdown(reason?: "restart"): Promise<void> {
    if (this.stopping) return this.stopping;
    this.lifetime.abort();
    return (this.stopping = (async () => {
      // Capture terminal drafts before abort handlers can close partial nodes as complete.
      // Already admitted writes remain ordered ahead of these terminal checkpoints.
      const interrupt = (lane: Lane) =>
        this.settle(
          lane,
          "interrupted",
          reason === "restart"
            ? "后台已重启，本次生成已中断"
            : "应用已退出，本次生成已中断"
        );
      const settling = Promise.allSettled(
        [...this.lanes.values()].map(interrupt)
      );
      // A storage acknowledgement can still publish an accepted lane during shutdown.
      await Promise.allSettled(this.queues.values());
      await Promise.allSettled([
        settling,
        ...[...this.lanes.values()]
          .filter((lane) => !lane.ending)
          .map(interrupt),
      ]);
      await Promise.allSettled(this.queues.values());
      await Promise.allSettled(this.resourceDrains);
    })());
  }
}
