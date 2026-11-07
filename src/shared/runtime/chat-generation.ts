// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolAgentReference } from "./tools";
/** Public input identity; the backend resolves execution snapshots before accepting it. */
export interface ChatGenerationCommand {
  operationId: string;
  sessionId: string;
  expectedSessionRevision: number;
  targetNodeId: string;
  mode: "reply" | "continue" | "reparse";
  agent: ToolAgentReference;
}
export type ChatGenerationStatus =
  | "queued"
  | "running"
  | "waitingApproval"
  | "completed"
  | "cancelled"
  | "error"
  | "interrupted";
export interface ChatGenerationBinding {
  agentId: string;
  agentRevision: number;
  profileId: string;
  modelId: string;
}
export interface ChatGenerationReceipt {
  id: string;
  operationId: string;
  sessionId: string;
  assistantNodeId: string;
  acceptedSessionRevision: number;
  acceptedAt: number;
}
export interface ChatGenerationSnapshot extends ChatGenerationReceipt {
  revision: number;
  status: ChatGenerationStatus;
  binding: ChatGenerationBinding;
  sessionRevision: number;
  ownerId: string;
  sequence: number;
  updatedAt: number;
  nodeIds: string[];
  streamBytes: number;
  /** Last materialized output fingerprints permit safe multi-lane restart recovery. */
  checkpointOutputHashes?: Record<
    string,
    { contentHash: string; reasoningHash: string }
  >;
  error?: string;
}
export interface ChatGenerationEvent {
  sequence: number;
  type: "status" | "delta" | "checkpoint";
  at: number;
  nodeId?: string;
  delta?: string;
  isReasoning?: boolean;
  offset?: number;
}
export interface ChatGenerationCursor {
  ownerId: string;
  sequence: number;
}
export interface ChatGenerationRead {
  snapshot: ChatGenerationSnapshot;
  events: ChatGenerationEvent[];
  cursor: ChatGenerationCursor;
  reconcile: boolean;
  hasMore: boolean;
  projection?: Array<{
    nodeId: string;
    content: string;
    reasoningContent: string;
  }>;
}
