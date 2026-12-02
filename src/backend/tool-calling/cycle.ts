// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import type { ToolCallingProtocol } from "../../shared/tool-calling/protocol";
import type { ToolCallConfig } from "../../shared/agents/types";
import type {
  ToolCallCycleResult,
  ParsedToolRequest,
  ToolExecutionResult,
  ToolApprovalResult,
  ToolApprovalSecurityContext,
  ToolStatusObserver,
} from "../../shared/tool-calling/types";
import type { ToolContext } from "@/services/types";

export interface ToolCallEngineOptions {
  protocol: ToolCallingProtocol;
  config: ToolCallConfig;
  signal?: AbortSignal;
  agent?: ToolContext["agent"];
  /** 子智能体派发深度，向下透传至 ToolContext.delegationDepth */
  delegationDepth?: number;
  modelBinding?: ToolContext["modelBinding"];
  onBeforeExecute?: (
    request: ParsedToolRequest,
    security?: ToolApprovalSecurityContext
  ) => Promise<ToolApprovalResult | boolean>;
  onStatusChange?: ToolStatusObserver;
}

/**
 * 将执行结果格式化为可注入上下文的文本
 */
export function formatResultsForContext(
  results: ToolExecutionResult[],
  protocol: ToolCallingProtocol
): string {
  return protocol.formatToolResults(results);
}

export interface ToolCallCyclePorts {
  parseRequests(
    text: string,
    protocol: ToolCallingProtocol
  ): ParsedToolRequest[];
  refresh(requests: readonly ParsedToolRequest[]): Promise<unknown>;
  validateRequest(request: ParsedToolRequest): ParsedToolRequest;
  executeRequests: ReturnType<
    typeof import("./request-executor").createToolRequestExecutor
  >;
}
/** Production parsing, validation and execution order, with host-owned services. */
export function createToolCallCycle(ports: ToolCallCyclePorts) {
  return async function processToolCallCycle(
    input: string | ParsedToolRequest[],
    options: ToolCallEngineOptions
  ): Promise<ToolCallCycleResult> {
    const requests =
      typeof input === "string"
        ? ports.parseRequests(input, options.protocol)
        : input;
    if (requests.length === 0)
      return {
        hasToolRequests: false,
        parsedRequests: [],
        executionResults: [],
      };
    options.signal?.throwIfAborted();
    await ports.refresh(requests);
    const parsedRequests = requests.map(ports.validateRequest);
    const executionResults = await ports.executeRequests(
      parsedRequests,
      options
    );
    return { hasToolRequests: true, parsedRequests, executionResults };
  };
}
