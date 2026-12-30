// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { hasMediaReceipt } from "../media-generation/task-status";
import { isAgentId } from "../../shared/agents/identity";
import {
  MEDIA_AGENT_TOOL_ID,
  MEDIA_GENERATE,
  MEDIA_TASK_STATUS,
} from "../../shared/runtime/media-generation";
import {
  isProcessPermissions,
  matchesProcessRule,
  maxProcessRules,
  ruleFromProcessApproval,
  type ProcessPermissions,
  type ProcessPermissionsSnapshot,
  type ProcessPermissionsSave,
} from "../../shared/runtime/process-permissions";
import { companionMethod } from "./query-files";
import { unavailableTool } from "./unavailable";
import { validateLegacyAsyncMetadata } from "./legacy-async";
import {
  hasFileRecoveryError,
  needsFileRecovery,
  isRecoverableFileTask,
} from "../../shared/runtime/file-recovery";
import { isToolId } from "../../shared/runtime/tool-id";
import type {
  ToolSettingsSave,
  ToolSettingsSnapshot,
} from "../../shared/runtime/tool-settings";
import type { ToolApprovalPolicy } from "./approval-policy";
import { stableJson as stable } from "../../shared/runtime/json";
import { createHash, randomUUID } from "node:crypto";
import type {
  JsonValue,
  ToolArguments,
  ToolAgentReference,
  ToolAgentTaskCommand,
  ToolApprovalPrompt,
  ToolApprovalDecision,
  ToolRuntimeSettings,
  ToolTaskCommand,
  ToolTaskOwner,
  ToolTaskCursor,
  ToolTaskEvent,
  ToolTaskRead,
  ToolTaskSnapshot,
  ToolTaskHistoryQuery,
} from "../../shared/runtime/tools";
import type {
  ChatTaskHistoryScope,
  StoredToolTask,
  ToolRuntimeState,
  ToolRuntimeStorage,
} from "./storage";
import { createModuleLogger } from "../logging";
import {
  TOOL_HOT_TASK_LIMIT,
  TOOL_HOT_BYTES,
  TOOL_HOT_AGE_MS,
  taskHistoryQuery,
} from "./task-history";
import { BackendToolRegistry } from "./registry";
import {
  admitSavedAgent,
  validateAgentReference,
  type AgentToolAdmission,
  type ToolAgentRepository,
  assertAgentBinding,
  isAgentMethodEnabled,
  isRuleApproved,
  resolveSavedAgent,
} from "./agent-policy";
import {
  validateArguments,
  assertJson,
  ToolRuntimeError,
  ToolRecoveryError,
  type ToolMediaScope,
  type ToolCallContext,
} from "./types";
import type { ApprovalConversationContext } from "../../shared/chat/approval-context";

type ChatToolScope = ToolMediaScope & Pick<ToolCallContext, "waitForTurn">;

class ToolStateSaveError extends ToolRuntimeError {
  constructor(readonly cause: unknown) {
    super(
      "TASK_STATE_NOT_SAVED",
      cause instanceof Error ? cause.message : "工具状态保存失败"
    );
  }
}
const archiveLogger = createModuleLogger("工具任务归档");
const terminal = (task: ToolTaskSnapshot) =>
  ["completed", "failed", "cancelled", "interrupted"].includes(task.status);
const initial = (): ToolRuntimeState => ({
  version: 1,
  settings: { revision: 0, tools: {} },
  tasks: [],
});
export interface DistributedTaskBoundary extends ToolMediaScope {
  /** Set only by a verified backend conversation callback. */
  agent?: ToolAgentReference;
  owner?: ToolTaskOwner;
  recentUserMessage?: string;
  conversation?: ApprovalConversationContext;
  identity: JsonValue;
  source: NonNullable<ToolTaskSnapshot["source"]>;
  timeoutMs: number;
  readonly allowAsyncMedia?: boolean;
  authorize(): Promise<void>;
}
interface ActiveTask {
  controller: AbortController;
  done: Promise<void>;
}
/** Admission is persisted before execution; observing clients never own cancellation. */
export class BackendToolRuntime {
  readonly generation = randomUUID();
  private state = initial();
  private loaded?: Promise<void>;
  private writes: Promise<unknown> = Promise.resolve();
  private availabilityWrites: Promise<unknown> = Promise.resolve();
  private changingAvailability = false;
  private submissions = new Map<string, Set<Promise<ToolTaskSnapshot>>>();
  private queries = new Set<{
    controller: AbortController;
    done: Promise<JsonValue>;
  }>();
  private running = new Map<string, ActiveTask>();
  private approvals = new Map<
    string,
    {
      resolve(): void;
      reject(error: unknown): void;
      manualTimeout: number | null;
      scheduleTimeout(): void;
    }
  >();
  private events: ToolTaskEvent[] = [];
  private readonly observers = new Map<string, Set<() => void>>();
  waitForChange(
    id: string,
    cursor: ToolTaskCursor,
    signal: AbortSignal
  ): Promise<void> {
    signal.throwIfAborted();
    if (this.closing)
      throw new ToolRuntimeError("RUNTIME_STOPPED", "工具服务正在退出");
    // Cover a change between snapshot read and subscription without parking on a lost event.
    if (
      cursor.sequence !== this.sequence ||
      cursor.generation !== this.generation
    )
      return Promise.resolve();
    return new Promise((resolve, reject) => {
      const set = this.observers.get(id) ?? new Set<() => void>();
      const cleanup = () => {
        set.delete(wake);
        if (!set.size) this.observers.delete(id);
        signal.removeEventListener("abort", abort);
      };
      const wake = () => {
        cleanup();
        resolve();
      };
      const abort = () => {
        cleanup();
        reject(signal.reason);
      };
      set.add(wake);
      this.observers.set(id, set);
      signal.addEventListener("abort", abort, { once: true });
    });
  }
  private unsaved = new Map<string, ToolTaskSnapshot>();
  private pendingResults = new Map<string, StoredToolTask>();
  private retryTimer?: ReturnType<typeof setTimeout>;
  private sequence = 0;
  private closing = false;
  private restoring = false;
  private archiveSizes = new Map<string, number>();
  private archiveFailed = false;
  private stopping?: Promise<void>;
  constructor(
    readonly registry: BackendToolRegistry,
    private storage: ToolRuntimeStorage,
    private agents?: ToolAgentRepository,
    private approvalPolicy?: ToolApprovalPolicy,
    private settingsChanged?: () => void,
    private resultInUse: (task: ToolTaskSnapshot) => boolean = () => false,
    private chatRun?: (
      generationId: string
    ) => { owner: string; display?: unknown } | undefined
  ) {}
  private transaction<T>(action: () => Promise<T>): Promise<T> {
    const task = this.writes.catch(() => {}).then(action);
    this.writes = task;
    return task;
  }
  private async commit(next: ToolRuntimeState, taskIds?: readonly string[]) {
    try {
      await this.storage.write(next, taskIds);
    } catch (error) {
      throw new ToolStateSaveError(error);
    }
    this.state = next;
  }
  private copyState(taskId?: string): ToolRuntimeState {
    return {
      ...this.state,
      settings: structuredClone(this.state.settings),
      tasks: this.state.tasks.map((record) =>
        record.snapshot.id === taskId ? structuredClone(record) : record
      ),
    };
  }
  private retryResults() {
    if (this.closing || this.retryTimer || !this.pendingResults.size) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      void this.flushResults()
        .catch(() => {})
        .finally(() => this.retryResults());
    }, 2000);
    this.retryTimer.unref?.();
  }
  /** Retry persistence only; accepted tool effects are never replayed. */
  private flushResults(): Promise<void> {
    if (!this.pendingResults.size) return Promise.resolve();
    return this.transaction(async () => {
      if (!this.pendingResults.size) return;
      const pending = [...this.pendingResults.values()];
      const next = this.copyState();
      next.tasks = next.tasks.map(
        (record) => this.pendingResults.get(record.snapshot.id) ?? record
      );
      await this.commit(
        next,
        pending.map((record) => record.snapshot.id)
      );
      for (const record of pending) {
        this.pendingResults.delete(record.snapshot.id);
        this.unsaved.delete(record.snapshot.id);
        this.publish(record.snapshot, record.snapshot.status);
      }
    }).then(() => this.archiveTerminalTasks());
  }
  private validateRecord(record: StoredToolTask): ToolTaskSnapshot {
    const task = record?.snapshot;
    if (
      !task ||
      typeof task.id !== "string" ||
      !task.id ||
      typeof task.operationId !== "string" ||
      !task.operationId ||
      typeof record.fingerprint !== "string" ||
      !/^[a-f0-9]{64}$/.test(record.fingerprint) ||
      typeof task.toolId !== "string" ||
      typeof task.method !== "string" ||
      ![
        "accepted",
        "running",
        "waitingApproval",
        "completed",
        "failed",
        "cancelled",
        "interrupted",
      ].includes(task.status) ||
      !Number.isSafeInteger(task.createdAt) ||
      !Number.isSafeInteger(task.updatedAt)
    )
      throw new ToolRuntimeError("INVALID_STORAGE", "工具任务记录格式无效");
    if (task.requestSummary !== undefined && task.requestSummary !== null)
      validateArguments(task.requestSummary);
    if (task.owner !== undefined) this.validateOwner(task.owner);
    if (task.legacyAsync !== undefined)
      validateLegacyAsyncMetadata(task.legacyAsync);
    if (task.approval) {
      const approval = task.approval;
      if (
        !approval.id ||
        typeof approval.id !== "string" ||
        !["pending", "approved", "denied", "expired"].includes(
          approval.status
        ) ||
        (approval.policyOwner !== undefined &&
          approval.policyOwner !== "backend") ||
        (approval.processRuleAgentId !== undefined &&
          !isAgentId(approval.processRuleAgentId)) ||
        (approval.phase !== undefined &&
          !["arbitrating", "manual"].includes(approval.phase)) ||
        (approval.expiresAt !== undefined &&
          (!Number.isSafeInteger(approval.expiresAt) ||
            approval.expiresAt < approval.requestedAt)) ||
        typeof approval.title !== "string" ||
        !approval.title ||
        !Number.isSafeInteger(approval.requestedAt) ||
        (approval.resolvedAt !== undefined &&
          !Number.isSafeInteger(approval.resolvedAt)) ||
        (approval.status === "pending") !== (task.status === "waitingApproval")
      )
        throw new ToolRuntimeError("INVALID_STORAGE", "工具审批记录格式无效");
      validateArguments(approval.details);
    } else if (task.status === "waitingApproval") {
      throw new ToolRuntimeError("INVALID_STORAGE", "工具审批记录缺失");
    }

    if (
      task.resultClearedAt !== undefined &&
      (!Number.isSafeInteger(task.resultClearedAt) ||
        task.resultClearedAt < 0 ||
        task.result !== undefined ||
        !terminal(task))
    )
      throw new ToolRuntimeError("INVALID_STORAGE", "工具结果清理记录格式无效");
    if (
      task.fileRecoveryResolvedAt !== undefined &&
      (!Number.isSafeInteger(task.fileRecoveryResolvedAt) ||
        task.fileRecoveryResolvedAt < 0 ||
        !terminal(task) ||
        !isRecoverableFileTask(task) ||
        !hasFileRecoveryError(task))
    )
      throw new ToolRuntimeError("INVALID_STORAGE", "文件恢复确认记录格式无效");
    if (task.result !== undefined) assertJson(task.result);
    return task;
  }
  /** Archive only settled, durably saved tasks; active cleanup and pending outcomes stay hot. */
  private async archiveInTransaction() {
    if (this.closing) return;
    const now = Date.now();
    let kept = 0,
      bytes = 0;
    const candidates = this.state.tasks
      .filter(
        (record) =>
          terminal(record.snapshot) &&
          !this.running.has(record.snapshot.id) &&
          !this.pendingResults.has(record.snapshot.id) &&
          !this.unsaved.has(record.snapshot.id)
      )
      .sort(
        (a, b) =>
          b.snapshot.updatedAt - a.snapshot.updatedAt ||
          b.snapshot.id.localeCompare(a.snapshot.id)
      );
    const archived = new Set<string>();
    for (const record of candidates) {
      const task = record.snapshot;
      let size = this.archiveSizes.get(task.id);
      if (size === undefined) {
        size = Buffer.byteLength(JSON.stringify(record));
        this.archiveSizes.set(task.id, size);
      }
      if (
        task.updatedAt < now - TOOL_HOT_AGE_MS ||
        kept >= TOOL_HOT_TASK_LIMIT ||
        bytes + size > TOOL_HOT_BYTES
      )
        archived.add(task.id);
      else {
        kept++;
        bytes += size;
      }
    }
    if (archived.size) {
      await this.storage.archive([...archived], now);
      this.state = {
        ...this.state,
        tasks: this.state.tasks.filter(
          (record) => !archived.has(record.snapshot.id)
        ),
      };
      for (const id of archived) this.archiveSizes.delete(id);
    }
    this.archiveFailed = false;
  }
  private archiveTerminalTasks(): Promise<void> {
    return this.transaction(() => this.archiveInTransaction()).catch(
      (error) => {
        if (!this.archiveFailed)
          archiveLogger.warn("任务归档暂未完成，后续读取时重试", error);
        this.archiveFailed = true;
      }
    );
  }
  private async snapshot(id: string): Promise<ToolTaskSnapshot> {
    const hot = this.state.tasks.find((record) => record.snapshot.id === id);
    if (hot) return this.current(id);
    const record = await this.storage.findTask({ id });
    if (!record) throw new ToolRuntimeError("TASK_NOT_FOUND", "工具任务不存在");
    return this.validateRecord(record);
  }
  private validateState(value: ToolRuntimeState) {
    assertJson(value);
    if (
      !value ||
      value.version !== 1 ||
      !value.settings ||
      !Number.isSafeInteger(value.settings.revision) ||
      value.settings.revision < 0 ||
      !Array.isArray(value.tasks)
    )
      throw new ToolRuntimeError("INVALID_STORAGE", "工具运行记录格式无效");
    validateArguments(value.settings.tools);
    if (value.settings.processPermissions !== undefined) {
      validateArguments(value.settings.processPermissions);
      for (const [agentId, permissions] of Object.entries(
        value.settings.processPermissions
      )) {
        if (!isAgentId(agentId) || !isProcessPermissions(permissions))
          throw new ToolRuntimeError("INVALID_STORAGE", "进程权限配置格式无效");
      }
    }
    const ids = new Set<string>(),
      operations = new Set<string>();
    for (const record of value.tasks) {
      const task = this.validateRecord(record);
      if (ids.has(task.id) || operations.has(task.operationId))
        throw new ToolRuntimeError("INVALID_STORAGE", "工具任务记录重复");
      ids.add(task.id);
      operations.add(task.operationId);
    }
    for (const config of Object.values(value.settings.tools)) {
      if (!config || typeof config.enabled !== "boolean")
        throw new ToolRuntimeError("INVALID_STORAGE", "工具配置格式无效");
      validateArguments(config.settings);
    }
    this.registry.validateAvailability(value.settings.tools);
  }
  private assertNotRestoring() {
    if (this.restoring)
      throw new ToolRuntimeError(
        "REPOSITORY_RESTORING",
        "配置正在恢复，请稍后重试"
      );
  }
  initialize(): Promise<void> {
    if (this.restoring)
      return Promise.reject(
        new ToolRuntimeError("REPOSITORY_RESTORING", "配置正在恢复，请稍后重试")
      );
    if (this.loaded) return this.loaded;
    this.loaded = this.transaction(async () => {
      const raw = await this.storage.read();
      if (raw === undefined) {
        await this.applyAvailability(this.state.settings);
        return;
      }
      const value = raw as unknown as ToolRuntimeState;
      this.validateState(value);
      const recovered: string[] = [];
      for (const record of value.tasks) {
        const task = this.validateRecord(record);
        if (!terminal(task)) {
          recovered.push(task.id);
          if (task.approval?.status === "pending") {
            task.approval.status = "expired";
            task.approval.resolvedAt = Date.now();
            task.approval.audit = {
              ...task.approval.audit,
              origin: "cancelled",
            };
            task.approvalOrigin = "cancelled";
          }
          task.status = "interrupted";
          task.updatedAt = Date.now();
          task.error = {
            code: "RUNTIME_INTERRUPTED",
            message: "应用已重启，执行已中断，请确认结果后重新发起",
          };
        }
      }
      // Recovery saves interrupted records before startup can produce effects.
      await this.commit(value, recovered);
      await this.applyAvailability(value.settings);
      try {
        await this.archiveInTransaction();
      } catch (error) {
        archiveLogger.warn("任务归档暂未完成，后续读取时重试", error);
        this.archiveFailed = true;
      }
    });
    return this.loaded;
  }
  private current(id: string): ToolTaskSnapshot {
    const task =
      this.unsaved.get(id) ??
      this.state.tasks.find((record) => record.snapshot.id === id)?.snapshot;
    if (!task) throw new ToolRuntimeError("TASK_NOT_FOUND", "工具任务不存在");
    return task;
  }
  private publish(task: ToolTaskSnapshot, kind: ToolTaskEvent["kind"]) {
    this.events.push({
      sequence: ++this.sequence,
      taskId: task.id,
      kind,
      ...(task.progress
        ? {
            progress: {
              message: task.progress.message,
              ...(task.progress.value === undefined
                ? {}
                : { value: task.progress.value }),
            },
          }
        : {}),
    });
    if (this.events.length > 256) this.events.shift();
    this.observers.get(task.id)?.forEach((wake) => wake());
  }
  async query(toolId: string, method: string, args: ToolArguments) {
    await this.initialize();
    if (this.closing)
      throw new ToolRuntimeError("RUNTIME_STOPPED", "后台工具服务正在退出");
    this.assertNotRestoring();
    if (this.state.settings.tools[toolId]?.enabled === false)
      throw new ToolRuntimeError("TOOL_DISABLED", "工具已停用");
    const controller = new AbortController();
    const done = this.registry.query(toolId, method, args, {
      taskId: randomUUID(),
      signal: controller.signal,
      settings: structuredClone(
        this.state.settings.tools[toolId]?.settings ?? {}
      ),
      reportProgress() {},
      async requestApproval() {
        throw new ToolRuntimeError(
          "TASK_REQUIRED",
          "需要审批的操作请提交工具任务"
        );
      },
    });
    const query = { controller, done };
    this.queries.add(query);
    try {
      return await done;
    } finally {
      this.queries.delete(query);
    }
  }
  async getContext(
    toolId: string,
    settings: ToolArguments,
    signal?: AbortSignal,
    sessionId?: string,
    sharedWorkspace?: boolean
  ): Promise<string> {
    await this.initialize();
    if (this.closing)
      throw new ToolRuntimeError("RUNTIME_STOPPED", "后台工具服务正在退出");
    validateArguments(settings);
    const controller = new AbortController();
    this.assertNotRestoring();
    if (this.state.settings.tools[toolId]?.enabled === false)
      throw new ToolRuntimeError("TOOL_DISABLED", "工具已停用");
    const done = this.registry.getExtraPromptContext(
      toolId,
      {
        ...this.state.settings.tools[toolId]?.settings,
        ...(toolId === "process" ? {} : structuredClone(settings)),
      },
      signal ? AbortSignal.any([controller.signal, signal]) : controller.signal,
      sessionId,
      sharedWorkspace
    );
    const query = { controller, done };
    this.queries.add(query);
    try {
      return await done;
    } finally {
      this.queries.delete(query);
    }
  }
  submit(command: ToolTaskCommand): Promise<ToolTaskSnapshot> {
    return this.submitTask(command);
  }
  /** Only trusted backend protocol adapters construct the execution boundary. */
  submitDistributed(
    command: ToolTaskCommand,
    boundary: DistributedTaskBoundary
  ) {
    if (boundary.owner) this.validateOwner(boundary.owner);
    return this.submitTask(
      command,
      "vcp",
      boundary.owner,
      boundary.recentUserMessage?.slice(0, 8192),
      boundary,
      {
        referenceMediaAssetIds: boundary.referenceMediaAssetIds,
      },
      boundary.conversation
    );
  }
  /** Trusted domain requests may target private approval methods while retaining external provenance. */
  submitExternalRequest(
    command: ToolTaskCommand,
    boundary: DistributedTaskBoundary
  ) {
    return this.submitTask(command, undefined, undefined, undefined, boundary);
  }
  submitUser(command: ToolTaskCommand): Promise<ToolTaskSnapshot> {
    return this.submitTask(command, "user");
  }
  submitAgent(command: ToolAgentTaskCommand): Promise<ToolTaskSnapshot> {
    this.validateAgentCommand(command);
    return this.submitTask(command, "agent");
  }
  /** Backend-only provenance; public commands cannot assign a generation owner. */
  submitOwnedAgent(
    command: ToolAgentTaskCommand,
    owner: ToolTaskOwner,
    recentUserMessage?: string,
    mediaScope?: ChatToolScope,
    conversation?: ApprovalConversationContext
  ): Promise<ToolTaskSnapshot> {
    this.validateAgentCommand(command);
    this.validateOwner(owner);
    return this.submitTask(
      command,
      "agent",
      structuredClone(owner),
      recentUserMessage?.slice(0, 8192),
      undefined,
      mediaScope,
      conversation
    );
  }
  private validateAgentCommand(command: ToolAgentTaskCommand) {
    validateArguments(command);
    validateAgentReference(command.agent);
    if (
      Object.keys(command).some(
        (key) =>
          !["operationId", "toolId", "method", "args", "agent"].includes(key)
      )
    )
      throw new ToolRuntimeError(
        "INVALID_COMMAND",
        "智能体调用仅接受已保存的身份与工具参数"
      );
  }
  private validateOwner(owner: ToolTaskOwner) {
    validateArguments(owner);
    if (
      owner.kind !== "chatGeneration" ||
      [owner.sessionId, owner.generationId].some(
        (value) => typeof value !== "string" || !value || value.length > 128
      ) ||
      Object.keys(owner).some(
        (key) => !["kind", "sessionId", "generationId"].includes(key)
      )
    )
      throw new ToolRuntimeError("INVALID_TASK_OWNER", "工具任务归属无效");
  }
  private async submitTask(
    command: ToolTaskCommand | ToolAgentTaskCommand,
    caller?: "agent" | "user" | "vcp",
    owner?: ToolTaskOwner,
    recentUserMessage?: string,
    boundary?: DistributedTaskBoundary,
    mediaScope?: ChatToolScope,
    conversation?: ApprovalConversationContext
  ): Promise<ToolTaskSnapshot> {
    validateArguments(command);
    const operationId = command.operationId;
    const submission = this.acceptTask(
      command,
      caller,
      owner,
      recentUserMessage,
      boundary,
      mediaScope,
      conversation
    );
    const pending = this.submissions.get(operationId) ?? new Set();
    this.submissions.set(operationId, pending);
    pending.add(submission);
    const remove = () => {
      pending.delete(submission);
      if (!pending.size) this.submissions.delete(operationId);
    };
    void submission.then(remove, remove);
    return submission;
  }
  private async existingReceipt(operationId: string, fingerprint: string) {
    if (this.closing)
      throw new ToolRuntimeError("RUNTIME_STOPPED", "后台工具服务正在退出");
    const hot = this.state.tasks.find(
      (record) => record.snapshot.operationId === operationId
    );
    const existing = hot ?? (await this.storage.findTask({ operationId }));
    if (!existing) return undefined;
    if (existing.fingerprint !== fingerprint)
      throw new ToolRuntimeError(
        "OPERATION_CONFLICT",
        "同一操作标识已用于其他调用"
      );
    return structuredClone(
      hot ? this.current(hot.snapshot.id) : this.validateRecord(existing)
    );
  }
  private async acceptTask(
    command: ToolTaskCommand | ToolAgentTaskCommand,
    caller?: "agent" | "user" | "vcp",
    owner?: ToolTaskOwner,
    recentUserMessage?: string,
    boundary?: DistributedTaskBoundary,
    mediaScope?: ChatToolScope,
    conversation?: ApprovalConversationContext
  ): Promise<ToolTaskSnapshot> {
    if (
      typeof command.operationId !== "string" ||
      !command.operationId ||
      command.operationId.length > 128 ||
      typeof command.toolId !== "string" ||
      typeof command.method !== "string"
    )
      throw new ToolRuntimeError("INVALID_COMMAND", "工具调用参数无效");
    validateArguments(command.args);
    const input = structuredClone(command);
    const approvalConversation = conversation
      ? structuredClone(conversation)
      : undefined;
    const referenceScope =
      owner && mediaScope
        ? {
            waitForTurn: mediaScope.waitForTurn,
            effectiveUserProfileId: mediaScope.effectiveUserProfileId,
            referenceMediaAssetIds: mediaScope.referenceMediaAssetIds?.slice(),
          }
        : undefined;
    // Capture the caller's input before initialization or storage can yield.
    await this.initialize();
    await this.flushResults().catch(() => {});
    let executionSettings: ToolArguments = {};
    let admission: AgentToolAdmission | undefined;
    const fingerprint = createHash("sha256")
      .update(
        stable(
          (boundary
            ? {
                caller: caller ?? "domain",
                command: input,
                source: boundary.identity,
              }
            : owner
              ? { caller, command: input, owner }
              : caller
                ? { caller, command: input }
                : input) as unknown as JsonValue
        )
      )
      .digest("hex");
    const existing = await this.transaction(() =>
      this.existingReceipt(input.operationId, fingerprint)
    );
    if (existing) return existing;
    this.assertNotRestoring();
    if (this.closing)
      throw new ToolRuntimeError("RUNTIME_STOPPED", "后台工具服务正在退出");
    await boundary?.authorize();
    this.assertNotRestoring();
    if (this.closing)
      throw new ToolRuntimeError("RUNTIME_STOPPED", "后台工具服务正在退出");
    // Dynamic providers can start plugins or read domain state. Keep that wait out of task writes.
    const controller = new AbortController();
    const done = this.registry
      .describe(input.toolId, controller.signal)
      .then(() => null);
    const query = { controller, done };
    this.queries.add(query);
    try {
      await done;
    } finally {
      this.queries.delete(query);
    }
    let releaseRequest: (() => void | Promise<void>) | undefined;
    const receipt = await this.transaction(async () => {
      const existing = await this.existingReceipt(
        input.operationId,
        fingerprint
      );
      if (existing) {
        return {
          snapshot: existing,
          fresh: false,
        };
      }
      if (this.pendingResults.size)
        throw new ToolRuntimeError(
          "RESULTS_PENDING_SAVE",
          "工具结果等待保存，请稍后重试"
        );
      await boundary?.authorize();
      // Accepted retries keep their policy; new tasks use the Agent saved after discovery.
      const agentReference =
        caller === "agent"
          ? (input as ToolAgentTaskCommand).agent
          : boundary?.agent;
      if (agentReference)
        admission = await admitSavedAgent(this.agents, agentReference.id);
      if (admission && input.toolId === "process" && !boundary) {
        const permissions = this.savedProcessPermissions(admission.agent.id);
        if (permissions)
          admission.policy.processPermissions = structuredClone(permissions);
      }
      if (admission && recentUserMessage !== undefined)
        admission.recentUserMessage = recentUserMessage;
      if (admission && approvalConversation)
        admission.conversation = approvalConversation;
      const policy = admission?.policy;
      const descriptor = this.registry
        .list()
        .find((tool) => tool.id === input.toolId);
      if (!descriptor) throw unavailableTool(input.toolId);
      if (
        !descriptor.enabled ||
        this.state.settings.tools[input.toolId]?.enabled === false
      )
        throw new ToolRuntimeError("TOOL_DISABLED", "工具已停用");
      const method = descriptor.methods.find(
        (method) => method.name === input.method
      );
      if (
        !method ||
        (caller &&
          !method.agentCallable &&
          !(caller === "vcp" && method.distributedExposed))
      )
        throw new ToolRuntimeError("METHOD_NOT_ALLOWED", "工具方法未开放调用");
      if (policy) assertAgentBinding(policy, input.toolId, input.method);
      if (
        method.requiresVisualPreview &&
        (!owner || !this.chatRun?.(owner.generationId)?.display)
      )
        throw new ToolRuntimeError(
          "VISUAL_PREVIEW_UNAVAILABLE",
          "请在支持图片输入和工具调用的桌面聊天中预览"
        );
      executionSettings = structuredClone({
        ...this.state.settings.tools[input.toolId]?.settings,
        ...(input.toolId === "process"
          ? {}
          : policy?.toolSettings?.[input.toolId]),
      });
      // Background generation requires a per-call choice, never a saved override.
      if (input.toolId === MEDIA_AGENT_TOOL_ID) delete executionSettings.async;
      // Validate the same effective arguments that will be used for approval and invocation.
      let requestArgs = input.args;
      if (caller)
        requestArgs = this.registry.prepare(
          input.toolId,
          input.method,
          input.args,
          executionSettings,
          caller === "vcp" ? "distributed" : "protocol"
        ).args;
      const companion = companionMethod(
        input.toolId,
        input.method,
        requestArgs
      );
      if (companion && boundary)
        throw new ToolRuntimeError(
          "METHOD_NOT_ALLOWED",
          "分布式调用请分别使用已分享的方法"
        );
      if (companion && policy)
        assertAgentBinding(policy, companion[0], companion[1]);
      const selectedSummary = await this.registry.summarizeRequest(
        input.toolId,
        input.method,
        requestArgs
      );
      const requestSummary =
        selectedSummary && boundary
          ? { ...selectedSummary, 接收端: boundary.source.server }
          : selectedSummary;
      const now = Date.now();
      const snapshot: ToolTaskSnapshot = {
        id: randomUUID(),
        operationId: input.operationId,
        toolId: input.toolId,
        method: input.method,
        status: "accepted",
        ...(requestSummary === undefined ? {} : { requestSummary }),
        ...(caller ? { caller } : {}),
        ...(boundary ? { source: structuredClone(boundary.source) } : {}),
        ...(owner ? { owner } : {}),
        ...(admission
          ? {
              agent: {
                id: admission.agent.id,
                revision: admission.agent.revision,
              },
            }
          : {}),
        createdAt: now,
        updatedAt: now,
      };
      const next = this.copyState();
      next.tasks.push({
        fingerprint,
        snapshot,
        ...(admission ? { admission } : {}),
      });
      releaseRequest = await this.registry.reserveRequest(
        input.toolId,
        input.method,
        requestArgs,
        snapshot.id
      );
      try {
        await this.commit(next, [snapshot.id]);
      } catch (error) {
        await releaseRequest?.();
        throw error;
      }
      this.publish(snapshot, "accepted");
      return { snapshot: structuredClone(snapshot), fresh: true };
    });
    if (receipt.fresh) {
      if (this.closing) {
        await releaseRequest?.();
        await this.update(receipt.snapshot.id, {
          status: "interrupted",
          error: {
            code: "RUNTIME_INTERRUPTED",
            message: "应用正在退出，请确认结果后重新发起",
          },
        });
      } else
        this.launch(
          receipt.snapshot.id,
          input,
          executionSettings,
          caller,
          admission,
          boundary,
          referenceScope,
          releaseRequest
        );
    }
    return receipt.snapshot;
  }
  private launch(
    id: string,
    command: ToolTaskCommand,
    settings: ToolArguments,
    caller?: "agent" | "user" | "vcp",
    admission?: AgentToolAdmission,
    boundary?: DistributedTaskBoundary,
    mediaScope?: ChatToolScope,
    releaseRequest?: () => void | Promise<void>
  ) {
    const controller = new AbortController();
    const active: ActiveTask = { controller, done: Promise.resolve() };
    this.running.set(id, active);
    const timer = boundary
      ? setTimeout(
          () => {
            // After preflight, the node receives a receipt and the media queue owns the job.
            if (hasMediaReceipt(this.current(id))) return;
            controller.abort(new ToolRuntimeError(
              "DISTRIBUTED_TOOL_TIMEOUT", "分布式调用等待超时，请重试"
            ));
          },
          boundary.timeoutMs
        )
      : undefined;
    timer?.unref?.();
    active.done = this.run(
      id,
      command,
      controller,
      settings,
      caller,
      admission,
      boundary,
      mediaScope
    ).finally(async () => {
      clearTimeout(timer);
      await this.registry.drainTask(id);
      try {
        await releaseRequest?.();
      } finally {
        this.running.delete(id);
        await this.archiveTerminalTasks();
      }
    });
    // Pending outcomes stay observable while persistence retries, and shutdown drains them.
    void active.done.catch(() => {});
  }
  private update(
    id: string,
    patch: Partial<ToolTaskSnapshot>,
    recordRecovery = false,
    retainOutcome = false
  ): Promise<void> {
    return this.transaction(async () => {
      const current = this.current(id);
      if (
        terminal(current) &&
        !(recordRecovery && current.status === "cancelled")
      )
        return;
      const next = this.copyState(id);
      const record = next.tasks.find((record) => record.snapshot.id === id)!;
      const target = record.snapshot;
      Object.assign(target, patch, { updatedAt: Date.now() });
      if (current.status === "cancelled") target.status = "cancelled";
      if (terminal(target) && target.approval?.status === "pending") {
        target.approval.status = "expired";
        target.approval.resolvedAt = target.updatedAt;
        target.approval.audit = {
          ...target.approval.audit,
          origin: "cancelled",
        };
        target.approvalOrigin = "cancelled";
      }
      try {
        await this.commit(next, [id]);
      } catch (error) {
        if (retainOutcome) {
          this.pendingResults.set(id, record);
          const snapshot: ToolTaskSnapshot = {
            ...target,
            status: "interrupted",
            error: {
              code: "RESULT_NOT_SAVED",
              message: "任务结果等待保存，请保持应用运行并检查磁盘空间",
            },
          };
          this.unsaved.set(id, snapshot);
          this.publish(snapshot, "interrupted");
          this.retryResults();
        }
        throw error;
      }
      this.publish(target, target.status);
    });
  }
  private async run(
    id: string,
    command: ToolTaskCommand,
    controller: AbortController,
    settings: ToolArguments,
    caller?: "agent" | "user" | "vcp",
    admission?: AgentToolAdmission,
    boundary?: DistributedTaskBoundary,
    mediaScope?: ChatToolScope
  ) {
    const policy = admission?.policy;
    const savedProcessPermissions = policy?.processPermissions;
    const processPermissions: ProcessPermissions | undefined =
      policy?.approveAll === true
        ? { mode: "full", rules: savedProcessPermissions?.rules ?? [] }
        : policy?.mode === "manual"
          ? { mode: "confirm", rules: savedProcessPermissions?.rules ?? [] }
          : savedProcessPermissions;
    let outcome: Partial<ToolTaskSnapshot>;
    let recordRecovery = false;
    try {
      await this.update(id, { status: "running" });
      if (terminal(this.current(id))) return;
      controller.signal.throwIfAborted();
      const result = await this.registry.execute(
        command.toolId,
        command.method,
        command.args,
        {
          taskId: id,
          signal: controller.signal,
          chatSessionId: this.current(id).owner?.sessionId,
          chatGenerationId: this.current(id).owner?.generationId,
          ...(command.toolId === MEDIA_AGENT_TOOL_ID &&
            (caller === "agent" || caller === "vcp") &&
            this.current(id).owner &&
            policy && {
              ...(boundary && { asyncMediaServer: boundary.source.server }),
              allowAsyncMedia:
                (caller === "agent" || !!boundary?.allowAsyncMedia) &&
                isAgentMethodEnabled(policy, command.toolId, MEDIA_GENERATE) &&
                isAgentMethodEnabled(policy, command.toolId, MEDIA_TASK_STATUS),
            }),
          ...mediaScope,
          ...(admission
            ? {
                agent: structuredClone(admission.agent),
                ...(command.toolId === "process" && !boundary
                  ? {
                      processPermissions: structuredClone(processPermissions),
                    }
                  : {}),
              }
            : {}),
          settings:
            command.toolId === "web-canvas"
              ? {
                  ...settings,
                  canvasDraftOwner:
                    this.chatRun?.(this.current(id).owner?.generationId ?? "")
                      ?.owner ?? "",
                  visualPreviewRunId:
                    this.current(id).owner?.generationId ?? "",
                }
              : settings,
          ...(policy ? { timeoutMs: policy.timeout } : {}),
          ...(policy || boundary
            ? {
                beforeInvoke: async (
                  args: ToolArguments,
                  method: import("../../shared/runtime/tools").ToolMethodDescriptor,
                  signal: AbortSignal,
                  checkAccess?: () => Promise<void>
                ) => {
                  await boundary?.authorize();
                  if (!policy) return;
                  const companion = companionMethod(
                    command.toolId,
                    command.method,
                    args
                  );
                  if (
                    method.approval === "always" ||
                    (isRuleApproved(policy, command.toolId, command.method) &&
                      (!companion ||
                        isRuleApproved(policy, companion[0], companion[1])))
                  )
                    return;
                  await checkAccess?.();
                  const tool = this.registry
                    .list()
                    .find((tool) => tool.id === command.toolId)!;
                  await this.requestApproval(
                    id,
                    {
                      kind: "tool",
                      title: `${tool.name} · ${method.displayName || method.name}${companion?.[1] === "write" ? "并保存到会话工作区" : ""}`,
                      details: {
                        toolId: command.toolId,
                        method: command.method,
                        args,
                        description:
                          method.description ?? tool.description ?? "",
                      },
                    },
                    signal
                  );
                },
              }
            : {}),
          requestApproval: async (prompt, signal, manualOnly) => {
            await boundary?.authorize();
            await this.requestApproval(
              id,
              boundary
                ? {
                    ...prompt,
                    details: {
                      ...prompt.details,
                      接收端: boundary.source.server,
                    },
                  }
                : prompt,
              signal,
              manualOnly
            );
            await boundary?.authorize();
          },
          reportProgress: (message, value, data) => {
            if (controller.signal.aborted || terminal(this.current(id))) return;
            if (
              typeof message !== "string" ||
              (value !== undefined &&
                (!Number.isFinite(value) || value < 0 || value > 1))
            )
              return;
            if (data !== undefined) {
              assertJson(data);
              if (Buffer.byteLength(JSON.stringify(data)) > 4 * 1024 ** 2)
                throw new ToolRuntimeError(
                  "TASK_PROGRESS_TOO_LARGE",
                  "工具进度数据过大"
                );
            }
            const task = this.current(id);
            task.progress = {
              message: message.slice(0, 1000),
              ...(value === undefined ? {} : { value }),
              ...(data === undefined ? {} : { data: structuredClone(data) }),
            };
            this.publish(task, "progress");
          },
        },
        caller === "vcp" ? "distributed" : caller ? "protocol" : "user"
      );
      controller.signal.throwIfAborted();
      outcome = {
        status: "completed",
        result,
        ...(policy
          ? {
              approvalOrigin:
                this.current(id).approval?.audit?.origin ??
                (this.current(id).approval?.status === "approved"
                  ? "manual"
                  : "rule"),
            }
          : {}),
      };
    } catch (error) {
      const deadline =
        controller.signal.reason instanceof ToolRuntimeError &&
        controller.signal.reason.code === "DISTRIBUTED_TOOL_TIMEOUT";
      const recovery = error instanceof ToolRecoveryError;
      const reason = recovery
        ? error
        : deadline
          ? controller.signal.reason
          : error;
      const cancelled = controller.signal.aborted && !deadline;
      const stateNotSaved = error instanceof ToolStateSaveError;
      outcome = {
        status: cancelled
          ? "cancelled"
          : stateNotSaved
            ? "interrupted"
            : "failed",
        ...(reason instanceof ToolRuntimeError && reason.details !== undefined
          ? { result: reason.details }
          : {}),
        error: {
          code:
            cancelled && !recovery
              ? "TASK_CANCELLED"
              : reason instanceof ToolRuntimeError
                ? reason.code
                : "TOOL_EXECUTION_FAILED",
          message:
            cancelled && !recovery
              ? "任务已取消"
              : stateNotSaved
                ? "工具状态保存失败，执行已停止，请检查磁盘空间"
                : reason instanceof Error
                  ? reason.message
                  : "工具执行失败",
        },
      };
      recordRecovery =
        recovery ||
        (cancelled &&
          reason instanceof ToolRuntimeError &&
          reason.details !== undefined);
    }
    // Completion persistence has a separate recovery path from execution errors.
    await this.update(id, outcome, recordRecovery, true);
  }

  private fileRecoveryVersion(task: ToolTaskSnapshot): string | undefined {
    if (
      !terminal(task) ||
      !isRecoverableFileTask(task) ||
      !needsFileRecovery(task)
    )
      return undefined;
    return createHash("sha256")
      .update(
        stable({
          id: task.id,
          operationId: task.operationId,
          updatedAt: task.updatedAt,
          error: task.error ?? null,
          result:
            task.result === undefined
              ? { present: false }
              : { present: true, value: task.result },
        })
      )
      .digest("hex");
  }
  async read(id: string, cursor?: ToolTaskCursor): Promise<ToolTaskRead> {
    await this.initialize();
    if (!this.closing) await this.flushResults().catch(() => {});
    if (
      cursor &&
      (typeof cursor.generation !== "string" ||
        !Number.isSafeInteger(cursor.sequence) ||
        cursor.sequence < 0)
    )
      throw new ToolRuntimeError("INVALID_CURSOR", "任务事件游标无效");
    const sequence = this.sequence;
    const first = this.events[0]?.sequence ?? this.sequence + 1;
    const resetRequired =
      !cursor ||
      cursor.generation !== this.generation ||
      cursor.sequence < first - 1 ||
      cursor.sequence > this.sequence;
    const snapshot = structuredClone(await this.snapshot(id));
    const fileRecoveryVersion = this.fileRecoveryVersion(snapshot);
    return {
      snapshot,
      ...(fileRecoveryVersion ? { fileRecoveryVersion } : {}),
      cursor: { generation: this.generation, sequence },
      resetRequired,
      events: resetRequired
        ? []
        : structuredClone(
            this.events.filter(
              (event) =>
                event.taskId === id &&
                event.sequence <= sequence &&
                event.sequence > cursor!.sequence
            )
          ),
    };
  }
  /** Internal task projection avoids copying unrelated arguments/results on each generation poll. */
  async activeForGeneration(generationId: string) {
    await this.initialize();
    return structuredClone(
      this.state.tasks
        .map((record) => this.current(record.snapshot.id))
        .filter(
          (task) => task.owner?.generationId === generationId && !terminal(task)
        )
    );
  }
  /** Approval projection deliberately omits tool results and unrelated generation history. */
  async approvalsForGeneration(generationId: string) {
    await this.initialize();
    const tasks = await this.storage.project({ generationId });
    return structuredClone(
      tasks
        .map((task) => this.unsaved.get(task.id) ?? task)
        .filter((task) => task.approval)
        .map((task) => ({ taskId: task.id, approval: task.approval! }))
    );
  }
  /** Scoped audit projection includes cold records and preserves historical clear boundaries. */
  async projectTasks<T>(
    select: (
      tasks: readonly ToolTaskSnapshot[],
      active: ReadonlySet<string>
    ) => T,
    toolId: string,
    includeId?: string
  ): Promise<T> {
    await this.initialize();
    return structuredClone(
      select(
        (await this.storage.project({ toolId, includeId, results: true })).map(
          (task) => this.unsaved.get(task.id) ?? task
        ),
        new Set(this.running.keys())
      )
    );
  }
  async withStorageMaintenance<T>(
    action: (
      compactTools: () => Promise<{
        before: import("../../shared/runtime/repository-storage").DatabaseStorageUsage;
        after: import("../../shared/runtime/repository-storage").DatabaseStorageUsage;
      }>
    ) => Promise<T>
  ): Promise<T> {
    await this.initialize();
    await this.flushResults();
    return this.transaction(async () => {
      if (this.closing || this.restoring)
        throw new ToolRuntimeError(
          "RUNTIME_STOPPED",
          "后台工具正在退出或恢复，请稍后重试"
        );
      if (
        this.changingAvailability ||
        this.submissions.size ||
        this.running.size ||
        this.queries.size ||
        this.state.tasks.some((record) => !terminal(record.snapshot))
      )
        throw new ToolRuntimeError(
          "REPOSITORY_TASKS_ACTIVE",
          "请先停止后台工具任务，再整理数据库"
        );
      if (this.unsaved.size || this.pendingResults.size)
        throw new ToolRuntimeError(
          "RESULTS_PENDING_SAVE",
          "工具结果等待保存，请恢复磁盘可写状态后重试整理"
        );
      this.restoring = true;
      try {
        return await action(() => {
          if (!this.storage.storageUsage)
            throw new ToolRuntimeError(
              "REPOSITORY_STORAGE_UNAVAILABLE",
              "当前工具存储暂不支持体积整理"
            );
          return this.storage.storageUsage(true);
        });
      } finally {
        this.restoring = false;
      }
    });
  }
  async storageUsage() {
    await this.initialize();
    return this.transaction(async () => {
      if (this.closing || !this.storage.storageUsage)
        throw new ToolRuntimeError(
          "REPOSITORY_STORAGE_UNAVAILABLE",
          "工具存储暂时无法读取，请稍后重试"
        );
      return this.storage.storageUsage(false);
    });
  }
  async withRepositoryRestore<T>(
    relative: string | undefined,
    merge: boolean,
    action: (
      companion?: import("../repository-archive/restore").RepositoryRestoreCompanion
    ) => Promise<T>
  ): Promise<T> {
    await this.initialize();
    await this.flushResults();
    return this.transaction(async () => {
      if (this.closing)
        throw new ToolRuntimeError("RUNTIME_STOPPED", "后台工具服务正在退出");
      if (
        this.changingAvailability ||
        this.submissions.size ||
        this.running.size ||
        this.queries.size ||
        this.state.tasks.some((record) => !terminal(record.snapshot))
      )
        throw new ToolRuntimeError(
          "REPOSITORY_TASKS_ACTIVE",
          "请先停止后台工具任务，再导入配置"
        );
      if (this.unsaved.size || this.pendingResults.size)
        throw new ToolRuntimeError(
          "RESULTS_PENDING_SAVE",
          "工具结果等待保存，请恢复磁盘可写状态后重试导入"
        );
      if (relative && !this.storage.withRestore)
        throw new ToolRuntimeError(
          "RESTORE_UNAVAILABLE",
          "工具恢复暂不可用，请重启应用后重试"
        );
      this.restoring = true;
      let result!: T;
      let failed = false;
      let failure: unknown;
      try {
        try {
          result = relative
            ? await this.storage.withRestore!(
                relative,
                merge,
                (value) => this.validateState(value),
                action
              )
            : await action();
        } catch (error) {
          failed = true;
          failure = error;
        }
        try {
          const state = (await this.storage.read()) as
            ToolRuntimeState | undefined;
          this.validateState(state ?? initial());
          this.state = state ?? initial();
          this.archiveSizes.clear();
          await this.applyAvailability(this.state.settings);
          for (const record of this.state.tasks)
            this.publish(record.snapshot, record.snapshot.status);
          this.notifySettings();
        } catch (cause) {
          const error = new ToolRuntimeError(
            "RESTORE_RELOAD_FAILED",
            "工具记录重新加载失败，请重启应用"
          );
          this.loaded = Promise.reject(error);
          void this.loaded.catch(() => {});
          throw Object.assign(error, { cause });
        }
        if (failed) throw failure;
        return result;
      } finally {
        this.restoring = false;
      }
    });
  }
  /** All repository VACUUM statements run in one JavaScript turn after preceding tool commits. */
  async captureRepositories(
    sessions: import("../repository-archive/snapshot").PreparedRepositorySnapshot,
    domains: readonly import("../repository-archive/snapshot").PreparedRepositorySnapshot[] = [],
    relative?: string
  ) {
    await this.initialize();
    await this.flushResults();
    return this.transaction(async () => {
      if (this.closing)
        throw new ToolRuntimeError("RUNTIME_STOPPED", "后台工具服务正在退出");
      if (this.unsaved.size || this.pendingResults.size)
        throw new ToolRuntimeError(
          "RESULTS_PENDING_SAVE",
          "工具结果等待保存，请恢复磁盘可写状态后重试备份"
        );
      if (!this.storage.prepareSnapshot)
        throw new ToolRuntimeError(
          "SNAPSHOT_UNAVAILABLE",
          "工具备份暂不可用，请重新启动应用"
        );
      const tools = await this.storage.prepareSnapshot(relative);
      try {
        sessions.write();
        tools.write();
        for (const domain of domains) domain.write();
        return tools;
      } catch (error) {
        await tools.dispose();
        throw error;
      }
    });
  }
  /** Attach a local journal outcome to its original receipt before startup admits new work. */
  async recordFileRecovery(
    id: string,
    error: ToolRecoveryError
  ): Promise<boolean> {
    await this.initialize();
    return this.transaction(async () => {
      const record = await this.storage.findTask({ id });
      if (!record) return false;
      const task = this.validateRecord(record);
      if (!isRecoverableFileTask(task)) return false;
      if (
        !terminal(task) ||
        this.running.has(id) ||
        this.pendingResults.has(id) ||
        this.unsaved.has(id)
      )
        return false;
      // Completed effects, cleared results and reviewed recovery have settled their observable outcome.
      if (
        task.status === "completed" ||
        task.resultClearedAt !== undefined ||
        task.fileRecoveryResolvedAt !== undefined
      )
        return true;
      task.error = { code: error.code, message: error.message };
      task.result = error.details;
      await this.storage.write({ ...this.state, tasks: [record] }, [id]);
      this.state = {
        ...this.state,
        tasks: this.state.tasks.map((current) =>
          current.snapshot.id === id ? record : current
        ),
      };
      this.archiveSizes.delete(id);
      this.publish(task, task.status);
      return true;
    });
  }
  /** Explicit user review settles the audit record; filesystem contents stay under user control. */
  async resolveFileRecovery(
    id: string,
    expectedVersion: string
  ): Promise<ToolTaskSnapshot> {
    if (
      typeof id !== "string" ||
      !id ||
      id.length > 128 ||
      typeof expectedVersion !== "string" ||
      !/^[a-f0-9]{64}$/.test(expectedVersion)
    )
      throw new ToolRuntimeError(
        "INVALID_COMMAND",
        "请刷新任务详情后确认文件恢复"
      );
    const available = () => {
      if (this.closing || this.restoring)
        throw new ToolRuntimeError(
          "TOOL_RUNTIME_BUSY",
          "工具后台正在处理数据，请稍后重试"
        );
    };
    available();
    await this.initialize();
    return this.transaction(async () => {
      available();
      const record = await this.storage.findTask({ id });
      available();
      if (!record)
        throw new ToolRuntimeError("TASK_NOT_FOUND", "工具任务不存在");
      const task = this.validateRecord(record);
      if (
        !terminal(task) ||
        this.running.has(id) ||
        this.pendingResults.has(id) ||
        this.unsaved.has(id) ||
        this.resultInUse(task)
      )
        throw new ToolRuntimeError(
          "TASK_RESULT_IN_USE",
          "任务结果仍在使用或等待保存，请稍后重试"
        );
      if (!isRecoverableFileTask(task) || !hasFileRecoveryError(task))
        throw new ToolRuntimeError(
          "FILE_RECOVERY_NOT_REQUIRED",
          "这项任务没有待确认的文件恢复"
        );
      if (task.fileRecoveryResolvedAt !== undefined)
        return structuredClone(task);
      if (expectedVersion !== this.fileRecoveryVersion(task))
        throw new ToolRuntimeError(
          "FILE_RECOVERY_CHANGED",
          "文件恢复信息已更新，请刷新并检查当前路径后再确认"
        );
      task.fileRecoveryResolvedAt = Math.max(Date.now(), task.updatedAt);
      try {
        await this.storage.write({ ...this.state, tasks: [record] }, [id]);
      } catch (cause) {
        throw Object.assign(
          new ToolRuntimeError(
            "FILE_RECOVERY_NOT_SAVED",
            "文件恢复确认保存失败，请检查磁盘空间和文件占用后重试"
          ),
          { cause }
        );
      }
      this.state = {
        ...this.state,
        tasks: this.state.tasks.map((current) =>
          current.snapshot.id === id ? record : current
        ),
      };
      this.archiveSizes.delete(id);
      this.publish(task, "fileRecoveryResolved");
      return structuredClone(task);
    });
  }
  async clearTaskResult(id: string): Promise<ToolTaskSnapshot> {
    if (typeof id !== "string" || !id || id.length > 128)
      throw new ToolRuntimeError("INVALID_COMMAND", "请选择工具任务");
    const available = () => {
      if (this.closing || this.restoring)
        throw new ToolRuntimeError(
          "TOOL_RUNTIME_BUSY",
          "工具后台正在处理数据，请稍后重试"
        );
    };
    available();
    await this.initialize();
    return this.transaction(async () => {
      available();
      const { record, changed } = await this.storage
        .clearResult(id, Date.now(), (record) => {
          const task = this.validateRecord(record);
          available();
          if (needsFileRecovery(task))
            throw new ToolRuntimeError(
              "TASK_RESULT_RECOVERY_REQUIRED",
              "任务包含待处理的文件恢复信息，请先完成文件恢复"
            );
          if (
            !terminal(task) ||
            this.running.has(id) ||
            this.pendingResults.has(id) ||
            this.unsaved.has(id) ||
            this.resultInUse(task)
          )
            throw new ToolRuntimeError(
              "TASK_RESULT_IN_USE",
              "任务结果仍在使用或等待保存，请稍后重试"
            );
        })
        .catch((cause) => {
          if (cause instanceof ToolRuntimeError) throw cause;
          throw Object.assign(
            new ToolRuntimeError(
              "TASK_RESULT_NOT_CLEARED",
              "任务结果清理失败，请检查磁盘空间和文件占用后重试"
            ),
            { cause }
          );
        });
      if (changed) {
        this.state = {
          ...this.state,
          tasks: this.state.tasks.map((current) =>
            current.snapshot.id === id ? record : current
          ),
        };
        this.archiveSizes.delete(id);
        this.publish(record.snapshot, "resultCleared");
      }
      return structuredClone(record.snapshot);
    });
  }
  async findTask(operationId: string): Promise<ToolTaskSnapshot | null> {
    if (
      typeof operationId !== "string" ||
      !operationId ||
      operationId.length > 128
    )
      throw new ToolRuntimeError("INVALID_COMMAND", "工具操作标识无效");
    await this.initialize();
    // A recovery lookup must observe submissions already waiting for durable acceptance.
    await Promise.allSettled([...(this.submissions.get(operationId) ?? [])]);
    await this.writes.catch(() => {});
    if (!this.closing) await this.flushResults().catch(() => {});
    const hot = this.state.tasks.find(
      (record) => record.snapshot.operationId === operationId
    );
    if (hot) return structuredClone(this.current(hot.snapshot.id));
    const record = await this.storage.findTask({ operationId });
    return record ? structuredClone(this.validateRecord(record)) : null;
  }
  async history(input: ToolTaskHistoryQuery, scope?: ChatTaskHistoryScope) {
    const query = taskHistoryQuery(input);
    await this.initialize();
    if (!this.closing) {
      await this.flushResults().catch(() => {});
      await this.archiveTerminalTasks();
    }
    const page = await this.storage.history(query, scope);
    page.tasks = page.tasks.map((task) => {
      const snapshot: ToolTaskSnapshot = {
        ...(this.unsaved.get(task.id) ?? task),
      };
      // The internal, chat-scoped query summarizes its own generation results.
      if (!scope) delete snapshot.result;
      return snapshot;
    });
    return structuredClone(page);
  }
  async list() {
    await this.initialize();
    if (!this.closing) await this.archiveTerminalTasks();
    if (!this.closing) await this.flushResults().catch(() => {});
    return structuredClone(
      this.state.tasks.map((record) => this.current(record.snapshot.id))
    );
  }
  async cancel(id: string) {
    await this.initialize();
    const snapshot = await this.snapshot(id);
    if (terminal(snapshot)) return structuredClone(snapshot);
    this.running.get(id)?.controller.abort(new Error("任务已取消"));
    await this.update(id, {
      status: "cancelled",
      error: { code: "TASK_CANCELLED", message: "任务已取消" },
    });
    return structuredClone(this.current(id));
  }
  /** Parent scopes release only after the accepted invocation has unwound. */
  async cancelAndDrain(id: string): Promise<void> {
    try {
      await this.cancel(id);
    } finally {
      await Promise.allSettled([this.running.get(id)?.done]);
      await this.registry.drainTask(id);
    }
  }
  private async requestApproval(
    id: string,
    prompt: ToolApprovalPrompt,
    signal: AbortSignal,
    manualOnly = false
  ) {
    signal.throwIfAborted();
    validateArguments(prompt);
    validateArguments(prompt.details);
    if (
      typeof prompt.title !== "string" ||
      !prompt.title ||
      prompt.title.length > 200 ||
      Buffer.byteLength(JSON.stringify(prompt.details)) > 64 * 1024
    )
      throw new ToolRuntimeError("INVALID_APPROVAL", "审批内容无效或过长");
    const task = this.current(id);
    const admission = this.state.tasks.find(
      (record) => record.snapshot.id === id
    )?.admission;
    const backendOwned = !!task.owner && !!admission;
    if (admission?.policy.approveAll === true) {
      const now = Date.now();
      await this.update(id, {
        approvalOrigin: "rule",
        approval: {
          ...structuredClone(prompt),
          id: randomUUID(),
          status: "approved",
          policyOwner: "backend",
          requestedAt: now,
          resolvedAt: now,
          audit: { origin: "rule" },
        },
      });
      signal.throwIfAborted();
      return;
    }
    const arbitrating =
      !manualOnly &&
      backendOwned &&
      admission.policy.mode === "auto" &&
      admission.policy.decisionArbitration?.enabled === true &&
      !!this.approvalPolicy;
    let manualTimeout = backendOwned
      ? ((await this.approvalPolicy?.getManualTimeout?.(signal)) ?? null)
      : null;
    const processRuleAgentId =
      task.toolId === "process" &&
      !task.source &&
      admission?.policy.processPermissions?.mode === "rules" &&
      ruleFromProcessApproval(task.method, prompt.details, "allow")
        ? admission.agent.id
        : undefined;
    const approvalId = randomUUID();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let resolve!: () => void, reject!: (error: unknown) => void;
    const decision = new Promise<void>((yes, no) => {
      resolve = yes;
      reject = no;
    });
    // A simultaneous shutdown may reject while the pending request is being saved.
    void decision.catch(() => {});
    const scheduleTimeout = () => {
      clearTimeout(timer);
      const deadline = this.current(id).approval?.expiresAt;
      if (deadline === undefined) return;
      timer = setTimeout(
        () => {
          // Timers can wake slightly before the wall-clock deadline.
          if (Date.now() < deadline) {
            scheduleTimeout();
            return;
          }
          void this.resolveApprovalAs(
            { taskId: id, approvalId, decision: "deny" },
            "timeout",
            deadline
          ).catch(reject);
        },
        Math.max(0, deadline - Date.now())
      );
    };
    const waiter = { resolve, reject, manualTimeout, scheduleTimeout };
    this.approvals.set(approvalId, waiter);
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    try {
      signal.throwIfAborted();
      await this.update(id, {
        status: "waitingApproval",
        approval: {
          ...structuredClone(prompt),
          ...(processRuleAgentId ? { processRuleAgentId } : {}),
          id: approvalId,
          status: "pending",
          ...(backendOwned
            ? {
                policyOwner: "backend" as const,
                phase: arbitrating
                  ? ("arbitrating" as const)
                  : ("manual" as const),
              }
            : {}),
          ...(!arbitrating && manualTimeout !== null
            ? { expiresAt: Date.now() + manualTimeout }
            : {}),
          requestedAt: Date.now(),
        },
      });
      signal.throwIfAborted();
      if (terminal(this.current(id)))
        throw new ToolRuntimeError(
          "APPROVAL_EXPIRED",
          "任务已结束，请重新发起"
        );
      if (arbitrating) {
        const review = await this.approvalPolicy!.review(
          {
            task: structuredClone(this.current(id)),
            prompt: structuredClone(prompt),
            admission: structuredClone(admission),
          },
          signal
        );
        signal.throwIfAborted();
        await this.transaction(async () => {
          const current = this.current(id);
          if (
            terminal(current) ||
            current.approval?.id !== approvalId ||
            current.approval.status !== "pending"
          )
            throw new ToolRuntimeError("APPROVAL_EXPIRED", "审批请求已结束");
          const next = this.copyState(id);
          const target = next.tasks.find(
            (record) => record.snapshot.id === id
          )!.snapshot;
          const approval = target.approval!;
          manualTimeout =
            (await this.approvalPolicy?.getManualTimeout?.(signal)) ?? null;
          waiter.manualTimeout = manualTimeout;
          approval.phase = "manual";
          approval.arbitrationReason = review.reason.slice(0, 2000);
          approval.audit = {
            origin:
              review.action === "escalate"
                ? "manual"
                : (review.engine ?? review.audit?.engine ?? "jev"),
            ...(review.audit ? { arbiter: review.audit } : {}),
          };
          if (review.action === "escalate" && manualTimeout !== null)
            approval.expiresAt = Date.now() + manualTimeout;
          if (review.action !== "escalate") {
            approval.status =
              review.action === "approve" ? "approved" : "denied";
            approval.resolvedAt = Date.now();
            target.status = "running";
            target.approvalOrigin = approval.audit.origin;
          }
          target.updatedAt = Date.now();
          await this.commit(next, [id]);
          this.publish(target, target.status);
          if (review.action === "approve") resolve();
          else if (review.action === "deny")
            reject(
              new ToolRuntimeError(
                "APPROVAL_DENIED",
                `审批模型已拒绝操作：${approval.arbitrationReason}`
              )
            );
        });
      }
      // A settings save may have happened while this request was being created.
      if (backendOwned) await this.refreshApprovalTimeouts();
      if (this.current(id).approval?.status === "pending") scheduleTimeout();
      await decision;
      signal.throwIfAborted();
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      this.approvals.delete(approvalId);
    }
  }
  async listApprovals() {
    return (await this.list()).filter(
      (task) =>
        task.status === "waitingApproval" &&
        task.approval?.status === "pending" &&
        task.approval.phase !== "arbitrating"
    );
  }
  /** Reconfigure only live manual requests that follow the saved global policy. */
  async refreshApprovalTimeouts() {
    await this.transaction(async () => {
      if (this.closing || !this.approvals.size) return;
      const timeout =
        (await this.approvalPolicy?.getManualTimeout?.(
          new AbortController().signal
        )) ?? null;
      const changed = this.state.tasks.filter(({ snapshot: task }) => {
        const approval = task.approval;
        const waiter = approval && this.approvals.get(approval.id);
        return (
          task.status === "waitingApproval" &&
          approval?.status === "pending" &&
          approval.policyOwner === "backend" &&
          approval.phase === "manual" &&
          waiter &&
          waiter.manualTimeout !== timeout
        );
      });
      if (!changed.length) return;
      const next = this.copyState();
      const ids = new Set(changed.map(({ snapshot }) => snapshot.id));
      next.tasks = next.tasks.map((record) =>
        ids.has(record.snapshot.id) ? structuredClone(record) : record
      );
      const now = Date.now();
      const targets = next.tasks.filter(({ snapshot }) => ids.has(snapshot.id));
      for (const { snapshot } of targets) {
        if (timeout === null) delete snapshot.approval!.expiresAt;
        else snapshot.approval!.expiresAt = now + timeout;
        snapshot.updatedAt = now;
      }
      await this.commit(next, [...ids]);
      for (const { snapshot } of targets) {
        const waiter = this.approvals.get(snapshot.approval!.id)!;
        waiter.manualTimeout = timeout;
        waiter.scheduleTimeout();
        this.publish(snapshot, "waitingApproval");
      }
    });
  }
  resolveApproval(input: ToolApprovalDecision) {
    return this.resolveApprovalAs(input, "manual");
  }
  private async resolveApprovalAs(
    input: ToolApprovalDecision,
    origin: "manual" | "timeout",
    expectedDeadline?: number
  ) {
    await this.initialize();
    validateArguments(input);
    if (
      typeof input.taskId !== "string" ||
      typeof input.approvalId !== "string" ||
      !["approve", "deny"].includes(input.decision) ||
      (input.rememberProcessRule !== undefined &&
        typeof input.rememberProcessRule !== "boolean")
    )
      throw new ToolRuntimeError(
        "INVALID_APPROVAL",
        "请选择审批请求和处理方式"
      );
    const command = structuredClone(input);
    return this.transaction(async () => {
      if (this.closing)
        throw new ToolRuntimeError("RUNTIME_STOPPED", "后台工具服务正在退出");
      const task = this.current(command.taskId);
      const approval = task.approval;
      // A queued timeout from the previous policy must not settle a renewed request.
      if (
        origin === "timeout" &&
        (approval?.expiresAt !== expectedDeadline ||
          expectedDeadline === undefined ||
          expectedDeadline > Date.now())
      )
        return structuredClone(task);
      if (!approval || approval.id !== command.approvalId)
        throw new ToolRuntimeError(
          "APPROVAL_NOT_FOUND",
          "审批请求已更新，请刷新后重试"
        );
      const status = command.decision === "approve" ? "approved" : "denied";
      if (approval.status === status) return structuredClone(task);
      if (approval.status !== "pending")
        throw new ToolRuntimeError(
          "APPROVAL_CONFLICT",
          "审批请求已处理，请刷新后查看结果"
        );
      if (approval.phase === "arbitrating")
        throw new ToolRuntimeError(
          "APPROVAL_ARBITRATING",
          "审批模型正在审核，请稍候"
        );
      const waiter = this.approvals.get(approval.id);
      if (task.status !== "waitingApproval" || !waiter)
        throw new ToolRuntimeError(
          "APPROVAL_EXPIRED",
          "审批请求已结束，请重新发起任务"
        );
      const next = this.copyState(command.taskId);
      if (command.rememberProcessRule) {
        const agentId = approval.processRuleAgentId;
        const admission = this.state.tasks.find(
          (record) => record.snapshot.id === task.id
        )?.admission;
        const rule =
          task.toolId === "process" && !task.source
            ? ruleFromProcessApproval(
                task.method,
                approval.details,
                command.decision === "approve" ? "allow" : "deny"
              )
            : undefined;
        if (
          origin !== "manual" ||
          !rule ||
          !agentId ||
          admission?.agent.id !== agentId
        )
          throw new ToolRuntimeError(
            "PROCESS_RULE_UNAVAILABLE",
            "此审批无法保存为进程规则"
          );
        const policy = this.savedProcessPermissions(agentId);
        if (
          policy?.mode !== "rules" ||
          stable(policy as unknown as JsonValue) !==
            stable(
              (admission.policy.processPermissions ??
                null) as unknown as JsonValue
            )
        )
          throw new ToolRuntimeError(
            "VERSION_CONFLICT",
            "进程权限已更新，可以仅处理本次或重新发起命令"
          );
        const rules = policy.rules.filter(
          (existing) =>
            existing.cwd !== rule.cwd || !matchesProcessRule(existing, rule)
        );
        if (rules.length >= maxProcessRules)
          throw new ToolRuntimeError(
            "PROCESS_RULE_LIMIT",
            "进程规则已满，请在智能体设置中清理后再添加"
          );
        this.writeProcessPermissions(next, agentId, {
          mode: "rules",
          rules: [...rules, rule],
        });
      }
      const target = next.tasks.find(
        (record) => record.snapshot.id === command.taskId
      )!.snapshot;
      target.approval!.status = status;
      target.approval!.audit = { ...target.approval!.audit, origin };
      target.approvalOrigin = origin;
      target.approval!.resolvedAt = target.updatedAt = Date.now();
      target.status = "running";
      // The decision must be durable before execution can resume.
      await this.commit(next, [command.taskId]);
      this.publish(target, "running");
      if (command.rememberProcessRule) this.notifySettings();
      if (status === "approved") waiter.resolve();
      else
        waiter.reject(
          new ToolRuntimeError(
            origin === "timeout" ? "APPROVAL_TIMEOUT" : "APPROVAL_DENIED",
            origin === "timeout" ? "审批超时" : "操作已拒绝"
          )
        );
      return structuredClone(target);
    });
  }
  private notifySettings() {
    try {
      this.settingsChanged?.();
    } catch {
      /* Observers cannot reject a durable save. */
    }
  }
  private toolSettingsSnapshot(toolId: string): ToolSettingsSnapshot {
    if (!isToolId(toolId))
      throw new ToolRuntimeError("INVALID_ARGUMENTS", "请选择工具");
    const fields = this.registry.settingsFields(toolId);
    const schemaRevision = createHash("sha256")
      .update(stable(fields as unknown as JsonValue))
      .digest("hex");
    const settings = structuredClone(
      this.state.settings.tools[toolId]?.settings ?? {}
    );
    const revision = createHash("sha256")
      .update(stable([toolId, schemaRevision, settings]))
      .digest("hex");
    return { toolId, fields, settings, revision, schemaRevision };
  }
  async getToolSettings(toolId: string) {
    await this.initialize();
    return this.toolSettingsSnapshot(toolId);
  }
  async saveToolSettings(command: ToolSettingsSave) {
    await this.initialize();
    validateArguments(command);
    validateArguments(command.settings);
    if (
      Object.keys(command).some(
        (k) =>
          ![
            "toolId",
            "expectedRevision",
            "schemaRevision",
            "settings",
          ].includes(k)
      ) ||
      !isToolId(command.toolId) ||
      typeof command.expectedRevision !== "string" ||
      !/^[a-f0-9]{64}$/.test(command.expectedRevision) ||
      typeof command.schemaRevision !== "string" ||
      !/^[a-f0-9]{64}$/.test(command.schemaRevision)
    )
      throw new ToolRuntimeError("INVALID_SETTINGS", "工具配置保存参数无效");
    const input = structuredClone(command);
    return this.transaction(async () => {
      if (this.closing)
        throw new ToolRuntimeError("RUNTIME_STOPPED", "后台工具服务正在退出");
      const before = this.toolSettingsSnapshot(input.toolId);
      if (before.schemaRevision !== input.schemaRevision)
        throw new ToolRuntimeError(
          "SETTINGS_SCHEMA_CHANGED",
          "工具配置字段已更新，请重新加载后保存"
        );
      this.registry.validateSettings(input.toolId, input.settings);
      // Configuration updates converge by value; an uncertain successful write can be retried safely.
      if (stable(before.settings) === stable(input.settings)) return before;
      if (before.revision !== input.expectedRevision)
        throw new ToolRuntimeError(
          "VERSION_CONFLICT",
          "此工具配置已更新，请重新加载后保存"
        );
      const next = this.copyState();
      next.settings.revision++;
      next.settings.tools[input.toolId] = {
        enabled: next.settings.tools[input.toolId]?.enabled ?? true,
        settings: input.settings,
      };
      await this.commit(next, []);
      this.notifySettings();
      return this.toolSettingsSnapshot(input.toolId);
    });
  }
  private savedProcessPermissions(agentId: string) {
    const saved = this.state.settings.processPermissions;
    return saved && Object.prototype.hasOwnProperty.call(saved, agentId)
      ? saved[agentId]
      : null;
  }
  private processPermissionsSnapshot(agent: {
    id: string;
    name: string;
  }): ProcessPermissionsSnapshot {
    const permissions = this.savedProcessPermissions(agent.id);
    return {
      agentId: agent.id,
      agentName: agent.name,
      revision: createHash("sha256")
        .update(stable([agent.id, permissions] as unknown as JsonValue))
        .digest("hex"),
      permissions: structuredClone(permissions),
    };
  }
  async getProcessPermissions(agentId: string) {
    await this.initialize();
    const agent = await resolveSavedAgent(this.agents, { id: agentId });
    return this.processPermissionsSnapshot(agent);
  }
  private writeProcessPermissions(
    state: ToolRuntimeState,
    agentId: string,
    permissions: ProcessPermissions | null
  ) {
    const grants = (state.settings.processPermissions ??= {});
    if (permissions) grants[agentId] = permissions;
    else delete grants[agentId];
  }
  async saveProcessPermissions(input: ProcessPermissionsSave) {
    await this.initialize();
    validateArguments(input);
    if (
      !isAgentId(input.agentId) ||
      !/^[a-f0-9]{64}$/.test(input.expectedRevision) ||
      (input.confirmFullAccess !== undefined &&
        typeof input.confirmFullAccess !== "boolean") ||
      (input.permissions !== null && !isProcessPermissions(input.permissions))
    )
      throw new ToolRuntimeError(
        "INVALID_PROCESS_PERMISSIONS",
        "请检查进程权限设置"
      );
    const command = structuredClone(input);
    const agent = await resolveSavedAgent(this.agents, { id: command.agentId });
    return this.transaction(async () => {
      if (this.closing)
        throw new ToolRuntimeError("RUNTIME_STOPPED", "后台工具服务正在退出");
      this.assertNotRestoring();
      const before = this.processPermissionsSnapshot(agent);
      if (before.revision !== command.expectedRevision)
        throw new ToolRuntimeError(
          "VERSION_CONFLICT",
          "进程权限已更新，请重新加载后编辑"
        );
      if (
        command.permissions?.mode === "full" &&
        before.permissions?.mode !== "full" &&
        command.confirmFullAccess !== true
      )
        throw new ToolRuntimeError(
          "PROCESS_FULL_ACCESS_CONFIRMATION",
          "请确认完全访问的权限范围"
        );
      const next = this.copyState();
      this.writeProcessPermissions(next, agent.id, command.permissions);
      await this.commit(next, []);
      this.notifySettings();
      return this.processPermissionsSnapshot(agent);
    });
  }
  private publicSettings({ revision, tools }: ToolRuntimeSettings) {
    return structuredClone({ revision, tools });
  }
  async getSettings() {
    await this.initialize();
    return this.publicSettings(this.state.settings);
  }
  private async applyAvailability(settings: ToolRuntimeSettings) {
    await this.registry.configureAvailability(settings.tools);
  }
  async saveSettings(value: ToolRuntimeSettings) {
    await this.initialize();
    validateArguments(value);
    validateArguments(value.tools);
    if (!Number.isSafeInteger(value.revision) || value.revision < 0)
      throw new ToolRuntimeError("INVALID_SETTINGS", "工具配置版本无效");
    const input = structuredClone(value);
    const change = this.availabilityWrites
      .catch(() => {})
      .then(async () => {
        await this.transaction(async () => {
          if (this.closing)
            throw new ToolRuntimeError(
              "RUNTIME_STOPPED",
              "后台工具服务正在退出"
            );
          if (input.revision !== this.state.settings.revision)
            throw new ToolRuntimeError(
              "VERSION_CONFLICT",
              "工具设置已更新，请刷新后重试"
            );
          const catalog = this.registry.list();
          for (const [id, config] of Object.entries(input.tools)) {
            if (
              !catalog.some((tool) => tool.id === id) ||
              !config ||
              typeof config.enabled !== "boolean"
            )
              throw new ToolRuntimeError("INVALID_SETTINGS", "工具配置无效");
            validateArguments(config.settings);
            this.registry.validateSettings(id, config.settings);
          }
          this.assertNotRestoring();
          this.changingAvailability = true;
        });
        try {
          // Stopping a service drains methods that may still need to save task/approval state.
          await this.applyAvailability(input);
          return await this.transaction(async () => {
            if (this.closing)
              throw new ToolRuntimeError(
                "RUNTIME_STOPPED",
                "后台工具服务正在退出"
              );
            if (input.revision !== this.state.settings.revision)
              throw new ToolRuntimeError(
                "VERSION_CONFLICT",
                "工具设置已更新，请刷新后重试"
              );
            const next = this.copyState();
            next.settings = {
              ...next.settings,
              revision: input.revision + 1,
              tools: input.tools,
            };
            await this.commit(next, []);
            this.notifySettings();
            return this.publicSettings(next.settings);
          });
        } catch (error) {
          try {
            await this.applyAvailability(this.state.settings);
          } catch (rollback) {
            throw Object.assign(
              new ToolRuntimeError(
                "SETTINGS_RECOVERY_FAILED",
                "工具设置应用失败，请重启后台后重试"
              ),
              { errors: [error, rollback] }
            );
          }
          throw error;
        } finally {
          this.changingAvailability = false;
        }
      });
    this.availabilityWrites = change;
    return change;
  }
  shutdown(): Promise<void> {
    if (this.stopping) return this.stopping;
    this.closing = true;
    for (const set of this.observers.values()) set.forEach((wake) => wake());
    clearTimeout(this.retryTimer);
    this.stopping = (async () => {
      try {
        await this.initialize();
        for (const active of this.running.values())
          active.controller.abort(new Error("应用正在退出"));
        for (const query of this.queries)
          query.controller.abort(new Error("应用正在退出"));
        await Promise.allSettled([...this.queries].map((query) => query.done));
        await Promise.allSettled(
          [...this.running.values()].map((active) => active.done)
        );
        await this.availabilityWrites.catch(() => {});
        await this.writes.catch(() => {});
        await this.flushResults();
      } finally {
        try {
          await this.registry.shutdown();
        } finally {
          await this.storage.close?.();
        }
      }
    })();
    return this.stopping;
  }
}
