// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import type {
  ToolSettingField,
  ToolSettingsSnapshot,
  ToolSettingsSave,
} from "./tool-settings";

/** Wire contracts shared by desktop clients and the Bun tool owner. */
export type JsonValue =
  null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };
export type ToolArguments = { [key: string]: JsonValue };
export interface ToolParameter {
  name: string;
  type: string;
  description?: string;
  required?: boolean;
  defaultValue?: JsonValue;
}
export interface VcpBridgeNativeDefinition {
  description?: string;
  schema?: ToolArguments;
}
/** Native search vocabulary. Only the owning method knows its wire keys. */
export interface SearchBinding {
  options: string;
  source: string;
  query: string;
  limit: string;
  scope?: string;
  hint: string;
}
export interface NativeDirectoryEntry {
  group: string;
  delivery?: "always" | "deferred";
  keywords?: string[];
}
export interface ToolMethodDescriptor {
  nativeDirectory?: NativeDirectoryEntry;
  searchBinding?: SearchBinding;
  name: string;
  displayName?: string;
  description?: string;
  agentCallable?: boolean;
  distributedExposed?: boolean;
  /** Only an accepted local vision turn can deliver the ephemeral result. */
  requiresVisualPreview?: boolean;
  /** A domain-owned permission request supersedes the routine tool confirmation. */
  approval?: "always";
  example?: string;
  /** Null marks a bridge method whose parameters are only documented as text. */
  bridgeNative?: VcpBridgeNativeDefinition | null;
  protocolConfig?: { vcpCommand?: string };
  executionMode?: "sync" | "async";
  asyncConfig?: {
    hasProgress?: boolean;
    cancellable?: boolean;
    estimatedDuration?: number;
  };
  parameters: ToolParameter[];
  returnType: string;
}
export interface ToolDescriptor {
  id: string;
  name: string;
  description?: string;
  enabled: boolean;
  dependencies: string[];
  methods: ToolMethodDescriptor[];
  hasContext: boolean;
  settingsFields?: ToolSettingField[];
  factoryId?: string;
}
export type ToolTaskStatus =
  | "accepted"
  | "running"
  | "waitingApproval"
  | "completed"
  | "failed"
  | "cancelled"
  | "interrupted";
export interface ToolTaskCommand {
  operationId: string;
  toolId: string;
  method: string;
  args: ToolArguments;
}
/** Saved Agent reference; a supplied version protects callers using an older projection. */
export interface ToolAgentReference {
  id: string;
  expectedRevision?: number;
}
export interface ToolAgentTaskCommand extends ToolTaskCommand {
  /** New invocations use the saved Agent by ID. Legacy revisions only affect receipt matching. */
  agent: ToolAgentReference;
}
export interface ToolApprovalPrompt {
  kind?: "tool" | "permission";
  title: string;
  details: ToolArguments;
}
export interface ToolApproval extends ToolApprovalPrompt {
  /** Present only on requests whose policy is owned by the backend generation. */
  policyOwner?: "backend";
  processRuleAgentId?: string;
  phase?: "arbitrating" | "manual";
  arbitrationReason?: string;
  audit?: import("../../services/decision-arbiter/types").ArbiterAuditInfo;
  id: string;
  status: "pending" | "approved" | "denied" | "expired";
  requestedAt: number;
  resolvedAt?: number;
  expiresAt?: number;
}
export interface ToolApprovalDecision {
  taskId: string;
  approvalId: string;
  decision: "approve" | "deny";
  rememberProcessRule?: boolean;
}
/** Internal parent identity, assigned by the backend generation owner. */
export interface ToolTaskOwner {
  kind: "chatGeneration";
  sessionId: string;
  generationId: string;
}
export interface ToolTaskSnapshot {
  id: string;
  operationId: string;
  toolId: string;
  method: string;
  status: ToolTaskStatus;
  createdAt: number;
  updatedAt: number;
  result?: JsonValue;
  /** Explicitly cleared body; the original terminal receipt remains authoritative. */
  resultClearedAt?: number;
  /** User reviewed the retained files; original outcome and execution time remain intact. */
  fileRecoveryResolvedAt?: number;
  error?: { code: string; message: string };
  progress?: { message: string; value?: number; data?: JsonValue };
  /** Backend-selected descriptive parameters for audit views; null records capture being disabled. */
  requestSummary?: ToolArguments | null;
  approval?: ToolApproval;
  /** Imported window-era history; execution continues through the current tool catalogue. */
  legacyAsync?: {
    requestId: string;
    toolName: string;
    startedAt?: number;
    completedAt?: number;
    retriedFrom?: string;
    resultAssetIds?: string[];
  };
  caller?: "agent" | "user" | "vcp";
  source?: { kind: "vcp"; server: string; requestId: string };
  agent?: { id: string; revision: number };
  approvalOrigin?: import("../../services/decision-arbiter/types").ArbiterAuditInfo["origin"];
  owner?: ToolTaskOwner;
}
/** Stable keyset cursor; newly accepted tasks never shift an older history page. */
export interface ToolTaskHistoryCursor {
  createdAt: number;
  id: string;
}
export interface ToolTaskHistoryQuery {
  limit?: number;
  before?: ToolTaskHistoryCursor;
  toolId?: string;
}
export interface ToolTaskHistoryPage {
  importWarning?: string;
  /** Summaries intentionally exclude result bodies; getTask reads one complete record. */
  tasks: Omit<ToolTaskSnapshot, "result">[];
  next?: ToolTaskHistoryCursor;
}
export interface ToolTaskCursor {
  generation: string;
  sequence: number;
}
export interface ToolTaskEvent {
  sequence: number;
  taskId: string;
  kind:
    | "accepted"
    | "running"
    | "waitingApproval"
    | "progress"
    | "resultCleared"
    | "fileRecoveryResolved"
    | "completed"
    | "failed"
    | "cancelled"
    | "interrupted";
  progress?: ToolTaskSnapshot["progress"];
}
export interface ToolTaskRead {
  snapshot: ToolTaskSnapshot;
  /** Opaque version of the recovery outcome currently awaiting user review. */
  fileRecoveryVersion?: string;
  cursor: ToolTaskCursor;
  resetRequired: boolean;
  events: ToolTaskEvent[];
}
export interface ToolRuntimeSettings {
  revision: number;
  tools: Record<string, { enabled: boolean; settings: ToolArguments }>;
}
export interface ToolRuntimeRpc {
  "tools.claimVisualPreview": {
    params: null;
    result: import("./visual-preview").VisualPreviewQueue;
  };
  "tools.finishVisualPreview": {
    params: import("./visual-preview").VisualPreviewResult;
    result: boolean;
  };
  "tools.query": {
    params: { toolId: string; method: string; args: ToolArguments };
    result: JsonValue;
  };
  "tools.list": { params: null; result: ToolDescriptor[] };
  "tools.submit": { params: ToolTaskCommand; result: ToolTaskSnapshot };
  /** Explicit user/test invocation of protocol-callable methods. */
  "tools.submitUser": { params: ToolTaskCommand; result: ToolTaskSnapshot };
  "tools.submitAgent": {
    params: ToolAgentTaskCommand;
    result: ToolTaskSnapshot;
  };
  "tools.describeAgent": {
    params: {
      agent: ToolAgentReference;
      kind: "definitions" | "context";
      sessionId?: string;
      includeToolIds?: string[];
    };
    result: { agent: { id: string; revision: number }; text: string };
  };
  "tools.getContext": {
    params: { toolId: string; settings: ToolArguments };
    result: string;
  };
  "tools.getTask": {
    params: { taskId: string; cursor?: ToolTaskCursor };
    result: ToolTaskRead;
  };
  /** Hot tasks only. History and operation lookup include archived records. */
  "tools.listTasks": { params: null; result: ToolTaskSnapshot[] };
  "tools.taskHistory": {
    params: ToolTaskHistoryQuery;
    result: ToolTaskHistoryPage;
  };
  "tools.resolveFileRecovery": {
    params: { taskId: string; expectedVersion: string };
    result: ToolTaskSnapshot;
  };
  "tools.clearTaskResult": {
    params: { taskId: string };
    result: ToolTaskSnapshot;
  };
  "tools.findTask": {
    params: { operationId: string };
    result: ToolTaskSnapshot | null;
  };
  "tools.cancel": { params: { taskId: string }; result: ToolTaskSnapshot };
  "tools.cancelAndDrain": {
    params: { taskId: string };
    result: ToolTaskSnapshot;
  };
  "tools.listApprovals": { params: null; result: ToolTaskSnapshot[] };
  "tools.resolveApproval": {
    params: ToolApprovalDecision;
    result: ToolTaskSnapshot;
  };
  "tools.getToolSettings": {
    params: { toolId: string };
    result: ToolSettingsSnapshot;
  };
  "tools.saveToolSettings": {
    params: ToolSettingsSave;
    result: ToolSettingsSnapshot;
  };
  "tools.getProcessPermissions": {
    params: { agentId: string };
    result: import("./process-permissions").ProcessPermissionsSnapshot;
  };
  "tools.saveProcessPermissions": {
    params: import("./process-permissions").ProcessPermissionsSave;
    result: import("./process-permissions").ProcessPermissionsSnapshot;
  };
  "tools.getSettings": { params: null; result: ToolRuntimeSettings };
  "tools.saveSettings": {
    params: ToolRuntimeSettings;
    result: ToolRuntimeSettings;
  };
}
export const TOOL_RUNTIME_METHODS = [
  "tools.claimVisualPreview",
  "tools.finishVisualPreview",
  "tools.query",
  "tools.list",
  "tools.submit",
  "tools.submitAgent",
  "tools.submitUser",
  "tools.getContext",
  "tools.describeAgent",
  "tools.getTask",
  "tools.listTasks",
  "tools.taskHistory",
  "tools.findTask",
  "tools.clearTaskResult",
  "tools.resolveFileRecovery",
  "tools.cancel",
  "tools.cancelAndDrain",
  "tools.listApprovals",
  "tools.resolveApproval",
  "tools.getToolSettings",
  "tools.saveToolSettings",
  "tools.getProcessPermissions",
  "tools.saveProcessPermissions",
  "tools.getSettings",
  "tools.saveSettings",
] as const satisfies readonly (keyof ToolRuntimeRpc)[];
