// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { resolveToolReplySource } from "../../shared/chat/tool-reply-recovery";
import { projectStreamingArtifacts } from "./preview-artifacts";
import { getMessageText } from "../../shared/chat/content";
import { nativeHistoryRequests, resolveNativeHistoryCall } from "../../shared/chat/native-tool-history";
import { isLoadRequest } from "./execution/native-directory";
import { isCompactionRequest } from "./execution/agent-compaction";
import type { OrchestrateParams } from "./execution/types";
import { canvasBranchOwner, canDeliverPreviews } from "../visual-previews";
import type { PreviewEnvironment } from "../../shared/chat/preview-artifacts";
import type { PreviewDisplay } from "../visual-previews";
import { takeChatTheme } from "./context-command";
import type { BackendServices } from "../services";
import type {
  ChatPipelineRuntime,
  ChatPipelineScope,
} from "./pipeline-runtime";
import type { ChatSingleNodeRuntime } from "./single-node-runtime";
import type { ChatGenerationSessionScope } from "./generation-session-runtime";
import type {
  ChatGenerationCommand,
  ChatGenerationReceipt,
  ChatGenerationRpc,
  ChatGenerationCursor,
} from "../../shared/runtime/chat-generation";
import { cleanMetadataForClone } from "../../shared/chat/treeMutations";
import { resolveChatToolPlan, type ChatToolPlan } from "./execution/tool-plan";
import { suppressedToolMacros } from "../../shared/chat/tool-delivery";
import { executionNodes } from "./execution-nodes";
import { freezeMentions, turnInputIds, turnMentions, unavailableMentions } from "./session-mentions";
import { prepareMessageInput } from "./message-input";
import {
  prepareKnowledgeReference,
  executeKnowledgeReferences,
} from "./knowledge-reference";
import { findCombinedGeneration } from "./generation-queue";
import type { ChatGenerationSeed } from "./generation-journal";
import { generationCommand } from "./generation-command";
import { applyThinkingOverride } from "../../shared/chat/parameter-config";
import { fail, identity, fingerprint } from "./document";
import { assertArguments } from "../tools/types";
import { createModuleLogger } from "../logging";
const logger = createModuleLogger("backend/chat/generations");
const terminal = (status: string) =>
  ["completed", "cancelled", "error", "interrupted"].includes(status);
interface Job {
  command: ChatGenerationCommand;
  owner: ChatGenerationSessionScope;
  pipeline: ChatPipelineScope;
  toolPlan: ChatToolPlan;
  display?: PreviewDisplay;
  nativeReparse?: OrchestrateParams["nativeReparse"];
  running?: Promise<void>;
}
/** Accepted generation owner. Request/observer lifetimes never own an accepted run. */
export class ChatGenerationRuntime {
  private jobs = new Map<string, Job>();
  private accepting = new Set<Promise<ChatGenerationReceipt>>();
  private pumping?: Promise<void>;
  private wakeRequested = false;
  private stopping?: Promise<void>;
  private closing = false;
  private unsubscribe: () => void;
  constructor(
    private backend: BackendServices,
    private pipelines: ChatPipelineRuntime,
    private singleNodes: ChatSingleNodeRuntime
  ) {
    this.unsubscribe = backend.chatSessions.onReleased(() => this.wake());
  }
  submit(
    value: unknown,
    subAgentOwner?: ChatGenerationSeed["subAgentOwner"],
    parentGenerationId?: string
  ): Promise<ChatGenerationReceipt> {
    if (this.closing) fail("CHAT_GENERATION_STOPPED", "聊天后台正在退出");
    const { command: input, themeVariables } = takeChatTheme(value);
    assertArguments(input);
    const { previewEnvironment, ...body } = input;
    const command = generationCommand(body);
    const task = this.accept(
      command,
      subAgentOwner,
      themeVariables,
      parentGenerationId,
      previewEnvironment as unknown as PreviewEnvironment | undefined
    );
    this.accepting.add(task);
    void task.finally(() => this.accepting.delete(task)).catch(() => {});
    return task;
  }
  private async accept(
    command: ChatGenerationCommand,
    subAgentOwner?: ChatGenerationSeed["subAgentOwner"],
    themeVariables?: Record<string, string>,
    parentGenerationId?: string,
    environment?: PreviewEnvironment
  ) {
    let display: PreviewDisplay | undefined;
    let pipeline: ChatPipelineScope | undefined;
    let toolPlan: ChatToolPlan | undefined;
    let nativeReparse: Job["nativeReparse"];
    const receipt = await this.backend.chatSessions.accept(
      command,
      async (session, context) => {
        const target = session.nodes[context.targetNodeId];
        const replySource = command.retryToolReply
          ? resolveToolReplySource(session.nodes, command.targetNodeId)
          : undefined;
        if (command.retryToolReply && !replySource)
          fail(
            "INVALID_CHAT_GENERATION_TARGET",
            "工具结果已变化，请重新选择回复位置"
          );
        if (
          !target ||
          target.isEnabled === false ||
          (["continue", "reparse"].includes(command.mode) &&
            target.role !== "assistant")
        )
          fail(
            "INVALID_CHAT_GENERATION_TARGET",
            "请选择可用的用户消息或助手回复"
          );
        if (
          ["continue", "reparse"].includes(command.mode) &&
          ["queued", "waiting", "generating"].includes(target.status)
        )
          fail(
            "CHAT_GENERATION_BUSY",
            "当前消息仍在生成，请等待完成或停止后重试"
          );
        if (
          command.relayProfileId &&
          (session.subAgent ||
            target.childrenIds.length ||
            ["queued", "waiting", "generating"].includes(target.status) ||
            (await this.backend.chatSessions.list(session.id, true)).length)
        )
          fail("RELAY_TARGET_CHANGED", "接力需要空闲主会话的末条消息");
        pipeline = await this.pipelines.createScope({
          relayProfileId: command.relayProfileId,
          sessionId: session.id,
          agent: command.agent,
          themeVariables,
          profileId: command.modelOverride?.profileId,
          signal: context.signal,
        });
        context.defer(() => pipeline!.dispose());
        context.signal.throwIfAborted();
        const profile = pipeline.profile;
        const modelId =
          command.modelOverride?.modelId || pipeline.agent.modelId;
        const model = profile.models.find((model) => model.id === modelId);
        if (!model || profile.enabled === false)
          fail(
            "CHAT_GENERATION_MODEL_UNAVAILABLE",
            "生成使用的渠道或模型已变化，请重新选择"
          );
        const override = session.parameterOverrides ?? {},
          base = pipeline.agent.parameters ?? {};
        pipeline.agent = {
          ...pipeline.agent,
          profileId: profile.id,
          modelId,
          parameters: applyThinkingOverride({
            agentParameters: base,
            sessionOverrides: override,
            thinkingOverride: command.thinkingOverride,
            model,
            profile,
          }),
        };
        if (
          environment &&
          Number.isSafeInteger(environment.width) &&
          environment.width > 0 &&
          this.backend.visualPreviews.available &&
          canDeliverPreviews(pipeline, modelId)
        ) {
          display = {
            environment: {
              ...environment,
              width: Math.min(4096, environment.width),
            },
            themeVariables: themeVariables ?? {},
            maxDimension: Math.min(
              4096,
              model.capabilities?.maxImageDimension || 2048
            ),
          };
          pipeline.macros.setVisualPreview(true);
        }
        const submitted = command.input?.sessionMentions
          ? await freezeMentions(
              command.input,
              session,
              this.backend.sessions,
              (await this.backend.chatSessions.list(session.id, true)).flatMap(
                (run) =>
                  run.pendingBranch?.entries.map((entry) => entry.user) ?? []
              )
            )
          : command.input;
        const mentions = submitted
          ? submitted.sessionMentions
          : turnMentions(session, turnInputIds(session, target.id));
        toolPlan = this.plan(
          pipeline,
          command,
          !!mentions && Object.keys(mentions).length > 0
        );
        if (command.mode === "reparse") {
          const ids = command.nativeReparseRequestIds;
          if (target.metadata?.toolCallFormat === "native") {
            if (!ids?.length || !toolPlan.native)
              fail("INVALID_CHAT_GENERATION_TARGET", "请选择要重跑的调用，并启用当前渠道的本地原生工具");
            const history = nativeHistoryRequests(target).filter((call) => ids.includes(call.requestId));
            if (history.length !== ids.length || new Set(history.map((call) => call.requestId)).size !== ids.length)
              fail("INVALID_CHAT_GENERATION_TARGET", "历史调用已变化，请重新选择");
            const calls = history.map((request) => {
              const call = resolveNativeHistoryCall(request, target, session.nodes);
              if (!call.name)
                fail("INVALID_CHAT_GENERATION_TARGET", `${request.toolName} 缺少原生函数信息，无法重跑`);
              return {
                id: `call_${crypto.randomUUID().replace(/-/g, "")}`,
                type: "function" as const,
                function: { name: call.name, arguments: call.arguments },
              };
            });
            const requests = await toolPlan.native.parseCalls(calls, true);
            for (const [index, request] of requests.entries()) {
              const previous = history[index];
              if (request.validation?.isValid === false)
                fail("INVALID_CHAT_GENERATION_TARGET", `${previous.toolName}：${request.validation.reason}`);
              if (isCompactionRequest(request) || isLoadRequest(request) ||
                  (previous.toolId && previous.toolId !== request.toolId) ||
                  (previous.methodName && previous.methodName !== request.methodName))
                fail("INVALID_CHAT_GENERATION_TARGET", `${previous.toolName} 无法按当前工具目录重跑`);
            }
            nativeReparse = { calls, requests };
          } else if (ids || target.metadata?.hostedVcpBatches?.length) {
            fail("INVALID_CHAT_GENERATION_TARGET", "请选择由 AIO 本地执行的原生调用");
          }
        }
        const queueMode =
          command.mode === "send"
            ? (command.queueMode ??
              pipeline.settings.uiPreferences.queueReplyMode)
            : undefined;
        const queueKey =
          queueMode === "combined"
            ? fingerprint({
                delegationDepth: command.delegationDepth ?? 0,
                agent: pipeline.agent,
                profile: pipeline.profile,
                userProfile: pipeline.userProfile ?? null,
                settings: pipeline.settings,
                vcpWsUrl: pipeline.vcpWsUrl ?? null,
              })
            : undefined;
        const combined = queueKey
          ? findCombinedGeneration(
              target.id,
              queueKey,
              await this.backend.chatSessions.list(session.id, true),
              session
            )
          : undefined;
        if (combined?.deferredAssistant) {
          const reserved = this.backend.chatSessions.getScope(combined.id)
            ?.session.nodes[combined.assistantNodeId];
          if (reserved)
            executionNodes.addNodeToSession(session, structuredClone(reserved));
        }
        const user =
          command.mode === "send"
            ? await prepareMessageInput(
                session,
                target.id,
                submitted!,
                pipeline,
                combined?.inputNodeIds?.[combined.inputNodeIds.length - 1],
                suppressedToolMacros(toolPlan.delivery),
                subAgentOwner?.inputOrigin
              )
            : undefined;
        let assistant = target;
        const now = new Date().toISOString();
        if (command.mode !== "reparse" || nativeReparse) {
          assistant = executionNodes.createNode({
            role: "assistant",
            content:
              command.mode === "continue" || nativeReparse
                ? structuredClone(target.content)
                : [],
            parentId:
              command.mode === "continue" || nativeReparse
                ? target.parentId
                : (replySource?.nodeId ?? user?.id ?? target.id),
            metadata: {
              ...(replySource ? { toolReplySource: replySource } : {}),
              ...(command.mode === "continue"
                ? cleanMetadataForClone(target.metadata)
                : {}),
              ...(command.mode === "continue"
                ? {
                    isContinuation: true,
                    continuationPrefix: getMessageText(target),
                  }
                : {}),
            },
          });
          executionNodes.addNodeToSession(session, assistant);
        }
        executionNodes.updateActiveLeaf(session, assistant.id);
        assistant.status = "queued";
        assistant.timestamp ??= now;
        assistant.metadata = {
          ...assistant.metadata,
          isQueued: true,
          ...(command.mode !== "reparse"
            ? { waitingPhase: "preparing" as const }
            : {}),
          agentId: pipeline.agent.id,
          agentName: pipeline.agent.name,
          agentDisplayName: pipeline.agent.displayName || pipeline.agent.name,
          agentIcon: pipeline.agent.icon,
          virtualTimeConfig: pipeline.agent.virtualTimeConfig,
          profileId: profile.id,
          profileName: profile.name,
          profileDisplayName: profile.name,
          providerType: profile.type,
          modelId,
          modelName: model.name || modelId,
          modelDisplayName: model.name || modelId,
          modelIcon: model.icon,
        };
        const source =
          user ??
          (command.mode === "reply" && target.role === "user"
            ? target
            : undefined);
        const reference =
          command.mode === "send"
            ? command.input?.knowledgeReference
            : source?.knowledgeReference;
        const preparationNodeIds =
          source && reference
            ? [
                await prepareKnowledgeReference(
                  this.backend,
                  pipeline,
                  session,
                  source,
                  assistant,
                  reference,
                  command.input?.text ?? getMessageText(source)
                ),
              ]
            : [];
        // Avoid undefined fields crossing the durable JSON boundary.
        assistant.metadata = JSON.parse(JSON.stringify(assistant.metadata));
        return {
          ...(subAgentOwner ? { subAgentOwner } : {}),
          session,
          assistantNodeId: assistant.id,
          deferredAssistant: command.mode !== "reparse",
          preparationNodeIds,
          localToolLoop:
            command.mode === "reparse" ||
            ["local_text", "local_native", "vcp_mixed"].includes(
              toolPlan.delivery.transport
            ),
          autoStartQueued:
            pipeline.settings.uiPreferences.autoTriggerGenerationAfterQueue,
          ...(user ? { userNodeId: user.id, queueMode, queueKey } : {}),
          ...(submitted?.sessionMentions && { submittedInput: submitted }),
          binding: {
            agentId: pipeline.agent.id,
            agentRevision: pipeline.agent.repositoryRevision!,
            profileId: profile.id,
            modelId,
          },
        };
      },
      parentGenerationId
        ? this.backend.chatSessions.getScope(parentGenerationId)?.speedTask
        : undefined
    );
    // A replay is resolved before preparing mutable state and never restarts work.
    if (
      pipeline &&
      toolPlan &&
      !pipeline.signal.aborted &&
      !this.jobs.has(receipt.id)
    ) {
      const owner = this.backend.chatSessions.getScope(receipt.id);
      if (owner && !terminal(owner.snapshot.status)) {
        this.jobs.set(receipt.id, {
          owner,
          pipeline,
          command,
          toolPlan,
          nativeReparse,
          display,
        });
        this.wake();
      }
    }
    return receipt;
  }
  private wake() {
    if (this.closing) return;
    this.wakeRequested = true;
    if (this.pumping) return;
    this.pumping = (async () => {
      do {
        this.wakeRequested = false;
        await this.pump();
      } while (this.wakeRequested && !this.closing);
    })()
      .catch((error) => {
        logger.error("生成调度失败", error);
        // A failed schedule must leave observable terminal receipts, not abandoned queued work.
        return Promise.allSettled(
          [...this.jobs.values()]
            .filter((job) => !job.running)
            .map((job) => job.owner.finish("error", "生成调度失败，请重新发起"))
        ).then(() => {});
      })
      .finally(() => {
        this.pumping = undefined;
        if (this.wakeRequested && !this.closing) this.wake();
      });
  }
  private async pump() {
    const candidates = [...this.jobs].filter(([, job]) => !job.running);
    if (!candidates.length) return;
    const ids = new Set(
      candidates.flatMap(([, { owner }]) =>
        owner.snapshot.awaitingStart || terminal(owner.snapshot.status)
          ? []
          : (owner.snapshot.blockedBy ?? [])
      )
    );
    const runs = ids.size
      ? await this.backend.sessions.generations.dependencies([...ids])
      : [];
    const statuses = new Map(runs.map((run) => [run.id, run.status]));
    for (const [id, job] of candidates) {
      if (job.running) continue;
      if (terminal(job.owner.snapshot.status)) {
        this.jobs.delete(id);
        continue;
      }
      if (job.owner.snapshot.awaitingStart) continue;
      if (
        job.owner.snapshot.blockedBy?.some((id) => {
          const status = statuses.get(id);
          return status !== undefined && !terminal(status);
        })
      )
        continue;
      const ancestors = new Set(
        executionNodes
          .getNodePath(job.owner.session, job.owner.receipt.assistantNodeId)
          .slice(0, -1)
          .map((node) => node.id)
      );
      if (
        this.backend.chatSessions
          .resourceRuns(job.owner.receipt.sessionId)
          .some(
            (run) =>
              run.id !== id &&
              (job.owner.snapshot.blockedBy?.includes(run.id) ||
                run.nodeIds.some((nodeId) => ancestors.has(nodeId)))
          )
      )
        continue;
      if (this.closing) break;
      job.running = this.execute(job).finally(() => {
        this.jobs.delete(id);
        this.wake();
      });
      void job.running.catch((error) => logger.error("生成收尾失败", error));
    }
  }
  private plan(
    pipeline: ChatPipelineScope,
    command: ChatGenerationCommand,
    hasMentions: boolean
  ) {
    const plan = resolveChatToolPlan({
      profile: pipeline.profile,
      profiles: pipeline.profiles,
      modelId: pipeline.agent.modelId,
      config: pipeline.agent.toolCallConfig,
      compression: pipeline.agent.parameters?.contextCompression,
      vcpWsUrl: pipeline.vcpWsUrl,
      registration: this.backend.vcpRuntime.distributedRegistration,
      discover: () =>
        pipeline.macros.getToolDefinitions({}, command.mode === "reparse"),
      searchContext: pipeline.macros.searchContext,
      hasMentions,
    });
    if (plan.delivery.conflict)
      fail("CHAT_TOOL_DELIVERY_CONFLICT", plan.delivery.conflict);
    if (hasMentions && !plan.delivery.hasSessionMentions)
      fail("CHAT_TOOL_DELIVERY_CONFLICT", unavailableMentions);
    return plan;
  }
  private async execute({ owner, pipeline, command, toolPlan, display, nativeReparse }: Job) {
    try {
      await owner.start();
      owner.signal.throwIfAborted();
      await executeKnowledgeReferences(this.backend, pipeline, owner);
      owner.signal.throwIfAborted();
      const assistant = owner.session.nodes[owner.receipt.assistantNodeId];
      const replySource = command.retryToolReply
        ? resolveToolReplySource(owner.session.nodes, command.targetNodeId)
        : undefined;
      let path = executionNodes.getNodePath(
        owner.session,
        command.mode === "send"
          ? (owner.snapshot.inputNodeIds?.[
              owner.snapshot.inputNodeIds.length - 1
            ] ?? owner.receipt.userNodeId!)
          : command.mode === "reply"
            ? (replySource?.nodeId ?? command.targetNodeId)
            : assistant.id
      );
      if (nativeReparse) {
        path = path.slice(0, -1);
      } else if (command.mode === "reparse") {
        const index = path.map((node) => node.role).lastIndexOf("user");
        if (index >= 0) path = path.slice(0, index + 1);
      }
      const inputIds =
        owner.snapshot.inputNodeIds ??
        turnInputIds(owner.session, command.targetNodeId);
      const sessionMentions = turnMentions(owner.session, inputIds);
      // The first queued input may have been withdrawn, or a later one may add tools.
      if (
        owner.snapshot.queueMode === "combined" &&
        command.mode === "send" &&
        (!!toolPlan.delivery.hasSessionMentions !==
          !!Object.keys(sessionMentions).length ||
          inputIds.length > 1)
      )
        toolPlan = this.plan(
          pipeline,
          command,
          Object.keys(sessionMentions).length > 0
        );
      const branchOwner = canvasBranchOwner(owner.session, assistant.id);
      pipeline.macros.setVisualPreview(!!display, branchOwner);
      owner.defer(
        this.backend.visualPreviews.begin(
          owner.receipt.id,
          branchOwner,
          display,
          canDeliverPreviews(pipeline, owner.snapshot.binding.modelId)
        )
      );
      const execution = this.singleNodes.createScope(owner, { pipeline });
      await execution.orchestrate({
        session: owner.session,
        assistantNode: assistant,
        pathToUserNode: path,
        firstInputNodeId: inputIds[0],
        sessionMentions,
        toolReplySource: replySource,
        isContinuation: command.mode === "continue",
        isReparse: command.mode === "reparse",
        nativeReparse,
        executionAgent: pipeline.agent,
        effectiveUserProfile: pipeline.userProfile ?? null,
        agentConfig: {
          profileId: owner.snapshot.binding.profileId,
          modelId: owner.snapshot.binding.modelId,
          parameters: pipeline.agent.parameters ?? {},
        },
        abortControllers: new Map(),
        generatingNodes: new Set(),
        toolPlan,
        delegationDepth: owner.snapshot.delegationDepth,
      });
    } catch (error) {
      if (!terminal(owner.snapshot.status))
        await owner.finish(
          "error",
          error instanceof Error ? error.message : "生成执行失败"
        );
    }
  }
  async call(
    method: keyof ChatGenerationRpc,
    value: unknown
  ): Promise<unknown> {
    if (method === "chat.submitGeneration") return this.submit(value);
    assertArguments(value);
    if (method === "chat.listGenerations") {
      if (
        Object.keys(value).some(
          (key) => !["sessionId", "activeOnly"].includes(key)
        ) ||
        (value.activeOnly !== undefined &&
          typeof value.activeOnly !== "boolean")
      )
        fail("INVALID_CHAT_GENERATION", "生成列表参数无效");
      if (value.sessionId !== undefined) identity(value.sessionId);
      return this.backend.chatSessions.list(
        value.sessionId as string | undefined,
        value.activeOnly === true
      );
    }
    identity(value.id);
    if (method === "chat.setGenerationSilent") {
      if (
        Object.keys(value).some((key) => !["id", "isSilent"].includes(key)) ||
        typeof value.isSilent !== "boolean"
      )
        fail("INVALID_CHAT_GENERATION", "请选择本轮工具执行后的停止方式");
      return this.backend.chatSessions.setSilent(value.id, value.isSilent);
    }
    if (method === "chat.updateQueuedInput") {
      const action = value.action;
      if (
        Object.keys(value).some(
          (k) => !["id", "action", "inputId"].includes(k)
        ) ||
        (action !== "interject" && action !== "wait" && action !== "remove")
      )
        fail("INVALID_CHAT_GENERATION", "队列操作无效");
      if (action === "remove") identity(value.inputId);
      const run = await this.backend.chatSessions.changeQueue(
        value.id,
        action,
        value.inputId as string | undefined
      );
      this.wake();
      return run;
    }
    if (
      Object.keys(value).some(
        (key) =>
          ![
            "id",
            ...(method === "chat.readGeneration" ? ["cursor"] : []),
          ].includes(key)
      )
    )
      fail("INVALID_CHAT_GENERATION", "生成任务参数无效");
    if (method === "chat.startGeneration") {
      const run = await this.backend.chatSessions.start(value.id);
      this.wake();
      return run;
    }
    if (method === "chat.cancelGeneration") {
      await this.backend.chatSessions.cancel(value.id);
      this.wake();
      return this.backend.sessions.generations.get(value.id);
    }
    const read = await this.backend.chatSessions.read(
      value.id,
      value.cursor as unknown as ChatGenerationCursor | undefined
    );
    const snapshots = this.backend.visualPreviews.run(value.id)?.snapshots;
    const job = this.jobs.get(value.id);
    if (snapshots?.size && job && !terminal(read.snapshot.status))
      projectStreamingArtifacts(read, job.owner.session, snapshots);
    return read;
  }
  shutdown(reason?: "restart"): Promise<void> {
    if (this.stopping) return this.stopping;
    this.closing = true;
    this.unsubscribe();
    return (this.stopping = (async () => {
      await this.singleNodes.shutdown(reason);
      await Promise.allSettled(this.accepting);
      await this.pumping;
      await Promise.allSettled(
        [...this.jobs.values()].map((job) => job.running)
      );
      this.jobs.clear();
    })());
  }
}
