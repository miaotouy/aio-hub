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
      parseRequests: () => [
        { requestId: "request", toolName: "fixture", args: {} },
      ],
      processCycle: async () => ({
        hasToolRequests: true,
        parsedRequests: [{ args: {} }],
        executionResults: [{ status: "completed" }],
      }),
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
