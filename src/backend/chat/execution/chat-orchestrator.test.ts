// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from "vitest";
import { DEFAULT_TOOL_CALL_CONFIG } from "../../../shared/agents/types";
import {
  runChatOrchestration,
  type ChatOrchestrationPorts,
  type OrchestrateParams,
} from "./chat-orchestrator";
import { executionNodes } from "../execution-nodes";
import { insertCompressionCheckpoint } from "./compression-checkpoint";
import { resolveToolReplySource } from "../../../shared/chat/tool-reply-recovery";
import { effectiveChatHistory } from "../../../shared/chat/effective-history";
import type { ParsedToolRequest } from "../../../shared/tool-calling/types";
import { textMessageParts } from "../../../shared/chat/content";
import { ContextCompacted } from "./agent-compaction";

it.each([undefined, 2])(
  "uses the shared default iteration limit while respecting explicit %s",
  async (maxIterations) => {
    const assistantNode = {
      id: "answer",
      parentId: "user",
      childrenIds: [],
      role: "assistant",
      content: "",
      status: "waiting",
      timestamp: "2026-11-14T00:00:00Z",
    };
    const params = {
      session: { id: "session", nodes: { answer: assistantNode } },
      assistantNode,
      pathToUserNode: [],
      agentConfig: { profileId: "profile", modelId: "model", parameters: {} },
      executionAgent: {
        id: "agent",
        toolCallConfig: {
          ...DEFAULT_TOOL_CALL_CONFIG,
          enabled: true,
          maxIterations,
        },
      },
      effectiveUserProfile: null,
      abortControllers: new Map(),
      generatingNodes: new Set(),
      consumeTextCallsLocally: true,
    } as unknown as OrchestrateParams;
    const execute = vi.fn(async () => ({
      response: { content: "tool request" },
    }));
    const ports = {
      executeSingleNode: execute,
      parseRequests: () =>
        [0, 1, 2].map(() => ({
          requestId: "request",
          toolName: "fixture",
          args: {},
        })),
      processCycle: async (
        ...[_input, _config, _approve, status]: Parameters<
          ChatOrchestrationPorts["processCycle"]
        >
      ) => {
        const node = Object.values(params.session.nodes!)
          .reverse()
          .find((node) => node.role === "tool")!;
        const states = () =>
          node.metadata!.toolCalls!.map((call) => call.status);
        expect(node.status).toBe("generating");
        expect(states()).toEqual(["pending", "pending", "pending"]);
        status("request", "completed", undefined, 0);
        status("request", "executing", undefined, 1);
        expect(node.status).toBe("generating");
        expect(states()).toEqual(["completed", "executing", "pending"]);
        status("request", "awaiting_approval", undefined, 1);
        expect(node.status).toBe("waiting");
        status("request", "completed", undefined, 1);
        expect(node.status).toBe("generating");
        expect(states()).toEqual(["completed", "completed", "pending"]);
        status("request", "completed", undefined, 2);
        return {
          hasToolRequests: true,
          parsedRequests: [{ args: {} }, { args: {} }, { args: {} }],
          executionResults: [0, 1, 2].map(() => ({
            requestId: "request",
            toolName: "fixture",
            status: "success",
            result: "ok",
            durationMs: 0,
          })),
        };
      },
      formatCycleResults: () => "ok",
      waitForContextCompression: async () => false,
      getNodePath: () => [],
      updateActiveLeaf: () => {},
      persistSession: async () => {},
      generateSessionTopic: () => {},
      handleNodeError: vi.fn(),
      logger: { info: () => {}, warn: () => {} },
    } as unknown as ChatOrchestrationPorts;
    const result = await runChatOrchestration(params, ports);
    expect(result.error).toBeUndefined();
    const expected = maxIterations ?? DEFAULT_TOOL_CALL_CONFIG.maxIterations;
    expect(result).toMatchObject({
      status: "complete",
      iterations: expected,
      stopReason: "iteration-limit",
    });
    expect(execute).toHaveBeenCalledTimes(expected);
    expect(params.generatingNodes.size).toBe(0);
  }
);

it.each(["system", "user", "assistant"] as const)(
  "resumes from the %s checkpoint after compaction reaches the tool iteration limit",
  async (summaryRole) => {
    const root = executionNodes.createNode({
      role: "system",
      content: "",
      parentId: null,
    });
    const user = executionNodes.createNode({
      role: "user",
      content: "Finish the task",
      parentId: root.id,
    });
    const assistant = executionNodes.createNode({
      role: "assistant",
      content: "compact",
      parentId: user.id,
    });
    root.childrenIds.push(user.id);
    user.childrenIds.push(assistant.id);
    const params = {
      session: {
        id: "session",
        rootNodeId: root.id,
        activeLeafId: assistant.id,
        nodes: { [root.id]: root, [user.id]: user, [assistant.id]: assistant },
      },
      assistantNode: assistant,
      pathToUserNode: [root, user],
      isReparse: true,
      agentConfig: { profileId: "profile", modelId: "model", parameters: {} },
      executionAgent: {
        id: "agent",
        toolCallConfig: {
          ...DEFAULT_TOOL_CALL_CONFIG,
          enabled: true,
          maxIterations: 1,
        },
      },
      toolPlan: { compaction: true, delivery: { transport: "local_text" } },
      abortControllers: new Map(),
      generatingNodes: new Set(),
    } as unknown as OrchestrateParams;
    const request = {
      requestId: "compact",
      toolId: "chat-runtime",
      toolName: "chat-runtime.context_compact",
      methodName: "context_compact",
      args: { handoff: "Saved handoff" },
      rawBlock: "compact",
    } satisfies ParsedToolRequest;
    let checkpointId!: string;
    const ports = {
      parseRequests: (text: string) => (text === "compact" ? [request] : []),
      processCycle: async () => ({
        hasToolRequests: false,
        parsedRequests: [],
        executionResults: [],
      }),
      formatCycleResults: () => "Context compacted",
      persistSession: async () => {},
      generateSessionTopic: () => {},
      getNodePath: executionNodes.getNodePath,
      updateActiveLeaf: executionNodes.updateActiveLeaf,
      logger: { info() {}, warn() {} },
      handleNodeError: vi.fn(),
      compactContext: async (parentId: string) => {
        const checkpoint = executionNodes.createNode({
          role: summaryRole,
          parentId,
          content: "Saved handoff",
          metadata: {
            isCompressionNode: true,
            compressedNodeIds: executionNodes
              .getNodePath(params.session, parentId)
              .filter((node) => node.parentId)
              .map((node) => node.id),
          },
        });
        insertCompressionCheckpoint(params.session, checkpoint);
        checkpointId = checkpoint.id;
        return checkpoint;
      },
    } as unknown as ChatOrchestrationPorts;
    const result = await runChatOrchestration(params, ports);
    expect(result).toMatchObject({
      status: "complete",
      stopReason: "iteration-limit",
    });
    const saved = params.session.nodes[result.nodeId];
    expect(saved.metadata?.isCompressionNode).toBeUndefined();
    expect(saved.parentId).toBe(checkpointId);
    expect(params.session.activeLeafId).toBe(saved.id);
    const source = resolveToolReplySource(params.session.nodes, saved.id);
    expect(source).toEqual({ nodeId: checkpointId });
    expect(
      effectiveChatHistory(
        executionNodes.getNodePath(params.session, source!.nodeId)
      )
        .filter((node) => node.parentId)
        .map((node) => node.id)
    ).toEqual([checkpointId]);
    // Public retry acceptance uses this source as the new reply's parent.
    params.isReparse = false;
    params.assistantNode = executionNodes.createNode({
      role: "assistant",
      parentId: source!.nodeId,
      content: "",
    });
    executionNodes.addNodeToSession(params.session, params.assistantNode);
    params.pathToUserNode = executionNodes.getNodePath(
      params.session,
      source!.nodeId
    );
    params.toolReplySource = source;
    ports.waitForContextCompression = async () => false;
    ports.executeSingleNode = vi.fn(async (input) => {
      expect(
        effectiveChatHistory(input.currentPathToUserNode)
          .filter((node) => node.parentId)
          .map((node) => node.id)
      ).toEqual([checkpointId]);
      input.assistantNode.content = textMessageParts("Task complete");
      return { response: { content: "Task complete" }, messagesForRequest: [] };
    });
    const continued = await runChatOrchestration(params, ports);
    expect(continued.status, String(continued.error)).toBe("complete");
    expect(ports.executeSingleNode).toHaveBeenCalledOnce();
  }
);
it.each([false, true])(
  "keeps the latest tail and capacity recovery budget after adopting an older candidate, forced=%s",
  async (forced) => {
    const root = executionNodes.createNode({
      role: "system",
      content: "",
      parentId: null,
    });
    const user = executionNodes.createNode({
      role: "user",
      content: "Task",
      parentId: root.id,
    });
    const tail = executionNodes.createNode({
      role: "tool",
      content: "New tool evidence",
      parentId: user.id,
    });
    const assistant = executionNodes.createNode({
      role: "assistant",
      content: "",
      parentId: tail.id,
      status: "waiting",
    });
    root.childrenIds = [user.id];
    user.childrenIds = [tail.id];
    tail.childrenIds = [assistant.id];
    const session = {
      id: "session",
      rootNodeId: root.id,
      activeLeafId: assistant.id,
      updatedAt: "2026-12-04",
      history: [],
      historyIndex: -1,
      nodes: {
        [root.id]: root,
        [user.id]: user,
        [tail.id]: tail,
        [assistant.id]: assistant,
      },
    };
    const params = {
      session,
      assistantNode: assistant,
      pathToUserNode: [root, user, tail],
      executionAgent: {
        id: "agent",
        toolCallConfig: { ...DEFAULT_TOOL_CALL_CONFIG, enabled: false },
      },
      agentConfig: { profileId: "profile", modelId: "model", parameters: {} },
      abortControllers: new Map(),
      generatingNodes: new Set(),
    } as unknown as OrchestrateParams;
    let stage = forced ? -1 : 0;
    let olderId = "",
      latestId = "";
    const execute = vi.fn<ChatOrchestrationPorts["executeSingleNode"]>(
      async (input) => {
        if (stage === -1) {
          stage++;
          input.onReplyAttempt?.({
            contextCompaction: true,
            pendingTools: false,
            text: "Saved VCP evidence",
          });
          input.assistantNode.content = textMessageParts("Saved VCP evidence");
          return {
            response: { content: "Saved VCP evidence" },
            messagesForRequest: [],
          };
        }
        if (stage === 0) {
          stage++;
          const checkpoint = executionNodes.createNode({
            role: "system",
            parentId: user.id,
            content: "Older summary",
            metadata: { isCompressionNode: true, compressedNodeIds: [user.id] },
          });
          insertCompressionCheckpoint(session, checkpoint);
          olderId = checkpoint.id;
          throw new ContextCompacted(checkpoint.id, false);
        }
        if (stage === 1) {
          expect(input.automaticCompactionAttempted).toBe(false);
          expect(input.forceCompaction).toBe(forced);
          expect(
            effectiveChatHistory(input.currentPathToUserNode).map(
              (node) => node.id
            )
          ).toContain(olderId);
          expect(input.currentPathToUserNode.map((node) => node.id)).toContain(
            tail.id
          );
          stage++;
          if (!forced)
            return { response: { content: "" }, messagesForRequest: [] };
        }
        if (stage === 2) {
          expect(input.automaticCompactionAttempted).toBe(false);
          expect(input.currentPathToUserNode.map((node) => node.id)).toContain(
            tail.id
          );
          stage++;
          const boundary =
            input.currentPathToUserNode[input.currentPathToUserNode.length - 1];
          const checkpoint = executionNodes.createNode({
            role: "system",
            parentId: boundary.id,
            content: "Latest complete summary",
            metadata: {
              isCompressionNode: true,
              compressedNodeIds: effectiveChatHistory(
                input.currentPathToUserNode
              )
                .filter((node) => node.parentId)
                .map((node) => node.id),
            },
          });
          insertCompressionCheckpoint(session, checkpoint);
          latestId = checkpoint.id;
          throw new ContextCompacted(checkpoint.id);
        }
        expect(input.automaticCompactionAttempted).toBe(true);
        expect(input.forceCompaction).toBe(false);
        expect(
          effectiveChatHistory(input.currentPathToUserNode)
            .filter((node) => node.parentId)
            .map((node) => node.id)
        ).toEqual([latestId]);
        input.assistantNode.content = textMessageParts("Done");
        return { response: { content: "Done" }, messagesForRequest: [] };
      }
    );
    const ports = {
      executeSingleNode: execute,
      getRequestSettings: () => ({ maxRetries: 1, retryInterval: 0 }),
      waitForContextCompression: async () => false,
      getNodePath: executionNodes.getNodePath,
      updateActiveLeaf: executionNodes.updateActiveLeaf,
      persistSession: async () => {},
      parseRequests: () => [],
      generateSessionTopic: () => {},
      handleNodeError: vi.fn(),
      logger: { info() {}, warn() {} },
    } as unknown as ChatOrchestrationPorts;
    const result = await runChatOrchestration(params, ports);
    expect(result.status, String(result.error)).toBe("complete");
    expect(execute).toHaveBeenCalledTimes(4);
  }
);
