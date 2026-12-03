// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { BackendServices } from "../services";
import type { ChatPipelineRuntime } from "./pipeline-runtime";
import type { ChatMaintenanceRuntime } from "./maintenance-runtime";
import type {
  ChatCompressionCommand,
  ChatCompressionSnapshot,
} from "../../shared/runtime/chat-compression";
import type { SessionDocument } from "../../shared/runtime/sessions";
import { assertArguments } from "../tools/types";
import { fail, identity, SessionRepositoryError } from "./document";
import { createModuleLogger } from "../logging";
import { compressionErrorMessage } from "../../shared/chat/types/contextCompression";
const logger = createModuleLogger("backend/chat/compression");
function command(value: unknown): ChatCompressionCommand {
  assertArguments(value);
  const v = value as unknown as ChatCompressionCommand;
  if (
    Object.keys(v).some(
      (key) =>
        ![
          "operationId",
          "sessionId",
          "expectedSessionRevision",
          "agent",
          "targetNodeId",
          "activeLeafId",
        ].includes(key)
    )
  )
    fail("INVALID_COMPRESSION_COMMAND", "压缩参数无效，请重新选择会话");
  identity(v.operationId);
  identity(v.sessionId);
  if (
    !Number.isSafeInteger(v.expectedSessionRevision) ||
    v.expectedSessionRevision < 1
  )
    fail("INVALID_COMPRESSION_COMMAND", "请先保存会话后再压缩上下文");
  assertArguments(v.agent);
  identity(v.agent.id);
  if (
    Object.keys(v.agent).some(
      (key) => !["id", "expectedRevision"].includes(key)
    ) ||
    (v.agent.expectedRevision !== undefined &&
      (!Number.isSafeInteger(v.agent.expectedRevision) ||
        v.agent.expectedRevision < 1))
  )
    fail("INVALID_COMPRESSION_COMMAND", "压缩使用的智能体无效，请重新选择");
  if (v.targetNodeId !== undefined) identity(v.targetNodeId);
  if (v.activeLeafId !== undefined) identity(v.activeLeafId);
  return structuredClone(v);
}
/** Request cancellation and observer disconnection never own an accepted compression. */
export class ChatCompressionRuntime {
  private jobs = new Map<
    string,
    {
      controller: AbortController;
      running: Promise<void>;
      sessionId: string;
      operationId: string;
      active: boolean;
    }
  >();
  private preparing = new Set<Promise<ChatCompressionSnapshot>>();
  private closing = false;
  private stopped?: Promise<void>;
  private ready: Promise<void>;
  constructor(
    private backend: BackendServices,
    private pipelines: ChatPipelineRuntime,
    private maintenance: ChatMaintenanceRuntime
  ) {
    this.ready = backend.sessions.compressions.recover();
    void this.ready.catch(() => {});
  }
  submit(value: unknown) {
    if (this.closing)
      return Promise.reject(
        new SessionRepositoryError(
          "COMPRESSION_STOPPED",
          "后台压缩服务正在退出"
        )
      );
    const action = this.accept(command(value));
    this.preparing.add(action);
    void action.finally(() => this.preparing.delete(action)).catch(() => {});
    return action;
  }
  private async accept(input: ChatCompressionCommand) {
    await this.ready;
    if (this.closing) fail("COMPRESSION_STOPPED", "后台压缩服务正在退出");
    const source = await this.backend.sessions.get(input.sessionId);
    if (
      [...this.jobs.values()].some(
        (job) =>
          job.sessionId === input.sessionId &&
          job.operationId !== input.operationId &&
          job.active
      )
    )
      fail("COMPRESSION_BUSY", "此会话正在压缩，请等待完成或取消后重试");
    const task = await this.backend.sessions.compressions.accept(input);
    if (task.status !== "running" || this.jobs.has(task.id)) return task;
    const controller = new AbortController();
    let release = () => {};
    let releaseWait!: () => void;
    const settled = new Promise<void>((resolve) => {
      releaseWait = resolve;
    });
    // Repository deletion/restoration invalidates the durable owner even while a provider is stalled.
    const checkOwner = setInterval(() => {
      void this.backend.sessions.compressions
        .get(task.id)
        .then((current) => {
          if (current.status !== "running") controller.abort();
        })
        .catch(() => controller.abort());
    }, 250);
    checkOwner.unref();
    const running = Promise.resolve().then(async () => {
      let pipeline:
        Awaited<ReturnType<ChatPipelineRuntime["createScope"]>> | undefined;
      let scope:
        Awaited<ReturnType<ChatMaintenanceRuntime["createScope"]>> | undefined;
      const writes: Promise<unknown>[] = [];
      try {
        controller.signal.throwIfAborted();
        if (
          !source ||
          source.index.repositoryRevision !== task.acceptedSessionRevision
        )
          fail("SESSION_REVISION_CONFLICT", "会话已更新，请重新加载后压缩");
        const target =
          input.targetNodeId ??
          input.activeLeafId ??
          source.detail.activeLeafId;
        if (
          !source.detail.nodes[target] ||
          source.detail.nodes[target].isEnabled === false
        )
          fail("NODE_NOT_FOUND", "压缩目标已变化，请重新选择消息");
        source.detail.activeLeafId = target;
        pipeline = await this.pipelines.createScope({
          agent: input.agent,
          signal: controller.signal,
        });
        let draft: SessionDocument | undefined;
        scope = await this.maintenance.createScope({
          pipeline,
          signal: controller.signal,
          onCompressionProgress: (messageCount) => {
            writes.push(
              this.backend.sessions.compressions.update(task.id, {
                messageCount,
                visible: true,
              })
            );
          },
          persistSession: async (index, detail) => {
            controller.signal.throwIfAborted();
            draft = JSON.parse(JSON.stringify({ ...index, ...detail }));
          },
        });
        const result = await scope.manualCompress(
          source.index,
          source.detail,
          input.targetNodeId
        );
        await Promise.all(writes);
        controller.signal.throwIfAborted();
        if (result.success) {
          if (!draft)
            fail("INVALID_COMPRESSION_RESULT", "压缩结果尚未保存，请重试");
          await this.backend.sessions.compressions.commit(
            task.id,
            base,
            draft,
            result,
            controller.signal
          );
        } else
          await this.backend.sessions.compressions.update(task.id, {
            status:
              result.failureReason === "cancelled"
                ? "cancelled"
                : result.failureReason === "not-needed"
                  ? "completed"
                  : "failed",
            result,
            error: result.error,
          });
      } catch (error) {
        if (!controller.signal.aborted) logger.warn("手动压缩未完成", error);
        await this.backend.sessions.compressions.update(task.id, {
          status: controller.signal.aborted ? "cancelled" : "failed",
          visible: true,
          result: {
            success: false,
            failureReason: controller.signal.aborted
              ? "cancelled"
              : "request-failed",
            error: controller.signal.aborted
              ? undefined
              : compressionErrorMessage(error),
          },
          error: controller.signal.aborted
            ? undefined
            : compressionErrorMessage(error),
        });
      } finally {
        clearInterval(checkOwner);
        const job = this.jobs.get(task.id);
        if (job) job.active = false;
        release();
        releaseWait();
        // The provider scope retains its actual resource drain after the logical wait has ended.
        try {
          await scope?.dispose();
        } finally {
          try {
            await pipeline?.dispose();
          } finally {
            release();
            this.jobs.delete(task.id);
          }
        }
      }
    });
    const base = source
      ? (JSON.parse(
          JSON.stringify({ ...source.index, ...source.detail })
        ) as SessionDocument)
      : undefined!;
    this.jobs.set(task.id, {
      controller,
      running,
      sessionId: input.sessionId,
      operationId: input.operationId,
      active: true,
    });
    release = this.maintenance.holdCompression(task.sessionId, settled, () =>
      controller.abort()
    );
    void running.catch((error) => logger.error("压缩任务状态保存失败", error));
    return task;
  }
  async list(value: unknown) {
    assertArguments(value);
    const v = value as { sessionId?: string };
    if (Object.keys(v).some((key) => key !== "sessionId"))
      fail("INVALID_COMPRESSION_COMMAND", "请选择需要读取的会话");
    if (v.sessionId !== undefined) identity(v.sessionId);
    await this.ready;
    return [
      ...(await this.backend.sessions.compressions.list(v.sessionId)),
      ...this.maintenance.getAutomaticCompressions(v.sessionId),
    ].sort((a, b) => a.acceptedAt - b.acceptedAt);
  }
  async cancel(value: unknown) {
    assertArguments(value);
    const v = value as { id: string };
    if (Object.keys(v).some((key) => key !== "id"))
      fail("INVALID_COMPRESSION_COMMAND", "请选择需要取消的压缩任务");
    identity(v.id);
    await this.ready;
    const automatic = this.maintenance.cancelAutomaticCompression(v.id);
    if (automatic) return automatic;
    const task = await this.backend.sessions.compressions.update(v.id, {
      status: "cancelled",
      result: { success: false, failureReason: "cancelled" },
    });
    if (task.status === "cancelled") this.jobs.get(task.id)?.controller.abort();
    return task;
  }
  shutdown(reason?: "restart") {
    if (this.stopped) return this.stopped;
    this.closing = true;
    return (this.stopped = (async () => {
      await this.ready;
      await Promise.allSettled(this.preparing);
      for (const [id, job] of this.jobs) {
        await this.backend.sessions.compressions.update(id, {
          status: "interrupted",
          result: { success: false, failureReason: "cancelled" },
          error:
            reason === "restart"
              ? "后台重启时压缩尚未完成，请重新发起"
              : "应用退出时压缩尚未完成，请重新发起",
        });
        job.controller.abort();
      }
      await Promise.allSettled(
        [...this.jobs.values()].map((job) => job.running)
      );
    })());
  }
}
