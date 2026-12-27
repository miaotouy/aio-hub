// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { waitForOwnerTask } from "../../utils/waitForOwnerOperation";
import { callLogLabel } from "../../shared/runtime/call-logs";
import { recentUserIntent } from "../../shared/chat/user-intent";
import { buildApprovalConversation } from "../../shared/chat/approval-context";
import { isMediaDelivery } from "../../shared/runtime/media-generation";
import { hasMediaReceipt } from "../media-generation/task-status";
import type { LocalMediaReference } from "../../types/local-media";
import { extendMediaScope } from "./image-references";
import { executionNodes } from "./execution-nodes";
import type { ToolMediaScope } from "../tools/types";
import type { BackendToolRuntime } from "../tools/runtime";
import type { BackendToolRegistry } from "../tools/registry";
import type { ChatGenerationSessionScope } from "./generation-session-runtime";
import type { createToolTaskWaiter } from "../../shared/runtime/tool-client";
import type {
  ToolDescriptor,
  ToolTaskSnapshot,
} from "../../shared/runtime/tools";
import type { ChatOrchestrationPorts } from "./execution/chat-orchestrator";
import type {
  ToolCallCycleResult,
  ParsedToolRequest,
} from "../../shared/tool-calling/types";
import {
  createToolCallCycle,
  formatResultsForContext,
} from "../tool-calling/cycle";
import { createToolRequestExecutor } from "../tool-calling/request-executor";
import { validateToolRequest } from "../../shared/tool-calling/validator";
import { VcpToolCallingProtocol } from "../../shared/tool-calling/vcp-protocol-core";
import { createModuleLogger } from "../logging";
const logger = createModuleLogger("backend/chat/tool-cycle");
type WaitForTask = ReturnType<typeof createToolTaskWaiter>;
export interface ChatToolCycleScope {
  parseRequests: ChatOrchestrationPorts["parseRequests"];
  formatCycleResults: ChatOrchestrationPorts["formatCycleResults"];
  processCycle: ChatOrchestrationPorts["processCycle"];
  flush(): Promise<void>;
  dispose(): Promise<void>;
}
/** Internal adapter for the complete production tool cycle, tied to an accepted generation. */
export class ChatToolCycleRuntime {
  constructor(
    private readonly tools: BackendToolRuntime,
    private readonly registry: BackendToolRegistry,
    private readonly waitForTask: WaitForTask,
    private readonly ready: () => Promise<void> = async () => {}
  ) {}
  createScope(owner: ChatGenerationSessionScope): ChatToolCycleScope {
    owner.signal.throwIfAborted();
    const binding = owner.snapshot.binding;
    const controller = new AbortController();
    const signal = AbortSignal.any([owner.signal, controller.signal]);
    const protocol = new VcpToolCallingProtocol(logger);
    const taskIds = new Set<string>();
    const submissions = new Set<Promise<ToolTaskSnapshot>>();
    const executions = new Set<Promise<ToolCallCycleResult>>();
    const waiting = new Set<string>();
    const speedSteps = new Map<string, { name: string; started: number }>();
    const recordTool = (id: string, status: ToolTaskSnapshot["status"]) => {
      const step = speedSteps.get(id);
      if (
        !step ||
        !owner.speedTask ||
        status === "waitingApproval" ||
        status === "running" ||
        status === "accepted"
      )
        return;
      speedSteps.delete(id);
      owner.recordSpeedTool({
        id,
        name: step.name,
        offsetMs: step.started - owner.speedTask.origin,
        durationMs: performance.now() - step.started,
        status: status === "completed" ? "succeeded" : status,
      });
    };
    let catalog: ToolDescriptor[] = [];
    let waitingStatus = false;
    let statusWrites = Promise.resolve();
    let statusError: unknown;
    let draining: Promise<void> | undefined;
    let disposed: Promise<void> | undefined;
    const drainTasks = () =>
      (draining ??= (async () => {
        // Submission acknowledgements may arrive after the parent's cancellation.
        await Promise.allSettled(submissions);
        const results = await Promise.allSettled(
          [...taskIds].map((id) => this.tools.cancelAndDrain(id))
        );
        const failure = results.find((result) => result.status === "rejected");
        if (failure?.status === "rejected") throw failure.reason;
      })());
    const abort = () => {
      for (const id of speedSteps.keys()) recordTool(id, "cancelled");
      void drainTasks().catch((error) =>
        logger.warn("生成工具任务回收失败", error)
      );
    };
    signal.addEventListener("abort", abort, { once: true });
    const setWaiting = (id: string, value: boolean) => {
      if (value) waiting.add(id);
      else waiting.delete(id);
      const next = waiting.size > 0;
      if (waitingStatus === next || signal.aborted) return;
      waitingStatus = next;
      statusWrites = statusWrites
        .then(async () => {
          if (!signal.aborted) await owner.setWaitingApproval(next);
        })
        .catch((error) => {
          statusError ??= error;
          controller.abort(error);
        });
    };
    const createExecutor = (
      cycleCatalog: ToolDescriptor[],
      mediaScope?: ToolMediaScope,
      approvalNodeId = owner.receipt.assistantNodeId,
      childSignal?: AbortSignal
    ) =>
      createToolRequestExecutor({
        queuesAfterApproval: true,
        submitUser: async () => {
          throw new Error("聊天工具调用需要已接受的智能体身份");
        },
        submitAgent: (command, after) => {
          signal.throwIfAborted();
          childSignal?.throwIfAborted();
          const started = performance.now();
          const task = this.tools
            .submitOwnedAgent(
              command,
              {
                kind: "chatGeneration",
                sessionId: owner.receipt.sessionId,
                generationId: owner.receipt.id,
              },
              recentUserIntent(
                executionNodes.getNodePath(owner.session, approvalNodeId)
              ) || undefined,
              after
                ? {
                    ...mediaScope,
                    waitForTurn: async (signal) => {
                      await waitForOwnerTask(after, signal);
                      return mediaScope;
                    },
                  }
                : mediaScope,
              buildApprovalConversation(
                executionNodes.getNodePath(owner.session, approvalNodeId)
              )
            )
            .then(async (receipt) => {
              taskIds.add(receipt.id);
              if (owner.speedTask) {
                const tool = cycleCatalog.find(
                  ({ id }) => id === command.toolId
                );
                const method = tool?.methods.find(
                  ({ name }) => name === command.method
                );
                speedSteps.set(receipt.id, {
                  name:
                    callLogLabel(method?.displayName || tool?.name) ?? "工具",
                  started,
                });
                recordTool(receipt.id, receipt.status);
              }
              if (signal.aborted || childSignal?.aborted) {
                recordTool(receipt.id, "cancelled");
                await this.tools.cancelAndDrain(receipt.id);
              }
              return receipt;
            })
            .finally(() => submissions.delete(task));
          submissions.add(task);
          return task;
        },
        waitForTask: async (id, observer) => {
          try {
            const task = await this.waitForTask(id, {
              ...observer,
              signal: observer?.signal
                ? AbortSignal.any([signal, observer.signal])
                : signal,
              onProgress: (task) => {
                setWaiting(id, task.status === "waitingApproval");
                observer?.onProgress?.(task);
              },
            });
            recordTool(id, task.status);
            // Once acknowledged, only explicit cancellation or backend shutdown
            // stops the media task. Preflight and approvals stay turn-owned.
            if (task.status === "completed" && hasMediaReceipt(task))
              taskIds.delete(id);
            // Serial calls in this batch can use a finished receipt before history is rebuilt.
            if (
              task.status === "completed" &&
              (isMediaDelivery(task.toolId, task.method) ||
                (task.toolId === "comfyui" &&
                  task.method === "run_workflow")) &&
              task.agent?.id === binding.agentId &&
              task.owner?.generationId === owner.receipt.id
            ) {
              const result = task.result as
                | {
                    success?: boolean;
                    type?: string;
                    localMedia?: LocalMediaReference[];
                  }
                | undefined;
              if (
                result?.success === true &&
                (result.type === "image" || task.method === "generate_image") &&
                result.localMedia
              )
                mediaScope = extendMediaScope(
                  mediaScope ?? {},
                  result.localMedia
                );
            }
            return task;
          } finally {
            if (childSignal?.aborted && !signal.aborted && taskIds.has(id))
              await this.tools.cancelAndDrain(id);
            setWaiting(id, false);
          }
        },
      });
    const parseRequests = (text: string): ParsedToolRequest[] => {
      const requests = protocol.parseToolRequests(text);
      for (const request of requests) {
        const method = catalog
          .find((tool) => tool.id === request.toolId)
          ?.methods.find((method) => method.name === request.methodName);
        if (method?.displayName) request.methodDisplayName = method.displayName;
      }
      return requests;
    };
    const createCycle = (
      mediaScope?: ToolMediaScope,
      approvalNodeId?: string,
      childSignal?: AbortSignal
    ) => {
      // Parallel child calls can refresh different tools in the same turn.
      const cycleCatalog: ToolDescriptor[] = [];
      const execute = createExecutor(
        cycleCatalog,
        mediaScope,
        approvalNodeId,
        childSignal
      );
      return createToolCallCycle({
        parseRequests,
        refresh: async (requests) => {
          await this.ready();
          signal.throwIfAborted();
          const available = new Set(
            this.registry.list().map((tool) => tool.id)
          );
          const selected = await this.registry.describe(
            requests
              .map((request) => request.toolId)
              .filter((id) => available.has(id)),
            signal
          );
          cycleCatalog.push(...selected);
          catalog = selected;
        },
        validateRequest: (request) =>
          validateToolRequest(request, (id) =>
            cycleCatalog.find((tool) => tool.id === id)
          ),
        executeRequests: (requests, options) =>
          execute(requests, { ...options, captureResult: !!childSignal }),
      });
    };
    const flush = async () => {
      await statusWrites;
      if (statusError) throw statusError;
    };
    const dispose = () =>
      (disposed ??= (async () => {
        controller.abort();
        await drainTasks();
        await Promise.allSettled(executions);
        await flush();
        signal.removeEventListener("abort", abort);
      })());
    owner.defer(dispose);
    return {
      parseRequests,
      formatCycleResults: (results) =>
        formatResultsForContext(results, protocol),
      processCycle: (
        text,
        config,
        onBeforeExecute,
        onStatusChange,
        _agent,
        delegationDepth,
        modelBinding,
        externalSignal,
        mediaScope,
        approvalNodeId,
        childSignal
      ) => {
        signal.throwIfAborted();
        externalSignal?.throwIfAborted();
        const abortCycle = () => controller.abort(externalSignal?.reason);
        externalSignal?.addEventListener("abort", abortCycle, { once: true });
        const cycleSignal = externalSignal
          ? AbortSignal.any([signal, externalSignal])
          : signal;
        const operation = createCycle(
          mediaScope,
          approvalNodeId,
          childSignal
        )(text, {
          protocol,
          config,
          agent: { id: binding.agentId },
          signal: childSignal
            ? AbortSignal.any([cycleSignal, childSignal])
            : cycleSignal,
          delegationDepth,
          modelBinding,
          onBeforeExecute,
          onStatusChange,
        })
          .then(async (result) => {
            await flush();
            return result;
          })
          .finally(() => {
            executions.delete(operation);
            externalSignal?.removeEventListener("abort", abortCycle);
          });
        executions.add(operation);
        return operation;
      },
      flush,
      dispose,
    };
  }
}
