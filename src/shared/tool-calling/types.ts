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

import type { ToolResultWithLocalMedia } from "@/services/types";

export interface ParsedToolRequest {
  /** Client-owned submission identity, independent of model-provided request IDs. */
  operationId?: string;
  requestId: string;
  /** 工具 ID (例如: tool-calling) */
  toolId: string;
  /** 方法名称 (例如: testAsyncTask) */
  methodName: string;
  /** 方法显示名称 (例如: 测试异步任务) */
  methodDisplayName?: string;
  /** 原始工具名称 (可能为扁平化格式，用于向下兼容) */
  toolName: string;
  rawBlock: string;
  args: Record<string, string>;
  /** JSON values from a native model call; args remains the display projection. */
  nativeArgs?: import("../runtime/tools").ToolArguments;
  /** Only a combined native keyword lookup can request a second, independently admitted call. */
  resolveUniqueWorkflow?: boolean;
  validation?: {
    isValid: boolean;
    reason?: string;
    errors?: string[];
  };
}

export interface ToolExecutionResult extends ToolResultWithLocalMedia {
  requestId: string;
  toolName: string;
  status: "success" | "error" | "denied";
  result: string;
  /** Transient structured value consumed only by local native composition. */
  structuredResult?: unknown;
  /** Submission or observation failed, or the backend interrupted the task. */
  interrupted?: boolean;
  durationMs: number;
  metadata?: Record<string, unknown>;
}

export interface ToolCallCycleResult {
  parsedRequests: ParsedToolRequest[];
  executionResults: ToolExecutionResult[];
  hasToolRequests: boolean;
}

export type ToolApprovalResult = "approved" | "rejected";

/** Live timestamps use the same origin as the final execution receipt. */
export type ToolStatusObserver = (
  requestId: string,
  status: ToolCallStatus,
  dispatch?: { taskId: string; childSessionId: string },
  callIndex?: number,
  timing?: { startedAt: number } | { durationMs: number }
) => void;

/** 从安全策略检查到审批入口透传的实际执行上下文。 */
export interface ToolApprovalSecurityContext {
  backendPolicyOwned?: boolean;
  backendAudit?: import("../../services/decision-arbiter/types").ArbiterAuditInfo;
  forceApproval: boolean;
  /** Aborted when this approval is resolved elsewhere or the observer leaves. */
  signal?: AbortSignal;
  effectiveArgs?: Record<string, unknown>;
  toolDescription?: string;
}

export type ToolCallStatus =
  "pending" | "executing" | "awaiting_approval" | "completed" | "error";

export interface ToolSecurityPolicyResult {
  status: "allow" | "approve" | "block";
  message?: string;
}
