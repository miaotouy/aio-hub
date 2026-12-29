// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { chmod, mkdir, open, realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, relative, sep } from "node:path";
import { applicationPath } from "../../background-runtime/host/application-files";
import { ProcessExecutionError } from "../../background-runtime/host/process-runner";
import type {
  ExternalAgentAnswers,
  ExternalAgentEvent,
  ExternalAgentLink,
  ExternalAgentQuestion,
  ExternalAgentReceipt,
  ExternalAgentRpc,
  ExternalAgentRuntimeKind,
  ExternalApproval,
  ExternalApprovalDetails,
  ExternalApprovalSettings,
  ExternalDispatchPermission,
} from "../../shared/runtime/external-agents";
import {
  canChangeExternalQueue,
  DEFAULT_EXTERNAL_APPROVAL_SETTINGS,
  externalAgentCapabilities,
  externalAgentRuntimeName,
  isExternalAgentTerminalStatus,
} from "../../shared/runtime/external-agents";
import { buildApprovalConversation } from "../../shared/chat/approval-context";
import { DEFAULT_DECISION_ARBITRATION_CONFIG } from "../../services/decision-arbiter/types";
import { fingerprint, identity } from "../chat/document";
import { executionNodes } from "../chat/execution-nodes";
import { createModuleLogger } from "../logging";
import type { BackendServices } from "../services";
import { openDatabase, type SqliteDatabase } from "../sqlite";
import {
  assertArguments,
  ToolRuntimeError,
  type ToolCallContext,
} from "../tools/types";
import {
  CodexDesktop,
  codexId,
  type CodexEvent,
  type CodexSession,
  type CodexSessionObservation,
} from "./codex-desktop";
import { ClaudeCode } from "./claude-code";
import { AcpAgent, type AcpPermission } from "./acp";

const logger = createModuleLogger("backend/external-agents");
const now = () => new Date().toISOString();
const terminal = ["completed", "cancelled", "failed"];
const marker = (taskId: string) => `\n\n[AIO Hub delivery ${taskId}]`;
const markerPattern = /\n\n\[AIO Hub delivery ([a-f0-9-]{36})\]$/i;
const errorMessage = (error: unknown) =>
  error instanceof ToolRuntimeError
    ? error.message
    : "外部会话暂时不可用，请刷新后重试。";
const invalid = (message: string): never => {
  throw new ToolRuntimeError("INVALID_ARGUMENTS", message);
};
const messageText = (value: unknown) => {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.length > 12_000 ||
    value.includes("\0")
  )
    return invalid("请输入 1 至 12000 字的消息。");
  return value.trim();
};
const approvalSettings = (
  value: unknown
): ExternalApprovalSettings | undefined => {
  if (!value || typeof value !== "object") return;
  const config = value as Partial<ExternalApprovalSettings>;
  const {
    policy,
    autoApprove,
    autoRiskThreshold,
    denyRiskThreshold,
    intentThreshold,
    confidenceThreshold,
  } = config;
  if (
    (policy !== "manual" &&
      policy !== "deny" &&
      policy !== "workspace-read" &&
      policy !== "model") ||
    typeof autoApprove !== "boolean" ||
    typeof autoRiskThreshold !== "number" ||
    !(autoRiskThreshold >= 0 && autoRiskThreshold <= 1) ||
    typeof denyRiskThreshold !== "number" ||
    !(denyRiskThreshold >= autoRiskThreshold && denyRiskThreshold <= 1) ||
    typeof intentThreshold !== "number" ||
    !(intentThreshold >= 0 && intentThreshold <= 1) ||
    typeof confidenceThreshold !== "number" ||
    !(confidenceThreshold >= 0 && confidenceThreshold <= 1)
  )
    return;
  return {
    policy,
    autoApprove,
    autoRiskThreshold,
    denyRiskThreshold,
    intentThreshold,
    confidenceThreshold,
  };
};
export const isExternalAgentId = (id: unknown): id is string =>
  typeof id === "string" &&
  ["codex-", "claude-managed-", "claude-acp-", "agy-acp-", "dsh-acp-"].some(
    (prefix) => id.startsWith(prefix) && codexId.test(id.slice(prefix.length))
  );
const runtimeKind = (value: unknown): ExternalAgentRuntimeKind => {
  if (value === undefined || value === "codex") return "codex";
  if (
    value === "claude-managed" ||
    value === "claude-background" ||
    value === "claude-acp" ||
    value === "agy-acp" ||
    value === "dsh-acp"
  )
    return value;
  return invalid("请选择支持的外部执行方式。");
};

interface Link {
  detail: ExternalAgentLink;
  permission?: ExternalDispatchPermission;
  rollout: string;
  start: number;
  managedReady?: boolean;
  acpSessionId?: string;
}
interface Task {
  linkId: string;
  operationId: string;
  requestHash: string;
  receipt: ExternalAgentReceipt;
  position: number;
  source?: ExternalDispatchPermission & {
    dispatchNodeId: string;
    parentTaskId?: string;
  };
  outcome?: string;
  pendingMessage?: string;
  activities?: ExternalAgentEvent[];
  observingTurn?: { id: string; hadInput: boolean };
  observationEnded?: boolean;
  delivery?: "pending" | "delivered" | "unavailable";
  managed?: boolean;
  runtime?: ExternalAgentRuntimeKind;
}
interface ManagedRun {
  taskId: string;
  controller: AbortController;
  preview: string;
  done: Promise<void>;
}
interface WaitingApproval {
  linkId: string;
  detail: ExternalApproval;
  fullDetails?: ExternalApprovalDetails;
  detailsFetched?: boolean;
  decide: (value: "approve" | "deny") => void;
}

interface WaitingQuestion {
  linkId: string;
  detail: ExternalAgentQuestion;
  answer: (value?: ExternalAgentAnswers) => void;
}

function validateAnswers(value: unknown, question: ExternalAgentQuestion) {
  if (value === undefined) return;
  assertArguments(value);
  const entries = Object.entries(value);
  if (!entries.length) return invalid("请填写回答，或选择跳过。");
  const fields = new Map(question.fields.map((field) => [field.id, field]));
  for (const [id, answer] of entries) {
    const field = fields.get(id);
    if (!field || field.multiple !== Array.isArray(answer))
      return invalid("请按问题要求填写回答。");
    const values = Array.isArray(answer) ? answer : [answer];
    if (
      !values.length ||
      values.some(
        (item) =>
          typeof item !== "string" ||
          !item.trim() ||
          item.length > 12_000 ||
          (field.options &&
            !field.options.some((option) => option.value === item))
      )
    )
      return invalid("请按问题要求填写回答。");
  }
  if (
    question.fields.some(
      (field) =>
        field.required && !Object.prototype.hasOwnProperty.call(value, field.id)
    )
  )
    return invalid("请填写必答项。");
  return value as ExternalAgentAnswers;
}

interface CodexSessionWatch {
  controller: AbortController;
  observation: CodexSessionObservation;
  refreshedAt: number;
  retryAfter?: number;
  done: Promise<void>;
}

function dispatchedMessage(task: Task, text: string) {
  const suffix = marker(task.receipt.taskId);
  if (!text.endsWith(suffix)) return;
  const message = text.slice(0, -suffix.length);
  if (message === task.receipt.message || message === task.pendingMessage)
    return message;
}

/** Settlement requires an exact dispatched user item and a terminal event carrying that turn ID. */
export function observeExternalTask(
  task: Task,
  events: readonly CodexEvent[],
  skippedRecord?: boolean
) {
  const receipt = task.receipt;
  if (skippedRecord) {
    if (task.observingTurn) task.observingTurn.hadInput = true;
    if (receipt.turnId) {
      receipt.status = "uncertain";
      receipt.observationError = "本轮有一条记录过大，请在原生会话核对结果。";
    }
  }
  for (const event of events) {
    if (!receipt.turnId && event.kind === "start" && event.turnId)
      task.observingTurn = { id: event.turnId, hadInput: false };
    const message =
      event.kind === "user" && !receipt.turnId
        ? dispatchedMessage(task, event.text)
        : undefined;
    if (message !== undefined) {
      receipt.message = message;
      delete task.pendingMessage;
      receipt.turnId = event.turnId;
      delete receipt.needsNativeOpen;
      if (
        task.observingTurn?.id === event.turnId &&
        !task.observingTurn?.hadInput
      ) {
        receipt.status = "running";
        delete receipt.observationError;
      } else {
        receipt.status = "uncertain";
        receipt.observationError =
          "无法确认这条消息是本轮的首条输入，请在原生会话核对。";
      }
      delete task.observingTurn;
    } else if (receipt.turnId && event.turnId === receipt.turnId) {
      if (event.kind === "user") {
        receipt.status = "uncertain";
        receipt.observationError = "本轮包含其他输入，请在原生会话核对结果。";
      }
      if (
        event.kind === "end" ||
        event.kind === "cancel" ||
        event.kind === "error"
      ) {
        task.observationEnded = true;
        if (receipt.status === "uncertain") return;
        receipt.status =
          event.kind === "cancel"
            ? "cancelled"
            : event.kind === "error"
              ? "failed"
              : "completed";
        task.outcome =
          event.outcome?.slice(0, 24_000) ||
          (event.kind === "end"
            ? "Codex 已完成本轮，可在工作台查看活动。"
            : event.text);
        if (task.source) task.delivery = "pending";
        return;
      }
      if (
        receipt.status === "running" &&
        ["tool", "files", "plan"].includes(event.kind)
      ) {
        task.activities = [
          ...(task.activities ?? []),
          {
            position: event.position,
            turnId: event.turnId,
            at: event.at,
            kind: event.kind,
            text: event.text.slice(0, 240),
          },
        ].slice(-8);
      }
    } else if (
      event.kind === "user" &&
      task.observingTurn?.id === event.turnId &&
      task.observingTurn
    ) {
      task.observingTurn.hadInput = true;
    }
  }
}

/** Native sessions and AIO-managed processes retain separate execution ownership. */
export class ExternalAgentRuntime {
  private db?: Promise<SqliteDatabase>;
  private watchTimer?: ReturnType<typeof setInterval>;
  private watching?: Promise<void>;
  private sends = new Set<Promise<ExternalAgentReceipt>>();
  private queueChanges = new Map<string, Promise<ExternalAgentReceipt>>();
  private managedRuns = new Map<string, ManagedRun>();
  private approvals = new Map<string, WaitingApproval>();
  private questions = new Map<string, WaitingQuestion>();
  private codexWatches = new Map<string, CodexSessionWatch>();
  private closed = false;

  constructor(
    private root: string,
    private backend: BackendServices,
    private codex = new CodexDesktop(),
    private claude = new ClaudeCode(),
    private acp = new AcpAgent("claude"),
    private antigravity = new AcpAgent("antigravity"),
    private dsh = new AcpAgent("dsh")
  ) {}

  private acpFor(kind?: ExternalAgentRuntimeKind) {
    if (kind === "claude-acp") return this.acp;
    if (kind === "agy-acp") return this.antigravity;
    if (kind === "dsh-acp") return this.dsh;
  }

  start() {
    if (this.watchTimer || this.closed) return;
    this.watchTimer = setInterval(() => this.watch(), 1200);
    this.watchTimer.unref?.();
  }

  private database() {
    if (this.closed)
      throw new ToolRuntimeError(
        "EXTERNAL_AGENT_STOPPED",
        "外部智能体后台正在退出。"
      );
    return (this.db ??= (async () => {
      const file = applicationPath(this.root, "backend/external-agents.sqlite");
      await mkdir(dirname(file), { recursive: true });
      if (process.platform !== "win32") {
        await (await open(file, "a", 0o600)).close();
        await chmod(file, 0o600);
      }
      const db = await openDatabase(file);
      try {
        db.exec(`CREATE TABLE IF NOT EXISTS external_links(id TEXT PRIMARY KEY,session_id TEXT UNIQUE NOT NULL,body TEXT NOT NULL);
          CREATE TABLE IF NOT EXISTS external_tasks(id TEXT PRIMARY KEY,operation_id TEXT UNIQUE NOT NULL,link_id TEXT NOT NULL,created_at TEXT NOT NULL,waiting INTEGER NOT NULL,body TEXT NOT NULL);
          CREATE INDEX IF NOT EXISTS external_task_history ON external_tasks(link_id,created_at DESC);
          CREATE INDEX IF NOT EXISTS external_task_waiting ON external_tasks(id) WHERE waiting=1;
          CREATE TABLE IF NOT EXISTS external_events(position INTEGER PRIMARY KEY,link_id TEXT NOT NULL,body TEXT NOT NULL);
          CREATE INDEX IF NOT EXISTS external_event_history ON external_events(link_id,position);
          CREATE TABLE IF NOT EXISTS external_settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);`);
        return db;
      } catch (error) {
        db.close(true);
        throw error;
      }
    })().catch((error) => {
      this.db = undefined;
      throw error;
    }));
  }

  private linkRow(db: SqliteDatabase, id: unknown): Link {
    identity(id);
    const row = db
      .prepare("SELECT body FROM external_links WHERE id=?")
      .get(id);
    if (!row)
      throw new ToolRuntimeError("EXTERNAL_LINK_MISSING", "请先选择外部会话。");
    return JSON.parse(String(row.body));
  }

  private saveTask(db: SqliteDatabase, task: Task) {
    const waiting =
      task.delivery === "pending" ||
      (!task.observationEnded && !terminal.includes(task.receipt.status));
    db.prepare(
      `INSERT INTO external_tasks(id,operation_id,link_id,created_at,waiting,body) VALUES(?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET body=excluded.body,waiting=excluded.waiting`
    ).run(
      task.receipt.taskId,
      task.operationId,
      task.linkId,
      task.receipt.createdAt,
      Number(waiting),
      JSON.stringify(task)
    );
  }

  private taskRow(db: SqliteDatabase, id: string) {
    const row = db
      .prepare("SELECT body FROM external_tasks WHERE id=?")
      .get(id);
    return row ? (JSON.parse(String(row.body)) as Task) : undefined;
  }

  private writeManagedEvent(
    db: SqliteDatabase,
    task: Task,
    kind: ExternalAgentEvent["kind"],
    text: string
  ) {
    db.prepare("INSERT INTO external_events(link_id,body) VALUES(?,?)").run(
      task.linkId,
      JSON.stringify({
        turnId: task.receipt.taskId,
        taskId: task.receipt.taskId,
        at: now(),
        kind,
        text,
        origin: kind === "user" ? task.receipt.origin : undefined,
      } satisfies Omit<ExternalAgentEvent, "position">)
    );
  }

  private settleManaged(
    db: SqliteDatabase,
    task: Task,
    status: "completed" | "cancelled" | "failed",
    outcome: string,
    partialReply = ""
  ) {
    db.exec("BEGIN IMMEDIATE");
    try {
      task.receipt.status = status;
      task.outcome = partialReply
        ? `${outcome}\n\n部分回复\n${partialReply}`.slice(0, 24_000)
        : outcome;
      task.observationEnded = true;
      if (status === "failed") task.receipt.observationError = outcome;
      if (task.source) task.delivery = "pending";
      if (status === "completed") {
        const link = this.linkRow(db, task.linkId);
        if (!link.managedReady) {
          link.managedReady = true;
          db.prepare("UPDATE external_links SET body=? WHERE id=?").run(
            JSON.stringify(link),
            task.linkId
          );
        }
      }
      const reply = status === "completed" ? outcome : partialReply;
      if (reply)
        this.writeManagedEvent(db, task, "assistant", reply.slice(0, 18_000));
      this.writeManagedEvent(
        db,
        task,
        status === "completed"
          ? "end"
          : status === "cancelled"
            ? "cancel"
            : "error",
        status === "completed" ? "本轮已结束" : outcome
      );
      this.saveTask(db, task);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  private approvalPolicy(db: SqliteDatabase): ExternalApprovalSettings {
    const value = db
      .prepare("SELECT value FROM external_settings WHERE key='approval'")
      .get()?.value;
    if (typeof value === "string") {
      try {
        const config = approvalSettings(JSON.parse(value));
        if (config) return config;
      } catch {
        if (value === "deny" || value === "workspace-read")
          return { ...DEFAULT_EXTERNAL_APPROVAL_SETTINGS, policy: value };
      }
    }
    return { ...DEFAULT_EXTERNAL_APPROVAL_SETTINGS };
  }

  private async arbitrateAcp(
    task: Task,
    link: Link,
    request: AcpPermission,
    config: ExternalApprovalSettings,
    signal: AbortSignal
  ) {
    const source = task.source;
    const snapshot = source
      ? await this.backend.sessions.get(source.sourceSessionId)
      : undefined;
    const conversation =
      snapshot && source
        ? buildApprovalConversation(
            executionNodes.getNodePath(
              { ...snapshot.index, ...snapshot.detail },
              source.dispatchNodeId
            )
          )
        : undefined;
    const userMessage = source
      ? conversation?.userMessages.slice(-1)[0]?.text
      : task.receipt.message;
    const sufficientDetails =
      request.completeDetails &&
      ((request.kind === "execute" && !!request.command) ||
        (request.completePaths &&
          request.paths.length > 0 &&
          (request.kind === "read" ||
            (request.kind === "edit" && !!request.change))));
    const outcome = await this.backend.toolApprovalPolicy.reviewContext(
      {
        request: {
          requestId: crypto.randomUUID(),
          toolId: "external-agent-workbench",
          methodName: request.kind || "permission",
          toolName: link.detail.executor,
          rawBlock: "",
          args: {},
        },
        source: "external-agent",
        forceApproval: true,
        toolDescription: request.title,
        effectiveArgs: {
          project: link.detail.project,
          dispatch: task.receipt.message,
          paths: request.paths,
          command: request.command,
          change: request.change,
        },
        sessionId: source?.sourceSessionId,
        agentId: source?.agentId,
        recentUserMessage: userMessage,
        conversation,
        requestedAt: Date.now(),
      },
      {
        ...DEFAULT_DECISION_ARBITRATION_CONFIG,
        enabled: true,
        mode: "aggressive",
        autoRiskThreshold: config.autoRiskThreshold,
        forceApprovalRiskThreshold: config.autoRiskThreshold,
        denyRiskThreshold: config.denyRiskThreshold,
        intentThreshold: config.intentThreshold,
        confidenceThreshold: config.confidenceThreshold,
        autoApproveExternalSources:
          config.autoApprove && !!userMessage && sufficientDetails,
      },
      task.receipt.taskId,
      signal
    );
    if (
      outcome.action === "approve" &&
      !(config.autoApprove && userMessage && sufficientDetails)
    )
      return {
        action: "escalate" as const,
        reason: "请求还需要确认授权或操作范围。",
      };
    return { action: outcome.action, reason: outcome.reason };
  }

  private async reviewAcp(
    db: SqliteDatabase,
    link: Link,
    taskId: string,
    request: AcpPermission,
    signal: AbortSignal
  ) {
    signal.throwIfAborted();
    const config = this.approvalPolicy(db);
    const policy = config.policy;
    if (policy === "deny") {
      this.writeManagedEvent(
        db,
        this.taskRow(db, taskId)!,
        "approval",
        `策略已拒绝 · ${request.title}`
      );
      return request.deny;
    }
    if (
      policy === "workspace-read" &&
      request.kind === "read" &&
      request.approve &&
      !request.command &&
      request.completePaths &&
      request.paths.length
    ) {
      const paths = await Promise.all(
        request.paths.map(async (path) => {
          if (!isAbsolute(path)) return false;
          const actual = await realpath(path).catch(() => undefined);
          if (!actual) return false;
          const rel = relative(link.detail.project, actual);
          return (
            rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
          );
        })
      );
      signal.throwIfAborted();
      if (paths.every(Boolean)) {
        this.writeManagedEvent(
          db,
          this.taskRow(db, taskId)!,
          "approval",
          `策略已允许 · ${request.title}`
        );
        return request.approve;
      }
    }
    let reviewReason: string | undefined;
    if (policy === "model") {
      const task = this.taskRow(db, taskId)!;
      const decision = await this.arbitrateAcp(
        task,
        link,
        request,
        config,
        signal
      ).catch((error) => {
        signal.throwIfAborted();
        logger.warn("下游审批转人工", error);
        return {
          action: "escalate" as const,
          reason: "审批模型暂时不可用，请人工确认。",
        };
      });
      signal.throwIfAborted();
      const option =
        decision.action === "approve"
          ? request.approve
          : decision.action === "deny"
            ? request.deny
            : undefined;
      if (option) {
        this.writeManagedEvent(
          db,
          task,
          "approval",
          `模型已${decision.action === "approve" ? "允许" : "拒绝"} · ${request.title}`
        );
        return option;
      }
      reviewReason = decision.reason?.slice(0, 600);
    }
    const id = crypto.randomUUID();
    const detail: ExternalApproval = {
      id,
      taskId,
      title: request.title,
      paths: request.paths,
      command: request.command,
      change: request.change,
      truncatedFields: request.fullDetails
        ? (Object.keys(request.fullDetails) as Array<
            keyof ExternalApprovalDetails
          >)
        : undefined,
      reviewReason,
      canApprove: !!request.approve,
    };
    if (signal.aborted) return;
    const current = this.taskRow(db, taskId)!;
    if (
      current.receipt.status !== "running" &&
      current.receipt.status !== "awaiting_approval"
    )
      return;
    current.receipt.status = "awaiting_approval";
    this.saveTask(db, current);
    const decision = await new Promise<"approve" | "deny" | undefined>(
      (resolve) => {
        const abort = () => {
          this.approvals.delete(id);
          resolve(undefined);
        };
        signal.addEventListener("abort", abort, { once: true });
        this.approvals.set(id, {
          linkId: link.detail.id,
          detail,
          fullDetails: request.fullDetails,
          decide: (value) => {
            signal.removeEventListener("abort", abort);
            resolve(value);
          },
        });
      }
    );
    this.approvals.delete(id);
    const latest = this.taskRow(db, taskId)!;
    if (
      latest.receipt.status === "awaiting_approval" &&
      ![...this.approvals.values()].some(
        (entry) => entry.detail.taskId === taskId
      )
    ) {
      latest.receipt.status = "running";
      this.saveTask(db, latest);
    }
    if (!decision || signal.aborted) return;
    this.writeManagedEvent(
      db,
      latest,
      "approval",
      `${decision === "approve" ? "你已允许" : "你已拒绝"} · ${request.title}`
    );
    return decision === "approve" ? request.approve : request.deny;
  }

  private async askQuestion(
    db: SqliteDatabase,
    task: Task,
    question: Pick<ExternalAgentQuestion, "title" | "fields">,
    signal: AbortSignal
  ) {
    if (signal.aborted) return;
    const detail = {
      ...question,
      id: crypto.randomUUID(),
      taskId: task.receipt.taskId,
    };
    this.writeManagedEvent(
      db,
      task,
      "question",
      question.fields.map((field) => field.label).join("\n")
    );
    const answer = await new Promise<ExternalAgentAnswers | undefined>(
      (resolve) => {
        const finish = (value?: ExternalAgentAnswers) => {
          signal.removeEventListener("abort", abort);
          this.questions.delete(detail.id);
          resolve(value);
        };
        const abort = () => finish();
        signal.addEventListener("abort", abort, { once: true });
        this.questions.set(detail.id, {
          linkId: task.linkId,
          detail,
          answer: finish,
        });
      }
    );
    if (!signal.aborted)
      this.writeManagedEvent(
        db,
        task,
        "question",
        answer ? "已提交回答" : "已跳过问题"
      );
    return answer;
  }

  private startManaged(db: SqliteDatabase, link: Link, task: Task) {
    const controller = new AbortController();
    const { project, session } = link.detail;
    const acp = this.acpFor(link.detail.runtime);
    task.receipt.status = "sending";
    this.saveTask(db, task);
    const run: ManagedRun = {
      taskId: task.receipt.taskId,
      controller,
      preview: "",
      done: Promise.resolve(),
    };
    this.managedRuns.set(task.linkId, run);
    const onReady = () => {
      const current = this.taskRow(db, run.taskId)!;
      if (controller.signal.aborted) return;
      current.receipt.status = "running";
      current.receipt.turnId = run.taskId;
      this.writeManagedEvent(db, current, "start", "开始执行");
      this.writeManagedEvent(db, current, "user", current.receipt.message);
      this.saveTask(db, current);
    };
    const onText = (value: string) => {
      run.preview = value;
    };
    const execute = async () => {
      if (acp) {
        return acp.prompt({
          project,
          sessionId: link.acpSessionId,
          message: task.receipt.message,
          signal: controller.signal,
          onSession: (id) => {
            const saved = this.linkRow(db, task.linkId);
            saved.acpSessionId = id;
            db.prepare("UPDATE external_links SET body=? WHERE id=?").run(
              JSON.stringify(saved),
              task.linkId
            );
          },
          onReady,
          onText,
          onActivity: (kind, text) => {
            const current = this.taskRow(db, run.taskId)!;
            this.writeManagedEvent(db, current, kind, text);
            current.activities = [
              ...(current.activities ?? []),
              { kind, position: 0, at: now(), text: text.slice(0, 240) },
            ].slice(-8);
            this.saveTask(db, current);
          },
          decide: (permission, signal) =>
            this.reviewAcp(db, link, run.taskId, permission, signal),
          ask: (question, signal) =>
            this.askQuestion(db, task, question, signal),
        });
      }
      const resume = await this.claude.hasHistory(project, session.id);
      if (!resume && link.managedReady)
        throw new ToolRuntimeError(
          "CLAUDE_HISTORY_MISSING",
          "Claude Code 的会话记录已移走，无法继续原会话。"
        );
      return this.claude.prompt({
        id: session.id,
        project,
        resume,
        message: task.receipt.message,
        signal: controller.signal,
        onReady,
        onText,
      });
    };
    run.done = execute()
      .then(
        (outcome) =>
          this.settleManaged(
            db,
            this.taskRow(db, run.taskId)!,
            "completed",
            outcome
          ),
        (error) => {
          const runtimeError =
            error instanceof ToolRuntimeError ? error : undefined;
          const cancelled =
            runtimeError?.code === "ACP_CANCELLED" ||
            (!acp &&
              controller.signal.aborted &&
              (error === controller.signal.reason ||
                (error instanceof ProcessExecutionError &&
                  error.code === "PROCESS_CANCELLED")));
          this.settleManaged(
            db,
            this.taskRow(db, run.taskId)!,
            cancelled ? "cancelled" : "failed",
            cancelled
              ? "本轮已停止。"
              : controller.signal.aborted
                ? "未收到本轮的停止回执，请检查会话状态。"
                : runtimeError
                  ? runtimeError.message
                  : `${externalAgentRuntimeName(link.detail.runtime)} 执行中断，请检查 CLI 状态后重试。`,
            acp && runtimeError?.code !== "ANTIGRAVITY_OUTPUT_DISCARDED"
              ? run.preview
              : undefined
          );
        }
      )
      .catch((error) => logger.warn("外部执行结果写入中断", error))
      .finally(() => {
        this.managedRuns.delete(task.linkId);
        this.watch();
      });
  }

  private async changeCodexQueue(
    db: SqliteDatabase,
    link: Link,
    task: Task,
    message?: string
  ) {
    const { taskId, queueItemId } = task.receipt;
    if (
      !queueItemId ||
      !codexId.test(queueItemId) ||
      this.queueChanges.has(taskId)
    )
      return invalid("队列正在变化，请刷新后查看消息状态。");
    const change = (async () => {
      const session = await this.session(link);
      const current = this.taskRow(db, taskId)!;
      if (current.receipt.status !== "queued")
        return invalid("消息已开始发送，请查看当前轮次。");
      if (message !== undefined) {
        current.pendingMessage = message;
        this.saveTask(db, current);
      }
      try {
        await this.codex.changeQueue(
          session.id,
          link.detail.project,
          queueItemId,
          message === undefined ? undefined : message + marker(taskId)
        );
      } catch (error) {
        const code = error instanceof ToolRuntimeError ? error.code : undefined;
        if (
          code === "CODEX_QUEUE_CHANGED" ||
          code === "CODEX_QUEUE_CHANGE_UNCERTAIN"
        ) {
          current.receipt.status = "uncertain";
          current.receipt.observationError = errorMessage(error);
        }
        if (code !== "CODEX_QUEUE_CHANGE_UNCERTAIN")
          delete current.pendingMessage;
        this.saveTask(db, current);
        throw error;
      }
      delete current.pendingMessage;
      if (message !== undefined) current.receipt.message = message;
      else {
        current.receipt.status = "cancelled";
        delete current.receipt.needsNativeOpen;
        current.outcome = "已撤回待发送的消息。";
        current.observationEnded = true;
        if (current.source) current.delivery = "pending";
      }
      this.saveTask(db, current);
      return current.receipt;
    })();
    this.queueChanges.set(taskId, change);
    try {
      return await change;
    } finally {
      this.queueChanges.delete(taskId);
      this.watch();
    }
  }

  private async stopTask(
    db: SqliteDatabase,
    link: Link,
    taskId: string,
    action?: "interrupt" | "withdraw"
  ) {
    const task = this.taskRow(db, taskId);
    if (!task || task.linkId !== link.detail.id)
      return invalid("请选择此会话的任务。");
    if (
      !task.managed &&
      action !== "interrupt" &&
      canChangeExternalQueue(link.detail.runtime, task.receipt)
    )
      return (await this.changeCodexQueue(db, link, task)).status;
    if (
      !task.managed &&
      action === undefined &&
      runtimeKind(link.detail.runtime) === "codex"
    ) {
      const { status, turnId, message } = task.receipt;
      if (terminal.includes(status)) return status;
      if (status === "running" && turnId) {
        await this.codex.controlTurn(
          link.detail.project,
          link.detail.session.id,
          turnId,
          { waitForInterrupt: true, expectedInput: message + marker(taskId) }
        );
        // The native confirmation can arrive before the rollout is readable.
        this.watch();
        const current = this.taskRow(db, taskId)!.receipt.status;
        return current === "running" ? "cancelled" : current;
      }
    }
    if (
      externalAgentCapabilities(link.detail.runtime).stop !== "turn" ||
      !task.managed
    )
      throw new ToolRuntimeError(
        "EXTERNAL_STOP_UNAVAILABLE",
        "请在 Codex Desktop 停止该轮执行。"
      );
    const run = this.managedRuns.get(task.linkId);
    if (
      action === "interrupt" &&
      (run?.taskId !== taskId ||
        !["running", "awaiting_approval"].includes(task.receipt.status))
    )
      throw new ToolRuntimeError(
        "EXTERNAL_TURN_CHANGED",
        "所选轮次已结束或状态已变化，请重新选择发送方式。"
      );
    if (action === "withdraw" && task.receipt.status !== "queued")
      return invalid("消息已开始发送，请查看当前轮次。");
    if (terminal.includes(task.receipt.status)) return task.receipt.status;
    if (task.receipt.status === "queued")
      this.settleManaged(db, task, "cancelled", "已撤回待发送的消息。");
    if (run?.taskId === taskId) {
      task.receipt.status = "stopping";
      this.saveTask(db, task);
      run.controller.abort();
      await run.done;
    }
    return this.taskRow(db, taskId)!.receipt.status;
  }

  async cancel(taskId: string, context: ToolCallContext) {
    const task = await this.ownedTask(taskId, context);
    if (!task) return;
    const db = await this.database();
    const status = await this.stopTask(
      db,
      this.linkRow(db, task.linkId),
      taskId
    );
    return { taskId, cancelled: status === "cancelled", state: status };
  }

  private async project(value: unknown) {
    if (typeof value !== "string" || !isAbsolute(value) || value.includes("\0"))
      return invalid("请输入项目文件夹的绝对路径。");
    const path = await realpath(value).catch(() =>
      invalid("找不到项目文件夹，请检查路径。")
    );
    if (!(await stat(path)).isDirectory())
      return invalid("请选择项目所在的文件夹。");
    return path;
  }

  private async permission(
    value: unknown
  ): Promise<ExternalDispatchPermission | undefined> {
    if (value === undefined) return;
    assertArguments(value);
    identity(value.sourceSessionId);
    identity(value.agentId);
    const [session, agent] = await Promise.all([
      this.backend.sessions.get(value.sourceSessionId),
      this.backend.agents.get(value.agentId),
    ]);
    if (!session || !agent)
      return invalid("来源 Chat 或智能体已删除，请重新选择。");
    return { sourceSessionId: value.sourceSessionId, agentId: value.agentId };
  }

  private async session(link: Link): Promise<CodexSession> {
    return this.codex.session(
      link.detail.project,
      link.detail.session.id,
      link.rollout
    );
  }

  private watchCodexSession(link: Link) {
    if (this.closed) return;
    const { id, project, session } = link.detail;
    const now = Date.now();
    const existing = this.codexWatches.get(id);
    if (existing) {
      existing.refreshedAt = now;
      if (existing.retryAfter === undefined || existing.retryAfter > now)
        return;
    }
    const controller = new AbortController();
    const observation: CodexSessionObservation = { approvals: new Map() };
    const observer: CodexSessionWatch = {
      controller,
      observation,
      refreshedAt: now,
      done: this.codex
        .watchSession(project, session.id, controller.signal, observation)
        .catch(() => {
          // The native window remains usable while the shared observer reconnects.
        })
        .finally(() => {
          observer.retryAfter = Date.now() + 5_000;
        }),
    };
    this.codexWatches.set(id, observer);
  }

  private receiptStatus(task: Task) {
    const { status, turnId } = task.receipt;
    if (status === "running" && turnId) {
      if (
        [...this.questions.values()].some(
          (entry) => entry.detail.taskId === task.receipt.taskId
        )
      )
        return "awaiting_input" as const;
      const requests = this.codexWatches.get(task.linkId)?.observation
        .approvals;
      if (
        [...(requests?.values() ?? [])].some(
          (request) => request.turnId === turnId
        )
      )
        return "awaiting_approval" as const;
    }
    return status;
  }

  private async send(
    link: Link,
    operationId: string,
    value: unknown,
    source?: Task["source"],
    signal?: AbortSignal,
    afterStopping?: string
  ) {
    const message = messageText(value);
    const origin = source ? "chat" : "workbench";
    const requestHash = fingerprint([
      link.detail.id,
      message,
      origin,
      source?.sourceSessionId,
      source?.agentId,
      ...(afterStopping ? [afterStopping] : []),
    ]);
    const db = await this.database();
    const replay = () => {
      const row = db
        .prepare("SELECT body FROM external_tasks WHERE operation_id=?")
        .get(operationId);
      if (!row) return;
      const saved = JSON.parse(String(row.body)) as Task;
      if (saved.requestHash !== requestHash)
        return invalid("这次发送已用于其他消息，请创建新消息。");
      return saved.receipt;
    };
    const previous = replay();
    if (previous) return previous;
    const kind = runtimeKind(link.detail.runtime);
    const { nextMessage } = externalAgentCapabilities(kind);
    if (nextMessage === "terminal")
      return invalid("请在 Claude Code 终端向此会话发送消息。");
    const session =
      nextMessage === "codex-queue" ? await this.session(link) : undefined;
    if (afterStopping && session) {
      await this.codex.controlTurn(
        link.detail.project,
        session.id,
        afterStopping,
        {
          waitForInterrupt: true,
        }
      );
    } else if (afterStopping) {
      const stopped = await this.stopTask(db, link, afterStopping, "interrupt");
      if (stopped !== "cancelled")
        throw new ToolRuntimeError(
          "EXTERNAL_STOP_UNCONFIRMED",
          stopped === "completed"
            ? "本轮已自行完成，请重新选择发送方式。"
            : "未收到停止确认，请检查本轮状态后再发送。"
        );
    }
    const position = session ? await this.codex.end(session) : 0;
    const duplicate = replay();
    if (duplicate) return duplicate;
    signal?.throwIfAborted();
    const current = this.linkRow(db, link.detail.id);
    if (
      source &&
      (current.permission?.agentId !== source.agentId ||
        current.permission?.sourceSessionId !== source.sourceSessionId)
    )
      throw new ToolRuntimeError(
        "EXTERNAL_DISPATCH_DENIED",
        "请在工作台为当前 Chat 和智能体授权派工。"
      );
    const task: Task = {
      linkId: link.detail.id,
      operationId,
      requestHash,
      position,
      source,
      managed: nextMessage === "local-queue" || undefined,
      runtime: kind === "codex" ? undefined : kind,
      receipt: {
        taskId: crypto.randomUUID(),
        message,
        origin,
        sourceSessionId: source?.sourceSessionId,
        createdAt: now(),
        status: session ? "sending" : "queued",
      },
    };
    this.saveTask(db, task);
    if (!session) {
      this.watch();
      return task.receipt;
    }
    const promise = (async () => {
      const accepted = await this.codex
        .queue(
          session.id,
          link.detail.project,
          message + marker(task.receipt.taskId)
        )
        .then(
          (queue) => ({ ...queue, status: "queued" as const }),
          (error) => ({
            status: (error instanceof ToolRuntimeError &&
            error.code === "CODEX_CLI_UNAVAILABLE"
              ? "failed"
              : "uncertain") as "failed" | "uncertain",
            observationError: errorMessage(error),
          })
        );
      const latest = this.taskRow(db, task.receipt.taskId)!;
      if (latest.receipt.status === "sending")
        Object.assign(latest.receipt, accepted);
      else if ("queueItemId" in accepted)
        latest.receipt.queueItemId = accepted.queueItemId;
      this.saveTask(db, latest);
      return latest.receipt;
    })();
    this.sends.add(promise);
    try {
      return await promise;
    } finally {
      this.sends.delete(promise);
    }
  }

  async available(context: ToolCallContext) {
    if (!context.agent || !context.chatSessionId) return [];
    const db = await this.database();
    return db
      .prepare("SELECT body FROM external_links ORDER BY rowid")
      .all()
      .map((row) => JSON.parse(String(row.body)) as Link)
      .filter(
        ({ detail, permission }) =>
          externalAgentCapabilities(detail.runtime).nextMessage !==
            "terminal" &&
          permission?.agentId === context.agent?.id &&
          permission?.sourceSessionId === context.chatSessionId
      )
      .map(({ detail }) => ({
        id: `${runtimeKind(detail.runtime)}-${detail.id}`,
        name: detail.executor,
        description: detail.session.title,
        project: detail.project,
        conversationId: detail.id,
        modes: ["background"],
      }));
  }

  async ask(args: Record<string, unknown>, context: ToolCallContext) {
    if (!isExternalAgentId(args.agentId)) return invalid("请选择外部执行者。");
    if (args.mode !== undefined && args.mode !== "background")
      return invalid("外部执行者通过后台派工，请使用 background 模式。");
    const id = args.agentId.slice(-36);
    if (args.conversationId !== undefined && args.conversationId !== id)
      return invalid("执行者与外部会话不匹配。");
    const db = await this.database();
    const link = this.linkRow(db, id);
    if (args.agentId !== `${runtimeKind(link.detail.runtime)}-${id}`)
      return invalid("执行者与外部会话不匹配。");
    if (
      !context.agent ||
      !context.chatSessionId ||
      !context.chatGenerationId ||
      link.permission?.agentId !== context.agent.id ||
      link.permission?.sourceSessionId !== context.chatSessionId
    )
      throw new ToolRuntimeError(
        "EXTERNAL_DISPATCH_DENIED",
        "请在工作台为当前 Chat 和智能体授权派工。"
      );
    const generation = await this.backend.sessions.generations.get(
      context.chatGenerationId
    );
    const dispatchNodeId = generation.nodeIds[generation.nodeIds.length - 1];
    if (!dispatchNodeId || generation.sessionId !== context.chatSessionId)
      throw new ToolRuntimeError(
        "EXTERNAL_DISPATCH_DENIED",
        "未找到本次派工的来源消息，请重试。"
      );
    const parent = await this.backend.sessions.subAgents.ownerOfGeneration(
      generation.id,
      generation.operationId
    );
    const receipt = await this.send(
      link,
      `chat-${context.taskId}`,
      args.message,
      {
        ...link.permission,
        dispatchNodeId,
        parentTaskId: parent?.snapshot.taskId,
      },
      context.signal
    );
    return {
      result: JSON.stringify({
        taskId: receipt.taskId,
        conversationId: id,
        state: receipt.status,
        executor: link.detail.executor,
        needsNativeOpen: receipt.needsNativeOpen,
        error: receipt.observationError,
      }),
      executionMetadata: {
        externalAgentTask: {
          taskId: receipt.taskId,
          linkId: id,
          executor: link.detail.executor,
          runtime: runtimeKind(link.detail.runtime),
          status: receipt.status,
        },
      },
    };
  }

  async ownedTask(id: string, context: ToolCallContext) {
    if (!codexId.test(id)) return;
    const task = this.taskRow(await this.database(), id);
    if (!task) return;
    if (
      !task.source ||
      task.source.agentId !== context.agent?.id ||
      task.source.sourceSessionId !== context.chatSessionId
    )
      throw new ToolRuntimeError(
        "EXTERNAL_TASK_ACCESS_DENIED",
        "只能查看或操作当前 Chat 派发的外部任务。"
      );
    return {
      ...task,
      receipt: { ...task.receipt, status: this.receiptStatus(task) },
    };
  }

  private watch() {
    if (this.watching || this.closed) return;
    this.watching = this.observe()
      .catch((error) => logger.warn("外部任务观察暂时中断", error))
      .finally(() => {
        this.watching = undefined;
      });
  }

  private async observe() {
    for (const [id, observer] of this.codexWatches) {
      if (Date.now() - observer.refreshedAt < 15_000) continue;
      this.codexWatches.delete(id);
      observer.controller.abort();
    }
    const db = await this.database();
    const rows = db
      .prepare(
        "SELECT body FROM external_tasks WHERE waiting=1 ORDER BY created_at,rowid"
      )
      .all();
    for (const row of rows) {
      const original = JSON.parse(String(row.body)) as Task;
      if (this.closed) return;
      const saved = this.taskRow(db, original.receipt.taskId)!;
      const {
        receipt: { taskId },
      } = saved;
      if (this.queueChanges.has(taskId)) continue;
      if (saved.managed && !saved.observationEnded) {
        const run = this.managedRuns.get(saved.linkId);
        if (saved.receipt.status === "queued") {
          if (!run)
            this.startManaged(db, this.linkRow(db, saved.linkId), saved);
        } else if (run?.taskId !== taskId) {
          this.settleManaged(db, saved, "failed", "上次执行已中断。");
        }
      } else if (
        !saved.observationEnded &&
        !terminal.includes(saved.receipt.status)
      ) {
        try {
          const link = this.linkRow(db, saved.linkId);
          const page = await this.codex.read(
            await this.session(link),
            saved.position
          );
          const current = this.taskRow(db, taskId)!;
          if (
            !this.queueChanges.has(taskId) &&
            current.position === saved.position &&
            !terminal.includes(current.receipt.status)
          ) {
            if (current.receipt.status === "sending" && !this.sends.size) {
              current.receipt.status = "uncertain";
              current.receipt.observationError =
                "上次发送未取得回执，请在原生会话核对消息。";
            }
            if (current.receipt.status !== "uncertain")
              delete current.receipt.observationError;
            observeExternalTask(current, page.events, page.skippedRecord);
            current.position = page.next;
            if (JSON.stringify(current) !== JSON.stringify(saved))
              this.saveTask(db, current);
            if (
              current.receipt.status === "running" &&
              (await this.codex.hasControlSocket())
            )
              this.watchCodexSession(link);
          }
        } catch (error) {
          if (this.queueChanges.has(taskId)) continue;
          const current = this.taskRow(db, taskId)!;
          const message = errorMessage(error);
          if (
            !terminal.includes(current.receipt.status) &&
            current.receipt.status !== "uncertain" &&
            current.receipt.observationError !== message
          ) {
            current.receipt.observationError = message;
            this.saveTask(db, current);
          }
        }
      }
      const task = this.taskRow(db, taskId)!;
      const source = task.source;
      const status = task.receipt.status;
      if (
        task.delivery === "pending" &&
        isExternalAgentTerminalStatus(status) &&
        source &&
        !this.backend.chatSessions.resourceRuns(source.sourceSessionId).length
      ) {
        const link = this.linkRow(db, task.linkId);
        const executor = externalAgentRuntimeName(link.detail.runtime);
        const name = link.detail.runtime ? executor : "Codex";
        const delivered = await this.backend.withRepositoryAccess(() =>
          this.backend.sessions.subAgents.deliverExternal({
            taskId,
            sessionId: source.sourceSessionId,
            dispatchNodeId: source.dispatchNodeId,
            executor,
            status,
            text: `${name} 下游任务${task.receipt.status === "completed" ? "已完成" : "已结束"}\n${task.outcome || "请打开工作台查看。"}`,
          })
        );
        task.delivery = delivered ? "delivered" : "unavailable";
        this.saveTask(db, task);
        if (delivered)
          await this.backend.chatSessions.reconcile(source.sourceSessionId);
      }
    }
  }

  async call(method: keyof ExternalAgentRpc, value: unknown): Promise<unknown> {
    const db = await this.database();
    if (method === "externalAgents.list")
      return db
        .prepare("SELECT body FROM external_links ORDER BY rowid")
        .all()
        .map((row) => (JSON.parse(String(row.body)) as Link).detail);
    assertArguments(value);
    if (method === "externalAgents.statuses") {
      const requested = value.taskIds;
      if (!Array.isArray(requested) || requested.length > 32)
        return invalid("请选择要观察的外部任务。");
      const ids = requested.filter(
        (id): id is string => typeof id === "string" && codexId.test(id)
      );
      if (ids.length !== requested.length)
        return invalid("请选择要观察的外部任务。");
      return Object.fromEntries(
        ids.flatMap((id) => {
          const task = this.taskRow(db, id);
          return task ? [[id, this.receiptStatus(task)]] : [];
        })
      );
    }
    if (method === "externalAgents.approvalPolicy") {
      if (value.settings === undefined) return this.approvalPolicy(db);
      const settings = approvalSettings(value.settings);
      if (!settings)
        return invalid("请检查下游审批阈值，拒绝阈值需高于或等于允许阈值。");
      db.prepare(
        "INSERT INTO external_settings(key,value) VALUES('approval',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value"
      ).run(JSON.stringify(settings));
      return settings;
    }
    if (method === "externalAgents.discover") {
      const kind = runtimeKind(value.runtime);
      const id = value.sessionId;
      if (
        id !== undefined &&
        (typeof id !== "string" ||
          (!codexId.test(id) &&
            !(kind === "claude-background" && /^[a-f0-9]{8}$/i.test(id))))
      )
        return invalid("请输入有效的会话 ID。");
      const project = await this.project(value.project);
      if (externalAgentCapabilities(kind).session === "create") {
        await (this.acpFor(kind) ?? this.claude).executable();
        return { sessions: [] };
      }
      if (kind === "agy-acp")
        return {
          sessions: (await this.antigravity.find(project, id)).filter(
            (session) => codexId.test(session.id)
          ),
        };
      if (kind === "claude-background")
        return {
          sessions: (await this.claude.find(project, id)).map(
            ({ state: _state, ...session }) => session
          ),
        };
      const [sessions, canCreateCodex] = await Promise.all([
        this.codex.find(project, id),
        id === undefined ? this.codex.canCreate(project) : undefined,
      ]);
      return {
        sessions: sessions.map(({ rollout: _rollout, ...session }) => session),
        canCreateCodex,
      };
    }
    if (method === "externalAgents.link") {
      const kind = runtimeKind(value.runtime);
      const capabilities = externalAgentCapabilities(kind);
      const sessionId = value.sessionId;
      const newManagedSession =
        capabilities.session === "create" ||
        (capabilities.session === "create-or-discover" &&
          sessionId === undefined);
      const createCodex = value.create === true;
      if (createCodex && (kind !== "codex" || sessionId !== undefined))
        return invalid("请选择 Codex 新建会话。");
      if (
        !newManagedSession &&
        !createCodex &&
        (typeof sessionId !== "string" || !codexId.test(sessionId))
      )
        return invalid("请选择要关联的会话。");
      if (
        typeof value.executor !== "string" ||
        !value.executor.trim() ||
        value.executor.length > 80
      )
        return invalid("请输入执行者名称。");
      const project = await this.project(value.project);
      const permission = await this.permission(value.permission);
      if (permission && capabilities.nextMessage === "terminal")
        return invalid("原生后台会话通过 Claude Code 终端收发消息。");
      let rollout = "";
      let start = 0;
      let session: ExternalAgentLink["session"];
      let acpSessionId: string | undefined;
      if (newManagedSession) {
        if (sessionId !== undefined) return invalid("请选择新建会话。");
        await (this.acpFor(kind) ?? this.claude).executable();
        session = {
          id: crypto.randomUUID(),
          title: value.executor.trim(),
          updatedAt: now(),
        };
      } else if (kind === "agy-acp") {
        const [existing] = await this.antigravity.find(
          project,
          String(sessionId)
        );
        if (!existing) return invalid("此项目下找不到该 Antigravity 会话。");
        session = existing;
        acpSessionId = session.id;
      } else if (kind === "claude-background") {
        const { state: _state, ...existing } = await this.claude.background(
          project,
          String(sessionId)
        );
        session = existing;
        start = await this.claude.end(project, session.id).catch((error) => {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
          throw error;
        });
      } else {
        const { rollout: path, ...existing } = createCodex
          ? await this.codex.create(project, value.executor.trim())
          : await this.codex.session(project, String(sessionId));
        session = existing;
        rollout = path;
        start = await this.codex.end({ ...session, rollout });
      }
      const key = kind === "codex" ? session.id : `${kind}:${session.id}`;
      const existing =
        db
          .prepare("SELECT body FROM external_links WHERE session_id=?")
          .get(key) ??
        (acpSessionId &&
          db
            .prepare(
              `SELECT body FROM external_links
               WHERE json_extract(body,'$.detail.runtime')='agy-acp'
                 AND json_extract(body,'$.acpSessionId')=?`
            )
            .get(acpSessionId));
      if (existing) return (JSON.parse(String(existing.body)) as Link).detail;
      const detail: ExternalAgentLink = {
        id: crypto.randomUUID(),
        session,
        project,
        executor: value.executor.trim(),
        runtime: kind === "codex" ? undefined : kind,
        sourceSessionId: permission?.sourceSessionId,
        dispatchAgentId: permission?.agentId,
      };
      db.prepare(
        "INSERT INTO external_links(id,session_id,body) VALUES(?,?,?)"
      ).run(
        detail.id,
        key,
        JSON.stringify({
          detail,
          permission,
          rollout,
          start,
          acpSessionId,
        } satisfies Link)
      );
      return detail;
    }
    const link = this.linkRow(db, value.linkId);
    const kind = runtimeKind(link.detail.runtime);
    const capabilities = externalAgentCapabilities(kind);
    if (method === "externalAgents.controlCodexTurn") {
      const { turnId, action } = value;
      if (
        kind !== "codex" ||
        typeof turnId !== "string" ||
        !codexId.test(turnId) ||
        (action !== "stop" && action !== "steer")
      )
        return invalid("请选择 Codex 会话的当前轮次。");
      const message =
        action === "steer" ? messageText(value.message) : undefined;
      const session = await this.session(link);
      await this.codex.controlTurn(link.detail.project, session.id, turnId, {
        message,
      });
      return { accepted: true };
    }
    if (method === "externalAgents.answer") {
      const pending =
        typeof value.questionId === "string"
          ? this.questions.get(value.questionId)
          : undefined;
      if (!pending || pending.linkId !== link.detail.id)
        return invalid("该问题已结束，或属于其他会话。");
      pending.answer(validateAnswers(value.answers, pending.detail));
      return { accepted: true };
    }
    if (method === "externalAgents.approvalDetails") {
      const pending =
        typeof value.approvalId === "string"
          ? this.approvals.get(value.approvalId)
          : undefined;
      if (!pending || pending.linkId !== link.detail.id)
        return invalid("该审批已结束，或属于其他会话。");
      if (!pending.fullDetails) return invalid("该审批没有截断的详情。");
      pending.detailsFetched = true;
      return {
        command: pending.fullDetails.command ?? pending.detail.command,
        change: pending.fullDetails.change ?? pending.detail.change,
      } satisfies ExternalApprovalDetails;
    }
    if (method === "externalAgents.decide") {
      const id = value.approvalId;
      const decision = value.decision;
      if (kind === "codex") {
        const pending =
          typeof id === "string"
            ? this.codexWatches
                .get(link.detail.id)
                ?.observation.approvals.get(id)
            : undefined;
        if (!pending) return invalid("该审批已结束，或属于其他会话。");
        if (
          decision !== "deny" &&
          (decision !== "approve" || !pending.detail.canApprove)
        )
          return invalid("请选择该请求支持的审批操作。");
        await pending.decide(decision).catch(() => {
          throw new ToolRuntimeError(
            "CODEX_APPROVAL_UNCONFIRMED",
            "Codex 未确认审批结果，请打开原生会话核对。"
          );
        });
        return { accepted: true };
      }
      const pending =
        typeof id === "string" ? this.approvals.get(id) : undefined;
      if (!pending || pending.linkId !== link.detail.id)
        return invalid("该审批已结束，或属于其他会话。");
      if (
        decision !== "deny" &&
        (decision !== "approve" || !pending.detail.canApprove)
      )
        return invalid("请选择该请求支持的审批操作。");
      if (
        decision === "approve" &&
        pending.fullDetails &&
        !pending.detailsFetched
      )
        return invalid("请先查看完整请求，再允许执行。");
      this.approvals.delete(pending.detail.id);
      pending.decide(decision);
      return { accepted: true };
    }
    if (method === "externalAgents.permission") {
      const permission = await this.permission(value.permission);
      if (permission && capabilities.nextMessage === "terminal")
        return invalid("原生后台会话通过 Claude Code 终端收发消息。");
      link.permission = permission;
      link.detail.sourceSessionId = permission?.sourceSessionId;
      link.detail.dispatchAgentId = permission?.agentId;
      db.prepare("UPDATE external_links SET body=? WHERE id=?").run(
        JSON.stringify(link),
        link.detail.id
      );
      return link.detail;
    }
    if (method === "externalAgents.send") {
      identity(value.operationId);
      const afterStopping = value.afterStopping;
      if (
        afterStopping !== undefined &&
        (typeof afterStopping !== "string" || !codexId.test(afterStopping))
      )
        return invalid("请选择要中断的轮次。");
      return this.send(
        link,
        `user-${value.operationId}`,
        value.message,
        undefined,
        undefined,
        afterStopping
      );
    }
    if (method === "externalAgents.editQueued") {
      identity(value.taskId);
      const task = this.taskRow(db, String(value.taskId));
      if (
        !task ||
        task.linkId !== link.detail.id ||
        task.receipt.origin !== "workbench" ||
        !canChangeExternalQueue(link.detail.runtime, task.receipt)
      )
        return invalid("这条消息已开始发送或无法编辑，请刷新会话状态。");
      const message = messageText(value.message);
      if (!task.managed) return this.changeCodexQueue(db, link, task, message);
      task.receipt.message = message;
      this.saveTask(db, task);
      return task.receipt;
    }
    if (method === "externalAgents.stop") {
      if (capabilities.stop === "session" && value.taskId === undefined)
        return {
          status: await this.claude.stop(
            link.detail.project,
            link.detail.session.id
          ),
        };
      if (typeof value.taskId !== "string" || !codexId.test(value.taskId))
        return invalid("请选择要停止的任务。");
      return {
        status: await this.stopTask(
          db,
          link,
          value.taskId,
          value.queuedOnly === true ? "withdraw" : undefined
        ),
      };
    }
    if (
      value.after !== undefined &&
      (!Number.isSafeInteger(value.after) || Number(value.after) < link.start)
    )
      return invalid("会话记录位置已变化，请刷新工作台。");
    const after = Number(value.after ?? link.start);
    const tasks = db
      .prepare(
        "SELECT body FROM external_tasks WHERE link_id=? ORDER BY waiting DESC, created_at DESC,rowid DESC LIMIT 50"
      )
      .all(link.detail.id)
      .map((row) => JSON.parse(String(row.body)) as Task);
    if (
      typeof value.taskId === "string" &&
      codexId.test(value.taskId) &&
      !tasks.some((task) => task.receipt.taskId === value.taskId)
    ) {
      const focused = this.taskRow(db, value.taskId);
      if (focused?.linkId === link.detail.id) tasks.push(focused);
    }
    const localQueue = capabilities.nextMessage === "local-queue";
    const positions = new Map<string, number>();
    if (localQueue && tasks.some((task) => task.receipt.status === "queued")) {
      const rows = db
        .prepare(
          `SELECT id FROM external_tasks
         WHERE link_id=? AND waiting=1 AND json_extract(body,'$.receipt.status')='queued'
         ORDER BY created_at,rowid`
        )
        .all(link.detail.id);
      rows.forEach((row, index) => positions.set(String(row.id), index + 1));
    }
    const receipts = tasks.map((task) => ({
      ...task.receipt,
      status: this.receiptStatus(task),
      queuePosition: positions.get(task.receipt.taskId),
      sourceNodeId: task.source?.dispatchNodeId,
      resultDelivery: task.delivery,
    }));
    if (localQueue) {
      const events = db
        .prepare(
          "SELECT position,body FROM external_events WHERE link_id=? AND position>? ORDER BY position LIMIT 60"
        )
        .all(link.detail.id, after)
        .map((row) => ({
          ...(JSON.parse(String(row.body)) as Omit<
            ExternalAgentEvent,
            "position"
          >),
          position: Number(row.position),
        }));
      const run = this.managedRuns.get(link.detail.id);
      return {
        events,
        next: events[events.length - 1]?.position ?? after,
        receipts,
        terminalResumeCommand:
          kind === "agy-acp" &&
          link.acpSessionId &&
          codexId.test(link.acpSessionId) &&
          !run &&
          receipts.every((receipt) => terminal.includes(receipt.status))
            ? `agy --no-server --resume ${link.acpSessionId}`
            : undefined,
        approvals: [...this.approvals.values()]
          .filter((entry) => entry.linkId === link.detail.id)
          .map((entry) => entry.detail),
        questions: [...this.questions.values()]
          .filter((entry) => entry.linkId === link.detail.id)
          .map((entry) => entry.detail),
        preview: run?.preview
          ? { taskId: run.taskId, text: run.preview }
          : undefined,
      };
    }
    if (kind === "claude-background") {
      const { project, session } = link.detail;
      const native = await this.claude
        .background(project, session.id)
        .catch(() => undefined);
      try {
        const page = await this.claude.read(project, session.id, after);
        return { ...page, receipts, nativeState: native?.state ?? "unknown" };
      } catch (error) {
        const awaitingTranscript =
          !after &&
          native?.state === "working" &&
          (error as NodeJS.ErrnoException).code === "ENOENT";
        return {
          events: [],
          next: after,
          receipts,
          nativeState: native?.state ?? "unknown",
          observationError: awaitingTranscript
            ? undefined
            : "暂时无法读取 Claude Code 后台记录，请在终端核对。",
        };
      }
    }
    try {
      const page = await this.codex.read(await this.session(link), after);
      const codexControlAvailable = await this.codex.hasControlSocket();
      if (value.watchApprovals === true && codexControlAvailable)
        this.watchCodexSession(link);
      const live = this.codexWatches.get(link.detail.id)?.observation;
      const selected = page.events.slice(0, 60);
      const events: ExternalAgentEvent[] = selected.map(
        ({ outcome, ...event }) => {
          if (event.kind !== "user")
            return { ...event, text: (outcome || event.text).slice(0, 18_000) };
          const taskId = event.text.match(markerPattern)?.[1];
          const task = taskId ? this.taskRow(db, taskId) : undefined;
          const match = task?.linkId === link.detail.id ? task : undefined;
          const message = match && dispatchedMessage(match, event.text);
          return match && message !== undefined
            ? {
                ...event,
                text: message,
                origin: match.receipt.origin,
                taskId: match.receipt.taskId,
              }
            : {
                ...event,
                text: event.text.replace(markerPattern, "").slice(0, 18_000),
                origin: "unknown",
              };
        }
      );
      return {
        events,
        next:
          selected.length < page.events.length
            ? selected[selected.length - 1].position
            : page.next,
        receipts,
        codexControlAvailable,
        codexActiveTurnId: codexControlAvailable
          ? live?.activeTurnId
          : undefined,
        preview:
          codexControlAvailable && live?.preview
            ? { text: live.preview.text }
            : undefined,
        approvals: [...(live?.approvals.values() ?? [])].map((request) => ({
          ...request.detail,
          taskId: receipts.find((receipt) => receipt.turnId === request.turnId)
            ?.taskId,
        })),
      };
    } catch (error) {
      return {
        events: [],
        next: after,
        receipts,
        observationError: errorMessage(error),
      };
    }
  }

  async shutdown() {
    this.closed = true;
    clearInterval(this.watchTimer);
    const managed = [...this.managedRuns.values()];
    for (const run of managed) run.controller.abort();
    const codex = [...this.codexWatches.values()];
    for (const observer of codex) observer.controller.abort();
    await Promise.allSettled([
      this.watching,
      ...this.sends,
      ...this.queueChanges.values(),
      ...managed.map((run) => run.done),
      ...codex.map((observer) => observer.done),
    ]);
    (await this.db?.catch(() => undefined))?.close(true);
  }
}
