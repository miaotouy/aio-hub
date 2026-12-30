// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { MessagePart, MessagePartEvent } from "@aiohub/llm-core";
import type { ToolAgentReference } from "./tools";
import type { VirtualTextAttachment } from "../chat/types/virtual-attachment";
/** Draft input; asset metadata, identity snapshots and macro expansion come from the backend. */
export interface ChatMessageInput {
  sessionMentions?: import("../chat/session-mentions").SessionMentions;
  text: string;
  attachmentIds?: string[];
  virtualAttachments?: VirtualTextAttachment[];
  enableMacroParsing?: boolean;
  knowledgeReference?: import("../knowledge/types").KnowledgeReference;
}
/** Public input identity; the backend resolves execution snapshots before accepting it. */
export interface ChatGenerationCommand {
  thinkingOverride?: import("../chat/llm").ThinkingOverride;
  operationId: string;
  sessionId: string;
  expectedSessionRevision: number;
  targetNodeId: string;
  /** For send, targetNodeId is the explicit parent of the new user message. */
  mode: "send" | "reply" | "continue" | "reparse";
  /** Reply from the saved tool-result boundary of the target's recovery state. */
  retryToolReply?: boolean;
  nativeReparseRequestIds?: string[];
  /** Required for send; other modes use the saved target. */
  input?: ChatMessageInput;
  /** Local relay sender for this turn only; never changes the Agent or global profile. */
  relayProfileId?: string;
  /** Send queue policy; omitted uses the saved chat preference. */
  queueMode?: "combined" | "chained";
  /** Composer sends wait outside the conversation tree. */
  branchQueue?: boolean;
  /** Reading intent captured before the window starts preparing a send. */
  composer?: { followTail: boolean; path: string };
  agent: ToolAgentReference;
  delegationDepth?: number;
  modelOverride?: { profileId: string; modelId: string };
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
  /** Accepted input identity; a busy composer branch publishes its node on admission. */
  userNodeId?: string;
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
    { contentHash: string; replayHash?: string; reasoningHash?: string }
  >;
  error?: string;
  /** Accepted ancestor runs must release their resources before this lane starts. */
  blockedBy?: string[];
  queueMode?: "combined" | "chained";
  /** Queued input waits for explicit user start when automatic queue execution is disabled. */
  awaitingStart?: boolean;
  delegationDepth?: number;
  /** User messages sharing one queued reply, in accepted order. */
  inputNodeIds?: string[];
  /** Accepted explicit Knowledge tools preceding the initial assistant. */
  preparationNodeIds?: string[];
  /** Initial reply is reserved outside the conversation while preparing its request. */
  deferredAssistant?: boolean;
  /** Existing message used to stop a reply or continuation before its first output. */
  preparationSourceId?: string;
  /** Stable branch address; retained after admission so subsequent queued inputs follow its tail. */
  branchAnchorId?: string;
  localToolLoop?: boolean;
  /** Stop after saving the current tool round's results. */
  isSilent?: boolean;
  pendingBranch?: {
    targetId: string;
    localHandoff: boolean;
    /** Physical VCP request advertised the tool-boundary control protocol. */
    remoteHandoff?: boolean;
    stopUnconfirmed?: boolean;
    entries: Array<{
      preview: string;
      input?: ChatMessageInput;
      user: import("../chat/types/message").ChatMessageNode;
      tools: import("../chat/types/message").ChatMessageNode[];
    }>;
    assistant: import("../chat/types/message").ChatMessageNode;
    interject?: boolean;
    claimed?: boolean;
  };
  /** Internal frozen-execution fingerprint used to admit a combined input. */
  queueKey?: string;
}
export type ChatGenerationPartUpdate =
  | Exclude<MessagePartEvent, { type: "part-delta" }>
  | (Extract<MessagePartEvent, { type: "part-delta" }> & { offset: number });

export interface ChatGenerationEvent {
  sequence: number;
  type: "status" | "part-delta" | "part-start" | "part-end" | "checkpoint";
  at: number;
  nodeId?: string;
  delta?: string;
  partId?: string;
  part?: MessagePart;
  index?: number;
  offset?: number;
  /** A transformed checkpoint requires a new full stream projection. */
  refreshOutput?: boolean;
}
export interface ChatGenerationCursor {
  ownerId: string;
  sequence: number;
}
/** Full display-only arguments received so far; execution consumes the final provider response. */
export interface NativeToolPreview {
  nodeId: string;
  calls: Array<{
    index: number;
    name: string;
    toolId?: string;
    methodName?: string;
    text: string;
    /** Length of text in UTF-16 code units, including split surrogate pairs. */
    length: number;
    pathBased?: boolean;
    /** Typed argument snapshot from a path-based provider. */
    fields?: Record<string, unknown>;
    /** Top-level key currently being written, cleared when the path-based call closes. */
    activeField?: string;
  }>;
}
export interface ChatGenerationRead {
  nativeToolPreview?: NativeToolPreview;
  snapshot: ChatGenerationSnapshot;
  preparation?: string;
  /** Current model call, including locally assembled input before the first byte. */
  contextUsage?: import("../chat/context-usage").RequestContextUsage;
  /** Live reports read from the generation owner; checkpoints persist the same metadata. */
  usage?: Array<{
    nodeId: string;
    providerUsage: import("@aiohub/llm-core").TokenUsage;
    incomplete: boolean;
  }>;
  /** Live work snapshots for newly completed markers. Never part of the journal. */
  streamingArtifacts?: Array<{
    nodeId: string;
    artifact: import("../chat/preview-artifacts").PreviewArtifact;
  }>;
  events: ChatGenerationEvent[];
  cursor: ChatGenerationCursor;
  reconcile: boolean;
  hasMore: boolean;
  projection?: Array<{
    nodeId: string;
    parts: MessagePart[];
    activePartIds: string[];
  }>;
}

export interface ChatGenerationRpc {
  "chat.submitGeneration": {
    params: ChatGenerationCommand & {
      themeVariables?: Record<string, string>;
      previewEnvironment?: import("../chat/preview-artifacts").PreviewEnvironment;
    };
    result: ChatGenerationReceipt;
  };
  "chat.readGeneration": {
    params: { id: string; cursor?: ChatGenerationCursor };
    result: ChatGenerationRead;
  };
  "chat.listGenerations": {
    params: { sessionId?: string; activeOnly?: boolean };
    result: ChatGenerationSnapshot[];
  };
  "chat.updateQueuedInput": {
    params: {
      id: string;
      action: "interject" | "wait" | "remove";
      inputId?: string;
    };
    result: ChatGenerationSnapshot;
  };
  "chat.startGeneration": {
    params: { id: string };
    result: ChatGenerationSnapshot;
  };
  "chat.cancelGeneration": {
    params: { id: string };
    result: ChatGenerationSnapshot;
  };
  "chat.setGenerationSilent": {
    params: { id: string; isSilent: boolean };
    result: ChatGenerationSnapshot;
  };
}
export const CHAT_GENERATION_METHODS = [
  "chat.submitGeneration",
  "chat.readGeneration",
  "chat.listGenerations",
  "chat.cancelGeneration",
  "chat.startGeneration",
  "chat.updateQueuedInput",
  "chat.setGenerationSilent",
] as const satisfies readonly (keyof ChatGenerationRpc)[];
export function createChatGenerationClient(transport: {
  call<M extends keyof ChatGenerationRpc>(
    method: M,
    payload: ChatGenerationRpc[M]["params"]
  ): Promise<ChatGenerationRpc[M]["result"]>;
}) {
  return {
    submit: (command: ChatGenerationCommand) =>
      transport.call("chat.submitGeneration", command),
    read: (id: string, cursor?: ChatGenerationCursor) =>
      transport.call("chat.readGeneration", {
        id,
        ...(cursor ? { cursor } : {}),
      }),
    list: (sessionId?: string, activeOnly = false) =>
      transport.call("chat.listGenerations", {
        ...(sessionId === undefined ? {} : { sessionId }),
        ...(activeOnly ? { activeOnly: true } : {}),
      }),
    updateQueue: (
      params: ChatGenerationRpc["chat.updateQueuedInput"]["params"]
    ) => transport.call("chat.updateQueuedInput", params),
    start: (id: string) => transport.call("chat.startGeneration", { id }),
    cancel: (id: string) => transport.call("chat.cancelGeneration", { id }),
    setSilent: (id: string, isSilent: boolean) =>
      transport.call("chat.setGenerationSilent", { id, isSilent }),
  };
}
