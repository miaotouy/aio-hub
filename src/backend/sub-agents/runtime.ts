// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { textMessageParts } from "../../shared/chat/content";
import { setTimeout as sleep } from "node:timers/promises";
import type { BackendServices } from "../services";
import type { ChatGenerationRuntime } from "../chat/generation-runtime";
import type { LlmConfiguration } from "../../llm-apis/configuration/configurationRuntime";
import type { ToolCallContext } from "../tools/types";
import { ToolRuntimeError, assertArguments } from "../tools/types";
import {
  identity,
  fingerprint,
  SessionRepositoryError,
} from "../chat/document";
import type { ChatGenerationSnapshot } from "../../shared/runtime/chat-generation";
import { subAgentSessionTitle } from "./journal";
import type { SessionDocument } from "../../shared/runtime/sessions";
import type {
  BackgroundTaskApprovalRecord,
  MessageOrigin,
} from "../../services/background-tasks/types";
import { isEntityId } from "../../shared/runtime/entity-id";
import { settledSubAgentApprovals } from "../../shared/runtime/sub-agents";
import type {
  SubAgentRpc,
  SubAgentTaskSnapshot,
} from "../../shared/runtime/sub-agents";
import { resolveSubAgentModelFromProfiles } from "../../shared/agents/sub-agent-model";
import { subAgentOutcome } from "./outcome";
import { SubAgentBaseline } from "./baseline";
import {
  subAgentTerminal,
  type SubAgentExecutionRecord,
  type SubAgentRecord,
} from "./journal";
import { createModuleLogger } from "../logging";
import { ExternalAgentRuntime, isExternalAgentId } from "./external-runtime";
const logger = createModuleLogger("backend/sub-agents");
const generationTerminal = (state: string) =>
  ["completed", "cancelled", "error", "interrupted"].includes(state);
const text = (value: unknown, label: string) => {
  if (typeof value !== "string" || !value.trim() || value.length > 200000)
    throw new ToolRuntimeError("INVALID_ARGUMENTS", `请提供有效的${label}`);
  return value.trim();
};
function mergeAudits(
  snapshot: SubAgentTaskSnapshot,
  audits: BackgroundTaskApprovalRecord[]
) {
  if (!audits.length) return;
  const history = new Map(
    (snapshot.approvals ?? []).map((item) => [item.requestId, item])
  );
  for (const item of audits) history.set(item.requestId, item);
  snapshot.approvals = [...history.values()].slice(-10);
}
type Continuation = SubAgentRpc["subAgents.continueConversation"];
interface Caller {
  agent?: { id: string; revision: number };
  origin: MessageOrigin;
  generation?: ChatGenerationSnapshot;
  parentTaskId?: string;
}
/** Durable subtask orchestration; inference, tools and approvals use the shared generation owner. */
export class SubAgentRuntime {
  private lifetime = new AbortController();
  private lanes = new Map<string, Promise<unknown>>();
  private watchers = new Map<string, Promise<void>>();
  private deliveries = new Map<string, Promise<void>>();
  private admissions = new Set<Promise<unknown>>();
  private initialized?: Promise<void>;
  private archiveFailed = false;
  private asking = new Map<string, number>();
  private baseline: SubAgentBaseline;
  readonly external?: ExternalAgentRuntime;
  constructor(
    private backend: BackendServices,
    private generations: ChatGenerationRuntime,
    private configuration: LlmConfiguration,
    root?: string
  ) {
    this.baseline = new SubAgentBaseline(backend.agents);
    if (root) this.external = new ExternalAgentRuntime(root, backend);
  }
  private get journal() {
    return this.backend.sessions.subAgents;
  }
  ready() {
    return (this.initialized ??= (async () => {
      await this.backend.initialize();
      await this.journal.recover();
      for (const record of await this.journal.working()) {
        if (!subAgentTerminal(record.snapshot.state))
          this.watch(record.snapshot.taskId);
        else this.deliver(record);
      }
      this.external?.start();
    })());
  }
  private serial<T>(key: string, operation: () => Promise<T>): Promise<T> {
    const task = (this.lanes.get(key) ?? Promise.resolve())
      .catch(() => {})
      .then(() => {
        this.lifetime.signal.throwIfAborted();
        return operation();
      });
    const tail = task.then(
      () => {},
      () => {}
    );
    this.lanes.set(key, tail);
    void tail.finally(() => {
      if (this.lanes.get(key) === tail) this.lanes.delete(key);
    });
    return task;
  }
  private async caller(context?: ToolCallContext): Promise<Caller> {
    if (!context)
      return { origin: { kind: "user", channel: "user_intervention" } };
    // Identity comes from the accepted tool record, never Agent-supplied arguments.
    const tool = (await this.backend.tools.read(context.taskId)).snapshot;
    const savedCaller = tool.agent
      ? await this.backend.agents.get(tool.agent.id)
      : undefined;
    const origin: MessageOrigin = tool.agent
      ? {
          kind: "agent",
          channel: "sub_agent",
          actorId: tool.agent.id,
          actorName: savedCaller?.name || "智能体",
          actorDisplayName:
            savedCaller?.displayName || savedCaller?.name || "智能体",
        }
      : {
          kind: "user",
          channel: "user_intervention",
          actorDisplayName: "用户",
        };
    if (!tool.owner) return { agent: tool.agent, origin };
    const generation = await this.backend.sessions.generations.get(
      tool.owner.generationId
    );
    const parent = await this.journal.ownerOfGeneration(
      generation.id,
      generation.operationId
    );
    return {
      agent: tool.agent,
      origin,
      generation,
      ...(parent ? { parentTaskId: parent.snapshot.taskId } : {}),
    };
  }
  private async access(record: SubAgentRecord, caller: Caller) {
    if (!caller.agent) return;
    let current: SubAgentRecord | undefined = record;
    const seen = new Set<string>();
    while (current && !seen.has(current.snapshot.taskId)) {
      if (current.snapshot.owner.actorId === caller.agent.id) return;
      seen.add(current.snapshot.taskId);
      current = current.snapshot.parentTaskId
        ? await this.journal.get(current.snapshot.parentTaskId)
        : undefined;
    }
    throw new ToolRuntimeError(
      "SUB_AGENT_ACCESS_DENIED",
      "只能查看或操作自己派发的子任务"
    );
  }
  async listAgents(context?: ToolCallContext) {
    await this.ready();
    await this.baseline.ensure();
    return {
      agents: [
        ...(await this.backend.agents.list()).agents
          .filter((agent) => agent.subAgentConfig?.enabled)
          .map((agent) => ({
            id: agent.id,
            name: agent.displayName || agent.name,
            description: agent.description || "",
          })),
        ...(context ? ((await this.external?.available(context)) ?? []) : []),
      ],
    };
  }
  async ask(args: unknown, context: ToolCallContext) {
    const operationId = "sub-" + context.taskId;
    this.asking.set(operationId, (this.asking.get(operationId) ?? 0) + 1);
    try {
      return await this.executeAsk(args, context);
    } finally {
      const remaining = this.asking.get(operationId)! - 1;
      if (remaining) this.asking.set(operationId, remaining);
      else this.asking.delete(operationId);
    }
  }
  private async executeAsk(args: unknown, context: ToolCallContext) {
    await this.ready();
    this.lifetime.signal.throwIfAborted();
    assertArguments(args);
    const agentId = text(args.agentId, "目标智能体 ID"),
      message = text(args.message, "子任务消息");
    identity(agentId);
    const mode = args.mode ?? "foreground";
    if (mode !== "foreground" && mode !== "background")
      throw new ToolRuntimeError("INVALID_ARGUMENTS", "派发模式无效");
    if (args.conversationId !== undefined) identity(args.conversationId);
    const caller = await this.caller(context),
      operationId = `sub-${context.taskId}`;
    const requestHash = fingerprint({
      agentId,
      message,
      mode,
      conversationId: args.conversationId ?? null,
      caller: caller.agent?.id ?? null,
    });
    let record = await this.admit({
      agentId,
      message,
      mode,
      conversationId: args.conversationId,
      caller,
      operationId,
      requestHash,
      signal: context.signal,
    });
    if (mode === "foreground") {
      if (!subAgentTerminal(record.snapshot.state))
        context.reportProgress("子任务已受理", undefined, {
          taskId: record.snapshot.taskId,
          childSessionId: record.snapshot.childSessionId,
        });
      const cancel = () => {
        void this.cancel(record.snapshot.taskId).catch(() => {});
      };
      context.signal.addEventListener("abort", cancel, { once: true });
      try {
        if (context.signal.aborted) cancel();
        await this.wait(record.snapshot.taskId, context.signal);
        record = await this.journal.get(record.snapshot.taskId);
      } finally {
        context.signal.removeEventListener("abort", cancel);
      }
    }
    const snapshot = record.snapshot;
    if (snapshot.resultClearedAt)
      throw new ToolRuntimeError(
        "SUB_AGENT_RESULT_CLEARED",
        "该任务结果摘要已清除，可打开子会话查看保留的消息"
      );
    const reply =
      mode === "foreground" &&
      record.generationId &&
      snapshot.state === "completed"
        ? (
            await this.outcome(
              await this.backend.sessions.generations.get(record.generationId)
            )
          ).reply
        : undefined;
    return JSON.parse(
      JSON.stringify({
        result: JSON.stringify({
          taskId: snapshot.taskId,
          conversationId: snapshot.conversationId,
          childSessionId: snapshot.childSessionId,
          state: snapshot.state,
          agentId,
          agentName: snapshot.targetAgent.actorDisplayName,
          ...(reply !== undefined ? { response: reply } : {}),
          ...(snapshot.error ? { error: snapshot.error.message } : {}),
        }),
        executionMetadata: {
          backgroundTask: {
            taskId: snapshot.taskId,
            conversationId: snapshot.conversationId,
            childSessionId: snapshot.childSessionId,
            parentSessionId: snapshot.parentSessionId,
            state: snapshot.state,
            phase: snapshot.phase,
            callerAgent: snapshot.callerAgent,
            targetAgent: snapshot.targetAgent,
            lastOperationSummary: snapshot.lastOperationSummary,
            updatedAt: snapshot.updatedAt,
          },
        },
      })
    );
  }
  private async continueConversation(
    command: Continuation["params"]
  ): Promise<Continuation["result"]> {
    const { taskId, conversationId, childSessionId, message } = command;
    const source = await this.journal.get(taskId);
    if (source.source === "legacy")
      throw new ToolRuntimeError(
        "SUB_AGENT_BINDING_UNAVAILABLE",
        "旧任务缺少执行配置，请先由主智能体在此子会话续派"
      );
    if (
      source.snapshot.conversationId !== conversationId ||
      source.snapshot.childSessionId !== childSessionId ||
      source.snapshot.targetAgent.actorId !== source.agent.id ||
      isExternalAgentId(source.agent.id)
    )
      throw new ToolRuntimeError(
        "SUB_AGENT_CONVERSATION_MISMATCH",
        "任务与子会话不匹配，请重新打开目标子会话"
      );
    const record = await this.admit({
      operationId: `manual:${command.operationId}`,
      requestHash: fingerprint({
        taskId,
        conversationId,
        childSessionId,
        message,
      }),
      conversationId,
      agentId: source.agent.id,
      message,
      mode: "background",
      caller: {
        ...(await this.caller()),
        parentTaskId: source.snapshot.parentTaskId,
      },
      source,
      signal: this.lifetime.signal,
    });
    if (!record.generationId)
      throw new ToolRuntimeError(
        "SUB_AGENT_NOT_STARTED",
        record.snapshot.error?.message || "子任务未启动，请重新发送"
      );
    // Dependencies capture queueing at acceptance, even if the receipt is replayed later.
    const generation = await this.backend.sessions.generations.get(
      record.generationId
    );
    return {
      taskId: record.snapshot.taskId,
      conversationId: record.snapshot.conversationId,
      childSessionId: record.snapshot.childSessionId,
      queued: !!generation.blockedBy?.length,
    };
  }
  private admit({
    agentId,
    message,
    mode,
    conversationId,
    caller,
    operationId,
    requestHash,
    signal,
    source,
  }: {
    agentId: string;
    message: string;
    mode: "foreground" | "background";
    conversationId?: string;
    caller: Caller;
    operationId: string;
    requestHash: string;
    signal: AbortSignal;
    source?: SubAgentExecutionRecord;
  }) {
    const admission = this.serial<SubAgentRecord>(
      conversationId ?? operationId,
      async () => {
        const previous = await this.journal.find(operationId);
        if (previous) {
          if (previous.source === "legacy")
            throw new ToolRuntimeError(
              "SUB_AGENT_OPERATION_CONFLICT",
              "历史任务仅供查看，请重新派发"
            );
          if (previous.requestHash !== requestHash)
            throw new ToolRuntimeError(
              "SUB_AGENT_OPERATION_CONFLICT",
              "同一派发操作已用于其他输入"
            );
          return previous;
        }
        signal.throwIfAborted();
        await this.baseline.ensure();
        const target = await this.backend.agents.get(agentId);
        if (!target)
          throw new ToolRuntimeError(
            "SUB_AGENT_NOT_FOUND",
            "目标智能体不存在，请重新选择"
          );
        if (!target.subAgentConfig?.enabled)
          throw new ToolRuntimeError(
            "SUB_AGENT_DISABLED",
            "目标智能体尚未开启允许被调用"
          );
        const depth =
          source?.depth ?? (caller.generation?.delegationDepth ?? 0) + 1;
        const configuredDepth = target.subAgentConfig.maxDelegationDepth;
        const limit = Number.isFinite(configuredDepth)
          ? Math.max(1, Math.min(3, Math.floor(configuredDepth!)))
          : 1;
        if (depth > limit)
          throw new ToolRuntimeError(
            "SUB_AGENT_DEPTH_LIMIT",
            "已达到目标智能体允许的派发深度"
          );
        const callerAgent = caller.agent
          ? await this.backend.agents.get(caller.agent.id)
          : undefined;
        const binding =
          source?.model ?? caller.generation?.binding ?? callerAgent;
        const profiles = (await this.configuration.load()).profiles;
        const resolveModel = () =>
          resolveSubAgentModelFromProfiles(target, profiles, {
            callerProfileId: binding?.profileId,
            callerModelId: binding?.modelId,
          });
        let model: ReturnType<typeof resolveModel>;
        try {
          model = resolveModel();
        } catch (error) {
          throw new ToolRuntimeError(
            "SUB_AGENT_MODEL_UNAVAILABLE",
            error instanceof Error
              ? error.message
              : "子智能体模型不可用，请检查绑定"
          );
        }
        const now = new Date().toISOString();
        let conversation = conversationId
          ? await this.journal.conversation(conversationId)
          : undefined;
        if (conversationId && !conversation)
          throw new ToolRuntimeError(
            "SUB_AGENT_CONVERSATION_NOT_FOUND",
            "子对话不存在，请省略 conversationId 创建新对话"
          );
        if (conversation) {
          if (
            conversation.agentId !== agentId ||
            (source &&
              conversation.sessionId !== source.snapshot.childSessionId)
          )
            throw new ToolRuntimeError(
              "SUB_AGENT_CONVERSATION_MISMATCH",
              "子对话与目标智能体不匹配"
            );
          const owner = await this.journal.ownerOfConversation(
            conversation.conversationId
          );
          if (owner) await this.access(owner, caller);
          else if (caller.agent)
            throw new ToolRuntimeError(
              "SUB_AGENT_ACCESS_DENIED",
              "历史子对话缺少派发归属，请创建新子任务，或由用户打开原会话继续处理"
            );
        }
        const child = conversation
          ? undefined
          : this.childSession(
              subAgentSessionTitle(
                message,
                `子智能体：${target.displayName || target.name}`
              ),
              now
            );
        conversation ??= {
          conversationId: crypto.randomUUID(),
          agentId,
          sessionId: child!.id,
          createdAt: now,
          lastUsedAt: now,
        };
        conversation.lastUsedAt = now;
        const taskId = crypto.randomUUID(),
          targetOrigin: MessageOrigin = {
            kind: "agent",
            channel: "sub_agent",
            actorId: target.id,
            actorName: target.name,
            actorDisplayName: target.displayName || target.name,
            taskId,
          };
        const snapshot: SubAgentTaskSnapshot = {
          taskId,
          seq: 1,
          requestPreview: subAgentSessionTitle(message, ""),
          owner: caller.origin,
          executionLaneKey: `sub-agent:${conversation.sessionId}`,
          parentSessionId:
            source?.snapshot.parentSessionId ??
            caller.generation?.sessionId ??
            null,
          childSessionId: conversation.sessionId,
          conversationId: conversation.conversationId,
          callerAgent: caller.origin,
          targetAgent: targetOrigin,
          state: "queued",
          phase: "queued",
          createdAt: now,
          updatedAt: now,
          lastOperationSummary: "已接受子任务",
          stale: false,
          recentActivity: [],
          runtimeGeneration: 1,
          ...(caller.parentTaskId ? { parentTaskId: caller.parentTaskId } : {}),
        };
        signal.throwIfAborted();
        let record: SubAgentRecord = await this.journal.accept(
          {
            epoch: crypto.randomUUID(),
            operationId,
            requestHash,
            snapshot,
            agent: {
              id: target.id,
              expectedRevision: target.repositoryRevision!,
            },
            model: { profileId: model.profileId, modelId: model.modelId },
            depth,
            mode,
            message,
            ...(mode === "background" && caller.generation
              ? {
                  dispatchNodeId:
                    caller.generation.nodeIds[
                      caller.generation.nodeIds.length - 1
                    ],
                }
              : {}),
            generationOperationId: `sub-generation-${taskId}`,
            delivery:
              mode === "background" &&
              caller.generation &&
              snapshot.parentSessionId
                ? "pending"
                : "none",
          },
          conversation,
          child,
          source
        );
        try {
          const saved = await this.backend.sessions.get(conversation.sessionId);
          if (!saved)
            throw new ToolRuntimeError("SESSION_NOT_FOUND", "子会话已删除");
          const receipt = await this.generations.submit(
            {
              operationId: record.generationOperationId,
              sessionId: conversation.sessionId,
              expectedSessionRevision: saved.detail.repositoryRevision!,
              targetNodeId: saved.detail.activeLeafId,
              mode: "send",
              input: { text: message },
              queueMode: "chained",
              agent: record.agent,
              modelOverride: record.model,
              delegationDepth: depth,
            },
            {
              taskId,
              epoch: record.epoch,
              inputOrigin: {
                ...caller.origin,
                taskId,
                ...(caller.parentTaskId
                  ? { parentTaskId: caller.parentTaskId }
                  : {}),
              },
            },
            caller.generation?.id
          );
          record = await this.journal.patch(
            taskId,
            (current) => {
              current.generationId = receipt.id;
              current.snapshot.generationId = receipt.id;
            },
            { epoch: record.epoch }
          );
          if (record.snapshot.state === "cancelled")
            await this.generations.call("chat.cancelGeneration", {
              id: receipt.id,
            });
          else if (!subAgentTerminal(record.snapshot.state))
            await this.generations.call("chat.startGeneration", {
              id: receipt.id,
            });
          this.watch(taskId);
          return record;
        } catch (error) {
          const failed = await this.journal.patch(taskId, (current) => {
            if (!subAgentTerminal(current.snapshot.state)) {
              current.snapshot.state = "failed";
              current.snapshot.phase = "failed";
              current.snapshot.error = {
                message:
                  error instanceof ToolRuntimeError
                    ? error.message
                    : "子任务无法启动，请检查智能体和模型设置",
                failedAt: new Date().toISOString(),
              };
            }
          });
          this.deliver(failed);
          throw error;
        }
      }
    );
    this.admissions.add(admission);
    void admission
      .finally(() => this.admissions.delete(admission))
      .catch(() => {});
    return admission;
  }
  private childSession(name: string, now: string): SessionDocument {
    const id = crypto.randomUUID(),
      rootId = crypto.randomUUID();
    return {
      id,
      name,
      createdAt: now,
      updatedAt: now,
      messageCount: 0,
      rootNodeId: rootId,
      activeLeafId: rootId,
      nodes: {
        [rootId]: {
          id: rootId,
          parentId: null,
          childrenIds: [],
          role: "system",
          content: [],
          status: "complete",
          isEnabled: true,
          timestamp: now,
        },
      },
      history: [],
      historyIndex: -1,
    };
  }
  private async outcome(generation: ChatGenerationSnapshot) {
    const saved = await this.backend.sessions.get(generation.sessionId);
    return subAgentOutcome(generation.nodeIds, saved?.detail.nodes);
  }
  private async project(
    taskId: string,
    generation: ChatGenerationSnapshot,
    epoch: string | undefined
  ) {
    const outcome =
      generation.status === "completed"
        ? await this.outcome(generation)
        : undefined;
    const error = outcome?.error || generation.error;
    const state =
      generation.status === "error" || outcome?.error
        ? "failed"
        : generation.status === "waitingApproval"
          ? "awaiting_approval"
          : generation.status;
    const final = generationTerminal(generation.status);
    const activeTool = !final
      ? (await this.backend.tools.activeForGeneration(generation.id))
          .filter(
            (tool) =>
              tool.owner?.generationId === generation.id &&
              ["accepted", "running", "waitingApproval"].includes(tool.status)
          )
          .sort((a, b) => b.updatedAt - a.updatedAt)[0]
      : undefined;
    const descriptor = activeTool
      ? this.backend.registry
          .list()
          .find((tool) => tool.id === activeTool.toolId)
      : undefined;
    const operationName =
      descriptor?.methods.find((method) => method.name === activeTool?.method)
        ?.displayName ||
      descriptor?.name ||
      "工具";
    const audits = settledSubAgentApprovals(
      await this.backend.tools.approvalsForGeneration(generation.id)
    );
    return this.journal.patch(
      taskId,
      (current) => {
        if (subAgentTerminal(current.snapshot.state)) return;
        mergeAudits(current.snapshot, audits);
        if (current.snapshot.state !== state) {
          current.snapshot.state = state;
          current.snapshot.phase = state;
          current.snapshot.lastOperationSummary =
            state === "running"
              ? "正在生成子任务回复"
              : state === "queued"
                ? "等待前序任务完成"
                : state === "awaiting_approval"
                  ? "等待工具审批"
                  : outcome?.summary || error || "子任务已结束";
          current.snapshot.recentActivity = [
            ...current.snapshot.recentActivity,
            {
              id: crypto.randomUUID(),
              taskId,
              kind: "state_changed" as const,
              actor: current.snapshot.targetAgent,
              timestamp: new Date().toISOString(),
              summary: current.snapshot.lastOperationSummary,
            },
          ].slice(-8);
        }
        if (state === "awaiting_approval")
          current.snapshot.attention = "awaiting_approval";
        else delete current.snapshot.attention;
        if (state === "running")
          current.snapshot.startedAt ??= new Date(
            generation.acceptedAt
          ).toISOString();
        if (!final) {
          current.snapshot.currentOperation = {
            kind:
              activeTool?.status === "waitingApproval"
                ? "approval"
                : activeTool
                  ? "tool_call"
                  : state === "queued"
                    ? "waiting"
                    : "llm_generation",
            name: activeTool
              ? operationName
              : current.snapshot.targetAgent.actorDisplayName,
            requestId: activeTool?.id ?? generation.id,
            startedAt: new Date(
              activeTool?.createdAt ?? generation.acceptedAt
            ).toISOString(),
            summary: activeTool
              ? `${activeTool.status === "waitingApproval" ? "等待批准" : "正在调用"}：${operationName}`
              : current.snapshot.lastOperationSummary,
          };
        }
        if (final) {
          delete current.snapshot.currentOperation;
          if (state === "completed")
            current.snapshot.result = {
              summary: current.snapshot.lastOperationSummary,
              completedAt: new Date(generation.updatedAt).toISOString(),
            };
          else
            current.snapshot.error = {
              message:
                error ||
                (state === "cancelled"
                  ? "子任务已取消"
                  : "应用已重启，子任务已中断"),
              failedAt: new Date(generation.updatedAt).toISOString(),
            };
        }
      },
      { epoch }
    );
  }
  private watch(taskId: string) {
    if (this.watchers.has(taskId)) return;
    const promise = (async () => {
      while (!this.lifetime.signal.aborted) {
        let record = await this.journal.get(taskId);
        if (subAgentTerminal(record.snapshot.state)) {
          this.deliver(record);
          return;
        }
        if (record.generationId) {
          const generation = await this.backend.sessions.generations.get(
            record.generationId
          );
          record = await this.project(taskId, generation, record.epoch);
          const final = generationTerminal(generation.status);
          if (final) {
            this.deliver(record);
            return;
          }
        }
        await sleep(75, undefined, { signal: this.lifetime.signal });
      }
    })()
      .catch((error) => {
        if (!this.lifetime.signal.aborted)
          logger.error("子任务状态同步失败", error);
      })
      .finally(() => this.watchers.delete(taskId));
    this.watchers.set(taskId, promise);
  }
  private async wait(taskId: string, signal?: AbortSignal) {
    const combined = AbortSignal.any([
      this.lifetime.signal,
      ...(signal ? [signal] : []),
    ]);
    while (!subAgentTerminal((await this.journal.get(taskId)).snapshot.state)) {
      combined.throwIfAborted();
      this.watch(taskId);
      await sleep(50, undefined, { signal: combined });
    }
  }
  async withStorageMaintenance<T>(action: () => Promise<T>) {
    await this.ready();
    this.lifetime.signal.throwIfAborted();
    const working = await this.journal.working();
    if (
      working.length ||
      this.lanes.size ||
      this.watchers.size ||
      this.deliveries.size ||
      this.admissions.size ||
      this.asking.size
    )
      throw new ToolRuntimeError(
        "REPOSITORY_SUB_AGENTS_ACTIVE",
        "请先等待子智能体任务及结果投递完成，再整理数据库"
      );
    return action();
  }
  /** Freeze settled tool evidence into the transaction-consistent session export. */
  async checkpoint() {
    await this.ready();
    for (const record of await this.journal.list()) {
      if (!record.generationId) continue;
      const audits = settledSubAgentApprovals(
        await this.backend.tools.approvalsForGeneration(record.generationId)
      );
      if (audits.length)
        await this.journal.patch(
          record.snapshot.taskId,
          (current) => mergeAudits(current.snapshot, audits),
          { epoch: record.epoch }
        );
    }
  }
  async reconcile() {
    await this.ready();
    for (const record of await this.journal.working()) {
      if (subAgentTerminal(record.snapshot.state)) this.deliver(record);
      else this.watch(record.snapshot.taskId);
    }
  }
  private deliver(record: SubAgentRecord) {
    const id = record.snapshot.taskId;
    const key = `${id}:${record.epoch ?? ""}`;
    if (
      record.source === "legacy" ||
      record.delivery !== "pending" ||
      !subAgentTerminal(record.snapshot.state) ||
      this.deliveries.has(key)
    )
      return;
    const task = (async () => {
      const parentId = record.snapshot.parentSessionId;
      if (parentId) {
        while (this.backend.chatSessions.resourceRuns(parentId).length)
          await sleep(100, undefined, { signal: this.lifetime.signal });
      }
      this.lifetime.signal.throwIfAborted();
      await this.journal.deliver(id, record.epoch);
      if (parentId) await this.backend.chatSessions.reconcile(parentId);
    })()
      .catch((error) => {
        if (!this.lifetime.signal.aborted)
          logger.error("子任务结果投递失败", error);
      })
      .finally(() => this.deliveries.delete(key));
    this.deliveries.set(key, task);
  }

  async cancel(taskId: string, context?: ToolCallContext) {
    await this.ready();
    identity(taskId);
    let record = await this.journal.get(taskId);
    const caller = await this.caller(context);
    await this.access(record, caller);
    if (caller.generation && caller.generation.id === record.generationId)
      throw new ToolRuntimeError(
        "SUB_AGENT_SELF_CANCEL",
        "请由派发方或任务中心停止当前子任务"
      );
    if (!subAgentTerminal(record.snapshot.state)) {
      if (record.generationId) {
        await this.generations.call("chat.cancelGeneration", {
          id: record.generationId,
        });
        record = await this.project(
          taskId,
          await this.backend.sessions.generations.get(record.generationId),
          record.epoch
        );
      } else
        record = await this.journal.patch(taskId, (current) => {
          if (!subAgentTerminal(current.snapshot.state)) {
            current.snapshot.state = "cancelled";
            current.snapshot.phase = "cancelled";
            current.snapshot.lastOperationSummary = "子任务已取消";
            current.snapshot.error = {
              message: "子任务已取消",
              failedAt: new Date().toISOString(),
            };
            delete current.snapshot.currentOperation;
          }
        });
      this.deliver(record);
    }
    return record.snapshot;
  }
  async sendMessage(
    command: SubAgentRpc["subAgents.sendMessage"]["params"],
    context?: ToolCallContext
  ) {
    await this.ready();
    identity(command.taskId);
    identity(command.operationId);
    const message = text(command.message, "追加指导");
    const record = await this.journal.get(command.taskId),
      caller = await this.caller(context);
    await this.access(record, caller);
    if (caller.generation?.sessionId === record.snapshot.childSessionId)
      throw new ToolRuntimeError(
        "SUB_AGENT_LANE_BUSY",
        "当前子任务正在执行此调用，请在下一轮追加指导"
      );
    return this.serial(record.snapshot.conversationId, async () => {
      // Reserve the lane before waiting: guidance precedes all subsequently accepted asks.
      for (const prior of await this.journal.working(
        record.snapshot.conversationId
      ))
        if (prior.snapshot.conversationId === record.snapshot.conversationId)
          await this.wait(prior.snapshot.taskId, context?.signal);
      context?.signal.throwIfAborted();
      const receipt = await this.journal.appendGuidance(
        record.snapshot.taskId,
        record.epoch,
        {
          operationId: command.operationId,
          sessionId: record.snapshot.childSessionId,
          node: {
            id: `guidance-${command.operationId}`,
            parentId: null,
            childrenIds: [],
            role: "user",
            content: textMessageParts(message),
            isEnabled: true,
            status: "complete",
            metadata: {
              origin: {
                ...caller.origin,
                channel: "user_intervention",
                taskId: command.taskId,
              },
            },
          },
        }
      );
      await this.backend.chatSessions.reconcile(record.snapshot.childSessionId);
      return {
        taskId: command.taskId,
        appended: true,
        delivery: "append_only",
        origin: caller.origin,
        nodeId: `guidance-${command.operationId}`,
        sessionRevision: receipt.revision,
      };
    });
  }
  async get(taskId: string, context?: ToolCallContext, includeRequest = false) {
    await this.ready();
    const record = await this.journal.get(taskId);
    await this.access(record, await this.caller(context));
    this.deliver(record);
    return includeRequest && record.source !== "legacy"
      ? { ...record.snapshot, request: record.message }
      : record.snapshot;
  }
  async clearResult(taskId: string) {
    identity(taskId);
    const available = () => {
      if (this.lifetime.signal.aborted)
        throw new ToolRuntimeError(
          "SUB_AGENT_STOPPED",
          "子任务后台正在退出，请稍后重试"
        );
    };
    available();
    await this.ready();
    return this.journal
      .clearResult(taskId, (record) => {
        available();
        if (
          !subAgentTerminal(record.snapshot.state) ||
          record.delivery === "pending" ||
          this.asking.has(record.operationId) ||
          this.watchers.has(taskId) ||
          this.deliveries.has(taskId + ":" + (record.epoch ?? "")) ||
          (record.generationId &&
            this.backend.chatSessions.usesToolResults(record.generationId))
        )
          throw new ToolRuntimeError(
            "SUB_AGENT_RESULT_IN_USE",
            "任务结果仍在使用或等待投递，请稍后重试"
          );
      })
      .catch((cause) => {
        if (
          cause instanceof ToolRuntimeError ||
          cause instanceof SessionRepositoryError
        )
          throw cause;
        throw Object.assign(
          new ToolRuntimeError(
            "SUB_AGENT_RESULT_NOT_CLEARED",
            "清除结果摘要失败，请检查磁盘空间和文件占用后重试"
          ),
          { cause }
        );
      });
  }
  async call(method: keyof SubAgentRpc, value: unknown): Promise<unknown> {
    await this.ready();
    if (method === "subAgents.ensureBaseline") {
      await this.baseline.ensure();
      return null;
    }
    if (method === "subAgents.listTasks")
      return (
        await this.journal
          .hot((id) => this.backend.chatSessions.usesToolResults(id), true)
          .then((records) => {
            this.archiveFailed = false;
            return records;
          })
          .catch((error) => {
            if (!this.archiveFailed)
              logger.warn("子任务归档暂未完成，后续观察时重试", error);
            this.archiveFailed = true;
            return this.journal.working();
          })
      ).map((record) => {
        this.deliver(record);
        return record.snapshot;
      });
    assertArguments(value);
    if (method === "subAgents.taskHistory") {
      if (
        Object.keys(value).some(
          (key) => !["limit", "before", "childSessionId"].includes(key)
        ) ||
        !Number.isSafeInteger(value.limit) ||
        Number(value.limit) < 1 ||
        Number(value.limit) > 100
      )
        throw new ToolRuntimeError(
          "INVALID_ARGUMENTS",
          "请提供 1–100 项的任务历史页大小"
        );
      if (
        value.childSessionId !== undefined &&
        !isEntityId(value.childSessionId)
      )
        throw new ToolRuntimeError("INVALID_ARGUMENTS", "请选择有效的子会话");
      if (value.before !== undefined) {
        assertArguments(value.before);
        if (
          Object.keys(value.before).length !== 2 ||
          typeof value.before.createdAt !== "string" ||
          !Number.isFinite(Date.parse(value.before.createdAt))
        )
          throw new ToolRuntimeError(
            "INVALID_ARGUMENTS",
            "任务历史位置无效，请刷新后重试"
          );
        try {
          identity(value.before.taskId);
        } catch {
          throw new ToolRuntimeError(
            "INVALID_ARGUMENTS",
            "任务历史位置无效，请刷新后重试"
          );
        }
      }
      return this.journal.history(
        value as unknown as SubAgentRpc["subAgents.taskHistory"]["params"]
      );
    }
    identity(value.taskId);
    if (method === "subAgents.getApprovals") {
      const record = await this.journal.get(value.taskId);
      const items = record.generationId
        ? await this.backend.tools.approvalsForGeneration(record.generationId)
        : [];
      return subAgentTerminal(record.snapshot.state)
        ? items.filter((item) => item.approval.status !== "pending")
        : items;
    }
    if (method === "subAgents.getTask")
      return this.get(value.taskId, undefined, value.includeRequest === true);
    if (method === "subAgents.clearTaskResult") {
      if (Object.keys(value).length !== 1)
        throw new ToolRuntimeError(
          "INVALID_ARGUMENTS",
          "请选择需要清除摘要的任务"
        );
      return this.clearResult(value.taskId);
    }
    if (method === "subAgents.cancelTask") return this.cancel(value.taskId);
    identity(value.operationId);
    if (method === "subAgents.continueConversation") {
      if (
        Object.keys(value).some(
          (key) =>
            ![
              "operationId",
              "taskId",
              "conversationId",
              "childSessionId",
              "message",
            ].includes(key)
        )
      )
        throw new ToolRuntimeError(
          "INVALID_ARGUMENTS",
          "请使用所选子会话发送消息"
        );
      identity(value.conversationId);
      identity(value.childSessionId);
      return this.continueConversation({
        operationId: value.operationId,
        taskId: value.taskId,
        conversationId: value.conversationId,
        childSessionId: value.childSessionId,
        message: text(value.message, "续聊消息"),
      });
    }
    return this.sendMessage({
      operationId: value.operationId,
      taskId: value.taskId,
      message: text(value.message, "追加指导"),
    });
  }
  async shutdown() {
    this.lifetime.abort();
    await this.initialized?.catch(() => {});
    await this.external?.shutdown();
    await Promise.allSettled([
      ...this.admissions,
      ...this.lanes.values(),
      ...this.watchers.values(),
      ...this.deliveries.values(),
    ]);
  }
}
