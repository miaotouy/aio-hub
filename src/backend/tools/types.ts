// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import type {
  JsonValue,
  ToolArguments,
  ToolMethodDescriptor,
  ToolDescriptor,
  ToolApprovalPrompt,
} from "../../shared/runtime/tools";
export interface ToolLogger {
  debug(message: string, details?: unknown): void;
  info(message: string, details?: unknown): void;
  warn(message: string, details?: unknown): void;
  error(message: string, details?: unknown): void;
}
/** Resources belong to the service, independently of observing documents. */
export interface ToolServiceScope {
  readonly signal: AbortSignal;
  readonly logger: ToolLogger;
  defer(dispose: () => void | Promise<void>): void;
}
export interface ToolMediaScope {
  readonly effectiveUserProfileId?: string | null;
  readonly referenceMediaAssetIds?: readonly string[];
}
export interface ToolCallContext extends ToolMediaScope {
  /** Resolved from the saved backend Agent, frozen at task acceptance. */
  readonly agent?: {
    readonly id: string;
    readonly revision: number;
    readonly skills?: import("../../shared/skills/agent-access").AgentSkillAccess;
    readonly autoApproveSkillGet?: boolean;
    readonly skillApprovalMode?: "manual" | "auto";
    readonly knowledgeAccess: NonNullable<
      import("../../shared/agents/types").ChatAgent["knowledgeAccess"]
    >;
    readonly recallBindings?: ReadonlyArray<{
      recallId: string;
      recallName: string;
    }>;
  };
  readonly signal: AbortSignal;
  readonly taskId: string;
  /** Assigned only by the backend owner of a chat generation. */
  readonly chatSessionId?: string;
  readonly chatGenerationId?: string;
  /** Both generation and retrieval must be enabled. VCP results stay scoped to their origin. */
  readonly asyncMediaServer?: string;
  readonly allowAsyncMedia?: boolean;
  readonly settings: Readonly<ToolArguments>;
  /** Agent fallback for methods without their own default; domain timers use their own rules. */
  readonly timeoutMs?: number;
  readonly processPermissions?: import("../../shared/runtime/process-permissions").ProcessPermissions;
  /** Earlier requests in the same chat response can be awaiting approval or execution. */
  waitForTurn?(signal: AbortSignal): Promise<ToolMediaScope | undefined>;
  /** Backend orchestration hook; covered by the invocation lease and cancellation. */
  beforeInvoke?(
    args: ToolArguments,
    method: ToolMethodDescriptor,
    signal: AbortSignal,
    checkAccess?: () => Promise<void>
  ): Promise<void>;
  /** value is the completed fraction, from 0 to 1. */
  reportProgress(message: string, value?: number, data?: JsonValue): void;
  /** A backend-created request; the invocation signal also covers service shutdown. */
  requestApproval(
    prompt: ToolApprovalPrompt,
    signal: AbortSignal,
    manualOnly?: boolean
  ): Promise<void>;
}
export interface ToolMethod {
  kind?: "query";
  /** Domain ownership keeps the lease cancellable while the service manages execution timeouts. */
  timeoutPolicy?: "runtime" | "domain";
  /** Method default takes precedence over the Agent fallback. */
  defaultTimeoutMs?: number;
  /** Apply only when the method has an explicit execution limit. */
  maxTimeoutMs?: number;
  /** Keep the invocation outcome attached until physical side effects and compensation have settled. */
  completionBound?: boolean;
  /** This method prepares its own approval, then waits for its turn before acting. */
  waitsAfterApproval?: boolean;
  metadata: ToolMethodDescriptor;
  /** Expand a scoped, temporary reference before approval. Approval and execution see the same arguments. */
  resolveArguments?(
    args: ToolArguments,
    context: ToolCallContext
  ): ToolArguments;
  /** Reject forbidden targets before a generic approval exposes the request. */
  checkAccess?(args: ToolArguments, context: ToolCallContext): Promise<void>;
  /** Safe, bounded descriptive arguments retained with a task; null deliberately disables its audit projection. */
  summarizeRequest?(
    args: Readonly<ToolArguments>
  ): ToolArguments | null | Promise<ToolArguments | null>;
  /** Reserve ephemeral inputs for acceptance through invocation settlement; release also covers failed admission and pre-invoke cancellation. */
  reserveRequest?(
    args: Readonly<ToolArguments>,
    taskId: string
  ): (() => void | Promise<void>) | Promise<() => void | Promise<void>>;
  invoke(
    args: ToolArguments,
    context: ToolCallContext
  ): JsonValue | Promise<JsonValue>;
}
export interface ToolService {
  id: string;
  name: string;
  description?: string;
  dependencies?: string[];
  methods: ToolMethod[];
  settingsFields?: import("../../shared/runtime/tool-settings").ToolSettingField[];
  defaultSettings?: ToolArguments;
  /** Refresh domain-owned dynamic methods under the service resource lease. */
  getMethods?(signal: AbortSignal): Promise<ToolMethod[]>;
  initialize?(scope: ToolServiceScope): void | Promise<void>;
  start?(): void | Promise<void>;
  dispose?(): void | Promise<void>;
  getExtraPromptContext?(
    settings: Readonly<ToolArguments>,
    signal: AbortSignal,
    sessionId?: string,
    sharedWorkspace?: boolean
  ): string | Promise<string>;
}
export interface ToolServiceFactory {
  id: string;
  create(scope: ToolServiceScope): ToolService[] | Promise<ToolService[]>;
}
export type ToolCatalog = Pick<ToolDescriptor, "id" | "name" | "description">;
export class ToolRuntimeError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly details?: JsonValue
  ) {
    super(message);
    this.name = "ToolRuntimeError";
  }
}
/** A settled invocation still needs manual recovery; explicit cancellation must retain these details. */
export class ToolRecoveryError extends ToolRuntimeError {
  override name = "ToolRecoveryError";
}
export class ToolCleanupError extends Error {
  constructor(
    readonly errors: unknown[],
    message: string
  ) {
    super(message);
    this.name = "ToolCleanupError";
  }
}
export function assertJson(value: unknown): asserts value is JsonValue {
  const seen = new Set<unknown>();
  const visit = (v: unknown, depth: number): void => {
    if (depth > 100)
      throw new ToolRuntimeError("INVALID_VALUE", "数据嵌套层级过深");
    if (v === null || typeof v === "string" || typeof v === "boolean") return;
    if (typeof v === "number" && Number.isFinite(v)) return;
    if (typeof v !== "object" || seen.has(v))
      throw new ToolRuntimeError("INVALID_VALUE", "工具数据需要可序列化");
    seen.add(v);
    if (Array.isArray(v)) for (const entry of v) visit(entry, depth + 1);
    else {
      if (
        Object.getPrototypeOf(v) !== Object.prototype &&
        Object.getPrototypeOf(v) !== null
      )
        throw new ToolRuntimeError("INVALID_VALUE", "工具数据需要普通对象");
      for (const entry of Object.values(v)) visit(entry, depth + 1);
    }
    seen.delete(v);
  };
  visit(value, 0);
}
export function assertArguments(
  value: unknown
): asserts value is ToolArguments {
  assertJson(value);
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new ToolRuntimeError("INVALID_ARGUMENTS", "工具参数需要对象");
}

/** Validate already-typed DTOs without intersecting them with recursive JSON types. */
export function validateArguments(value: unknown): void {
  assertArguments(value);
}
