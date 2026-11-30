// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from "vitest";
import { DEFAULT_TOOL_CALL_CONFIG } from "../../../shared/agents/types";
import {
  runChatOrchestration,
  type ChatOrchestrationPorts,
  type OrchestrateParams,
} from "./chat-orchestrator";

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
