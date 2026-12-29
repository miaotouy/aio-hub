// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
export type ExternalAgentRuntimeKind =
  | "codex"
  | "claude-managed"
  | "claude-background"
  | "claude-acp"
  | "agy-acp"
  | "dsh-acp";
interface ExternalAgentCapabilities {
  session: "create" | "discover" | "create-or-discover";
  nextMessage: "local-queue" | "codex-queue" | "terminal";
  stop: "turn" | "session" | "codex";
  native: "codex" | "attach" | "resume" | "none";
  approval: "workbench" | "native" | "none";
}

const EXTERNAL_AGENT_CAPABILITIES: Record<
  ExternalAgentRuntimeKind,
  ExternalAgentCapabilities
> = {
  codex: {
    session: "discover",
    nextMessage: "codex-queue",
    stop: "codex",
    native: "codex",
    approval: "native",
  },
  "claude-managed": {
    session: "create",
    nextMessage: "local-queue",
    stop: "turn",
    native: "none",
    approval: "none",
  },
  "claude-background": {
    session: "discover",
    nextMessage: "terminal",
    stop: "session",
    native: "attach",
    approval: "native",
  },
  "claude-acp": {
    session: "create",
    nextMessage: "local-queue",
    stop: "turn",
    native: "none",
    approval: "workbench",
  },
  "agy-acp": {
    session: "create-or-discover",
    nextMessage: "local-queue",
    stop: "turn",
    native: "resume",
    approval: "workbench",
  },
  "dsh-acp": {
    session: "create",
    nextMessage: "local-queue",
    stop: "turn",
    native: "none",
    approval: "workbench",
  },
};

export function externalAgentCapabilities(
  kind: ExternalAgentRuntimeKind = "codex"
) {
  return EXTERNAL_AGENT_CAPABILITIES[kind];
}

export function externalAgentRuntimeName(
  kind: ExternalAgentRuntimeKind = "codex"
) {
  if (kind === "codex") return "Codex Desktop";
  if (kind === "agy-acp") return "Antigravity";
  if (kind === "dsh-acp") return "DSH";
  return "Claude Code";
}
export type ExternalNativeState =
  "working" | "waiting" | "idle" | "stopped" | "unknown";
export type ExternalApprovalPolicy =
  "manual" | "deny" | "workspace-read" | "model";

export interface ExternalApprovalSettings {
  policy: ExternalApprovalPolicy;
  autoApprove: boolean;
  autoRiskThreshold: number;
  denyRiskThreshold: number;
  intentThreshold: number;
  confidenceThreshold: number;
}
export const DEFAULT_EXTERNAL_APPROVAL_SETTINGS: ExternalApprovalSettings = {
  policy: "manual",
  autoApprove: false,
  autoRiskThreshold: 0.55,
  denyRiskThreshold: 0.8,
  intentThreshold: 0.6,
  confidenceThreshold: 0.7,
};

export interface ExternalApprovalDetails {
  command?: string;
  change?: string;
}

export interface ExternalApproval extends ExternalApprovalDetails {
  id: string;
  taskId?: string;
  title: string;
  paths: string[];
  truncatedFields?: Array<keyof ExternalApprovalDetails>;
  reviewReason?: string;
  canApprove: boolean;
  denyLabel?: string;
}

export interface ExternalAgentQuestionField {
  id: string;
  label: string;
  description?: string;
  required: boolean;
  multiple: boolean;
  options?: { value: string; label: string }[];
}

export interface ExternalAgentQuestion {
  id: string;
  taskId: string;
  title: string;
  fields: ExternalAgentQuestionField[];
}

export type ExternalAgentAnswers = Record<string, string | string[]>;

export interface ExternalAgentSession {
  id: string;
  title: string;
  updatedAt: string;
  nativeId?: string;
}

export interface ExternalAgentLink {
  id: string;
  session: ExternalAgentSession;
  project: string;
  executor: string;
  runtime?: ExternalAgentRuntimeKind;
  sourceSessionId?: string;
  dispatchAgentId?: string;
}

export interface ExternalDispatchPermission {
  sourceSessionId: string;
  agentId: string;
}

export interface ExternalAgentEvent {
  position: number;
  turnId?: string;
  at: string;
  kind:
    | "start"
    | "user"
    | "assistant"
    | "plan"
    | "tool"
    | "approval"
    | "question"
    | "files"
    | "end"
    | "cancel"
    | "error";
  text: string;
  origin?: "chat" | "workbench" | "native" | "unknown";
  taskId?: string;
}

export type ExternalAgentTerminalStatus = "completed" | "cancelled" | "failed";

export function isExternalAgentTerminalStatus(
  value: unknown
): value is ExternalAgentTerminalStatus {
  return value === "completed" || value === "cancelled" || value === "failed";
}

export interface ExternalAgentReceipt {
  taskId: string;
  status:
    | "sending"
    | "queued"
    | "running"
    | "awaiting_approval"
    | "awaiting_input"
    | "stopping"
    | "uncertain"
    | ExternalAgentTerminalStatus;
  queueItemId?: string;
  queuePosition?: number;
  turnId?: string;
  needsNativeOpen?: boolean;
  observationError?: string;
  sourceSessionId?: string;
  sourceNodeId?: string;
  resultDelivery?: "pending" | "delivered" | "unavailable";
  message: string;
  origin: "chat" | "workbench";
  createdAt: string;
}

export function canChangeExternalQueue(
  kind: ExternalAgentRuntimeKind | undefined,
  receipt: ExternalAgentReceipt
) {
  const { nextMessage } = externalAgentCapabilities(kind);
  return (
    receipt.status === "queued" &&
    (nextMessage === "local-queue" ||
      (nextMessage === "codex-queue" && !!receipt.queueItemId))
  );
}

export interface ExternalAgentRpc {
  "externalAgents.list": { params: null; result: ExternalAgentLink[] };
  "externalAgents.discover": {
    params: {
      project: string;
      sessionId?: string;
      runtime?: ExternalAgentRuntimeKind;
    };
    result: { sessions: ExternalAgentSession[]; canCreateCodex?: boolean };
  };
  "externalAgents.link": {
    params: {
      project: string;
      sessionId?: string;
      runtime?: ExternalAgentRuntimeKind;
      executor: string;
      create?: boolean;
      permission?: ExternalDispatchPermission;
    };
    result: ExternalAgentLink;
  };
  "externalAgents.permission": {
    params: { linkId: string; permission?: ExternalDispatchPermission };
    result: ExternalAgentLink;
  };
  "externalAgents.read": {
    params: {
      linkId: string;
      after?: number;
      taskId?: string;
      watchApprovals?: boolean;
    };
    result: {
      events: ExternalAgentEvent[];
      next: number;
      receipts: ExternalAgentReceipt[];
      observationError?: string;
      nativeState?: ExternalNativeState;
      terminalResumeCommand?: string;
      codexControlAvailable?: boolean;
      codexActiveTurnId?: string | null;
      preview?: { taskId?: string; text: string };
      approvals?: ExternalApproval[];
      questions?: ExternalAgentQuestion[];
    };
  };
  "externalAgents.send": {
    params: {
      linkId: string;
      operationId: string;
      message: string;
      /** Native turn ID for Codex, workbench task ID for locally queued runtimes. */
      afterStopping?: string;
    };
    result: ExternalAgentReceipt;
  };
  "externalAgents.editQueued": {
    params: { linkId: string; taskId: string; message: string };
    result: ExternalAgentReceipt;
  };
  "externalAgents.statuses": {
    params: { taskIds: string[] };
    result: Record<string, ExternalAgentReceipt["status"]>;
  };
  "externalAgents.stop": {
    params: { linkId: string; taskId?: string; queuedOnly?: boolean };
    result: { status: ExternalAgentReceipt["status"] | ExternalNativeState };
  };
  "externalAgents.controlCodexTurn": {
    params: { linkId: string; turnId: string } & (
      { action: "stop" } | { action: "steer"; message: string }
    );
    result: { accepted: true };
  };
  "externalAgents.approvalPolicy": {
    params: { settings?: ExternalApprovalSettings };
    result: ExternalApprovalSettings;
  };
  "externalAgents.approvalDetails": {
    params: { linkId: string; approvalId: string };
    result: ExternalApprovalDetails;
  };
  "externalAgents.decide": {
    params: {
      linkId: string;
      approvalId: string;
      decision: "approve" | "deny";
    };
    result: { accepted: true };
  };
  "externalAgents.answer": {
    params: {
      linkId: string;
      questionId: string;
      answers?: ExternalAgentAnswers;
    };
    result: { accepted: true };
  };
}

export const EXTERNAL_AGENT_METHODS = [
  "externalAgents.list",
  "externalAgents.discover",
  "externalAgents.link",
  "externalAgents.permission",
  "externalAgents.read",
  "externalAgents.send",
  "externalAgents.editQueued",
  "externalAgents.statuses",
  "externalAgents.stop",
  "externalAgents.controlCodexTurn",
  "externalAgents.approvalPolicy",
  "externalAgents.approvalDetails",
  "externalAgents.decide",
  "externalAgents.answer",
] as const satisfies readonly (keyof ExternalAgentRpc)[];
