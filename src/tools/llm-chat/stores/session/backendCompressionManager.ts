// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { shallowReactive, type Ref } from "vue";
import { backendChatCompressionClient } from "@/services/backend-chat-compression-client";
import { backendSessionsClient } from "@/services/backend-sessions-client";
import { useLlmChatUiState } from "../../composables/ui/useLlmChatUiState";
import { useChatStorageSeparated } from "../../composables/storage/useChatStorageSeparated";
import { sessionReadBase } from "../../composables/storage/runtimeSessionView";
import { isSessionVolatile } from "../../composables/session/useSessionManager";
import { createModuleLogger } from "@/utils/logger";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { customMessage } from "@/utils/customMessage";
import type { ChatCompressionSnapshot } from "@/shared/runtime/chat-compression";
import type {
  ChatSessionDetail,
  ChatSessionIndex,
} from "../../../../shared/chat/session";
import type {
  CompressionResult,
  ContextCompressionTaskView,
} from "../../../../shared/chat/types/contextCompression";
const logger = createModuleLogger("llm-chat/backend-compression");
const errors = createModuleErrorHandler("llm-chat/backend-compression");
interface State {
  sessionIndexMap: Ref<Map<string, ChatSessionIndex>>;
  sessionDetailMap: Ref<Map<string, ChatSessionDetail>>;
}
interface Ports {
  client?: typeof backendChatCompressionClient;
  sessions?: Pick<typeof backendSessionsClient, "get" | "readChanges">;
  storage?: Pick<
    ReturnType<typeof useChatStorageSeparated>,
    "flushSession" | "applyRuntimeSession"
  >;
  getAgentId?: () => string | null;
  isVolatile?: (id: string) => boolean;
  refreshStats?: () => void;
  refreshDetached?: (
    id: string,
    minimum: number
  ) => Promise<ChatSessionDetail | null> | undefined;
  conflict?: (error: Error) => void;
}
/** Window observations never own compression execution, cancellation or persistence. */
export function createBackendCompressionManager(
  state: State,
  ports: Ports = {}
) {
  const client = ports.client ?? backendChatCompressionClient;
  const sessions = ports.sessions ?? backendSessionsClient;
  const storage = ports.storage ?? useChatStorageSeparated();
  const snapshots = shallowReactive(new Map<string, ChatCompressionSnapshot>());
  const projections = new WeakMap<
    ChatSessionDetail,
    Map<string, Promise<boolean>>
  >();
  const waiters = new Map<
    string,
    {
      resolve: (value: CompressionResult) => void;
      reject: (error: Error) => void;
      promise: Promise<CompressionResult>;
      sessionId: string;
    }
  >();
  const submissions = shallowReactive(
    new Map<string, Promise<CompressionResult>>()
  );
  const lifetime = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined,
    started = false,
    reading: Promise<void> | undefined,
    lastWarning = 0;
  const conflict = () =>
    new Error("压缩结果已保存；当前会话有新编辑，请先保存或导出后重新加载");
  const taskResult = (task: ChatCompressionSnapshot): CompressionResult => ({
    ...(task.result ?? {
      success: false,
      failureReason:
        task.status === "cancelled" || task.status === "interrupted"
          ? "cancelled"
          : "request-failed",
    }),
    error: task.result?.error ?? task.error,
  });
  async function project(task: ChatCompressionSnapshot): Promise<boolean> {
    if (task.status !== "completed" || !task.result?.success) return true;
    const index = state.sessionIndexMap.value.get(task.sessionId),
      detail = state.sessionDetailMap.value.get(task.sessionId);
    if (!index || !detail) return true;
    let applied = projections.get(detail);
    if (applied?.has(task.id)) return applied.get(task.id)!;
    if (!applied) {
      applied = new Map();
      projections.set(detail, applied);
    }
    const pending = (async () => {
      const detached = ports.refreshDetached?.(
        task.sessionId,
        task.sessionRevision ?? 0
      );
      if (detached) {
        if (await detached) ports.refreshStats?.();
        return true;
      }
      const baseHash = sessionReadBase(detail);
      const snapshot = baseHash
        ? await sessions.readChanges(task.sessionId, baseHash)
        : await sessions.get(task.sessionId);
      lifetime.signal.throwIfAborted();
      if (
        state.sessionDetailMap.value.get(task.sessionId) !== detail ||
        state.sessionIndexMap.value.get(task.sessionId) !== index
      )
        return true;
      if (
        !snapshot ||
        (task.sessionRevision !== undefined &&
          snapshot.index.repositoryRevision! < task.sessionRevision)
      )
        throw Error("压缩结果正在同步，请稍后重试");
      const accepted = await storage.applyRuntimeSession(
        index,
        detail,
        snapshot,
        lifetime.signal
      );
      lifetime.signal.throwIfAborted();
      if (accepted) ports.refreshStats?.();
      else if (ports.conflict) ports.conflict(conflict());
      else if (!submissions.has(task.sessionId)) {
        const error = conflict();
        errors.handle(error, { showToUser: false });
        customMessage.warning(error.message);
      }
      return accepted;
    })();
    applied.set(task.id, pending);
    void pending.catch(() => applied.delete(task.id));
    return pending;
  }
  async function observe(task: ChatCompressionSnapshot) {
    lifetime.signal.throwIfAborted();
    if (!state.sessionDetailMap.value.has(task.sessionId)) return;
    const previous = snapshots.get(task.sessionId);
    const stale =
      previous &&
      (previous.acceptedAt > task.acceptedAt ||
        (previous.id === task.id &&
          (previous.updatedAt > task.updatedAt ||
            (previous.status !== "running" && task.status === "running"))));
    if (!stale) snapshots.set(task.sessionId, task);
    if (stale && !waiters.has(task.id)) return;
    if (task.status === "running") return;
    const applied = await project(task),
      waiter = waiters.get(task.id);
    if (waiter) {
      waiters.delete(task.id);
      if (applied) waiter.resolve(taskResult(task));
      else waiter.reject(conflict());
    }
  }
  async function refresh() {
    if (reading) return reading;
    reading = (async () => {
      if (!state.sessionDetailMap.value.size) return;
      const tasks = await client.list();
      const missing = new Set(
        [...waiters]
          .filter(([id]) => !tasks.some((task) => task.id === id))
          .map(([, waiter]) => waiter.sessionId)
      );
      for (const id of missing) tasks.push(...(await client.list(id)));
      for (const task of tasks) await observe(task);
    })().finally(() => {
      reading = undefined;
    });
    return reading;
  }
  function schedule(delay: number) {
    if (!started || lifetime.signal.aborted) return;
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      void refresh()
        .catch((error) => {
          if (!lifetime.signal.aborted && Date.now() - lastWarning > 20_000) {
            lastWarning = Date.now();
            logger.warn("压缩观察暂时中断，将继续连接", error);
          }
        })
        .finally(() =>
          schedule(
            [...snapshots.values()].some((task) => task.status === "running")
              ? 250
              : 1000
          )
        );
    }, delay);
  }
  function start() {
    if (lifetime.signal.aborted || started) return;
    started = true;
    schedule(0);
  }
  async function attach(sessionId: string) {
    for (const task of await client.list(sessionId)) await observe(task);
    start();
  }
  async function wait(
    task: ChatCompressionSnapshot
  ): Promise<CompressionResult> {
    if (task.status !== "running") {
      if (!(await project(task))) throw conflict();
      return taskResult(task);
    }
    let waiting = waiters.get(task.id);
    if (!waiting) {
      let resolve!: (value: CompressionResult) => void,
        reject!: (error: Error) => void;
      const promise = new Promise<CompressionResult>((done, fail) => {
        resolve = done;
        reject = fail;
      });
      waiting = { promise, resolve, reject, sessionId: task.sessionId };
      waiters.set(task.id, waiting);
    }
    start();
    schedule(0);
    return waiting.promise;
  }
  async function submit(
    index: ChatSessionIndex,
    detail: ChatSessionDetail,
    targetNodeId?: string,
    modelOverride?: { profileId: string; modelId: string }
  ) {
    if (
      (ports.isVolatile ?? isSessionVolatile)(index.id) ||
      detail.repositoryRevision === undefined
    )
      throw Error("请先保存会话后再压缩上下文");
    const selected = snapshots.get(index.id);
    if (selected?.status === "running") {
      if (selected.automatic) await observe(await client.cancel(selected.id));
      else return wait(selected);
    }
    await storage.flushSession(index.id);
    lifetime.signal.throwIfAborted();
    if (state.sessionDetailMap.value.get(index.id) !== detail)
      throw Error("会话已重新加载，请重新发起压缩");
    const agentId =
      ports.getAgentId?.() ??
      useLlmChatUiState().currentAgentId.value ??
      index.displayAgentId;
    if (!agentId) throw Error("请先选择一个智能体");
    const command = {
      operationId: crypto.randomUUID(),
      sessionId: index.id,
      expectedSessionRevision: detail.repositoryRevision!,
      agent: { id: agentId },
      ...(modelOverride ? { modelOverride: { ...modelOverride } } : {}),
      activeLeafId: detail.activeLeafId,
      ...(targetNodeId ? { targetNodeId } : {}),
    };
    let task: ChatCompressionSnapshot;
    try {
      task = await client.submit(command);
    } catch (error) {
      // A lost acknowledgement can be recovered from the durable operation identity.
      const accepted = (await client.list(index.id).catch(() => [])).find(
        (task) => task.operationId === command.operationId
      );
      if (!accepted) throw error;
      task = accepted;
    }
    await observe(task);
    return wait(task);
  }
  function manualCompress(
    index: ChatSessionIndex,
    detail: ChatSessionDetail,
    targetNodeId?: string,
    modelOverride?: { profileId: string; modelId: string }
  ) {
    const existing = submissions.get(index.id);
    if (existing) return existing;
    const pending = submit(index, detail, targetNodeId, modelOverride).finally(
      () => {
        if (submissions.get(index.id) === pending) submissions.delete(index.id);
      }
    );
    submissions.set(index.id, pending);
    return pending;
  }
  async function cancel(sessionId: string) {
    try {
      const task = snapshots.get(sessionId);
      if (task?.status === "running") {
        await observe(await client.cancel(task.id));
        schedule(0);
      }
    } catch (error) {
      errors.handle(error as Error, {
        showToUser: false,
      });
      customMessage.error("取消压缩失败，请稍后重试");
    }
  }
  function getTask(sessionId: string): ContextCompressionTaskView | null {
    const task = snapshots.get(sessionId);
    if (!task?.visible || task.status === "completed") return null;
    return {
      status:
        task.status === "running"
          ? "running"
          : task.status === "cancelled"
            ? "cancelled"
            : "failed",
      messageCount: task.messageCount,
      phase: task.phase,
      visible: true,
      error: task.result?.error ?? task.error,
    };
  }
  function forget(sessionId: string) {
    snapshots.delete(sessionId);
    for (const [id, waiter] of waiters)
      if (waiter.sessionId === sessionId) {
        waiters.delete(id);
        waiter.resolve({ success: false, failureReason: "cancelled" });
      }
  }
  function stop() {
    if (lifetime.signal.aborted) return;
    started = false;
    clearTimeout(timer);
    lifetime.abort();
    for (const waiter of waiters.values())
      waiter.reject(new DOMException("压缩观察已结束", "AbortError"));
    waiters.clear();
    snapshots.clear();
  }
  return {
    start,
    stop,
    forget,
    attach,
    refresh,
    manualCompress,
    cancel,
    getTask,
    isRunning: (id: string) =>
      (snapshots.get(id)?.status === "running" && !snapshots.get(id)?.phase) ||
      submissions.has(id),
  };
}
