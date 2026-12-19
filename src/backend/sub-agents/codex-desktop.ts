// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { execFile } from "node:child_process";
import { access, open, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { runCapturedProcess } from "../../background-runtime/host/process-runner";
import { openDatabase } from "../sqlite";
import { ToolRuntimeError } from "../tools/types";
import type {
  ExternalAgentEvent,
  ExternalAgentSession,
  ExternalApproval,
} from "../../shared/runtime/external-agents";
import {
  CodexControlError,
  type CodexControlRequest,
  withCodexControl,
} from "./codex-control";
import { readTranscriptPage, transcriptEnd } from "./native-transcript";

const exec = promisify(execFile);
export const codexId =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const observationError = () =>
  new ToolRuntimeError(
    "CODEX_OBSERVATION_UNAVAILABLE",
    "暂时无法读取 Codex 会话，请刷新或打开 Codex Desktop 查看。"
  );
const queueChanged = () =>
  new ToolRuntimeError(
    "CODEX_QUEUE_CHANGED",
    "Codex 队列中已找不到这条消息，请查看当前轮次。"
  );
const comparablePath = (path: string) =>
  process.platform === "win32"
    ? resolve(path)
        .replace(/^\\\\\?\\UNC\\/i, "\\\\")
        .replace(/^\\\\\?\\/, "")
        .toLowerCase()
    : resolve(path);

export interface CodexSession extends ExternalAgentSession {
  rollout: string;
}

export interface CodexEvent extends ExternalAgentEvent {
  outcome?: string;
}

export interface CodexApproval {
  detail: ExternalApproval;
  turnId: string;
  decide: (decision: "approve" | "deny") => Promise<void>;
}

export interface CodexSessionObservation {
  approvals: Map<string, CodexApproval>;
  /** Null when the shared App Server has confirmed there is no active turn. */
  activeTurnId?: string | null;
  preview?: { turnId: string; itemId: string; text: string };
}

type Fields = Record<string, unknown>;
const fields = (value: unknown): Fields =>
  value && typeof value === "object" ? (value as Fields) : {};
const string = (value: unknown) => (typeof value === "string" ? value : "");
const contentText = (value: unknown) =>
  Array.isArray(value)
    ? value
        .map((part) => string(fields(part).text))
        .filter(Boolean)
        .join("\n")
    : string(value);

async function controlThread(
  request: CodexControlRequest,
  sessionId: string,
  project: string
) {
  const read = await request("thread/read", { threadId: sessionId });
  const thread = fields(read.thread);
  const cwd = string(thread.cwd);
  if (
    thread.id === sessionId &&
    isAbsolute(cwd) &&
    comparablePath(cwd) === comparablePath(project)
  )
    return fields(thread.status).type;
}

async function latestTurn(
  request: CodexControlRequest,
  threadId: string,
  itemsView: "notLoaded" | "full" = "notLoaded"
) {
  const { data } = await request("thread/turns/list", {
    threadId,
    limit: 1,
    itemsView,
  });
  return fields(Array.isArray(data) ? data[0] : undefined);
}

/** The desktop log provides explicit turn IDs on visible items and terminal events. */
export function parseCodexEvent(
  line: string,
  position: number
): CodexEvent | undefined {
  const entry = fields(JSON.parse(line));
  if (entry.type !== "event_msg") return;
  const payload = fields(entry.payload);
  const turnId = string(payload.turn_id);
  if (!turnId) return;
  const event = { position, turnId, at: string(entry.timestamp) };
  switch (payload.type) {
    case "task_started":
      return { ...event, kind: "start", text: "开始执行" };
    case "turn_aborted":
      return { ...event, kind: "cancel", text: "本轮已停止" };
    case "task_complete":
      return payload.error
        ? {
            ...event,
            kind: "error",
            text: "本轮执行失败，请打开 Codex Desktop 查看原因。",
          }
        : {
            ...event,
            kind: "end",
            text: "本轮已结束",
            outcome: string(payload.last_agent_message),
          };
    case "item_completed": {
      const item = fields(payload.item);
      const text = contentText(item.content);
      switch (item.type) {
        case "UserMessage":
          return text ? { ...event, kind: "user", text } : undefined;
        case "AgentMessage":
          return text ? { ...event, kind: "assistant", text } : undefined;
        case "Plan":
          return {
            ...event,
            kind: "plan",
            text: text || string(item.text) || "更新了计划",
          };
        case "CommandExecution":
          return {
            ...event,
            kind: "tool",
            text: contentText(item.command) || "执行了命令",
          };
        case "McpToolCall":
          return {
            ...event,
            kind: "tool",
            text: string(item.tool) || "调用了工具",
          };
        case "FileChange": {
          const paths = Array.isArray(item.changes)
            ? item.changes
                .map((change) => string(fields(change).path))
                .filter(Boolean)
            : Object.keys(fields(item.changes));
          return {
            ...event,
            kind: "files",
            text: paths.join("\n") || "修改了文件",
          };
        }
      }
    }
  }
}

export class CodexDesktop {
  constructor(
    private home = process.env.CODEX_HOME || join(homedir(), ".codex")
  ) {}

  async find(
    project: string,
    id?: string,
    linkedRollout?: string
  ): Promise<CodexSession[]> {
    try {
      const db = await openDatabase(join(this.home, "state_5.sqlite"), {
        readonly: true,
      });
      try {
        const windows = process.platform === "win32";
        const where = id
          ? "id=?"
          : windows
            ? "replace(lower(cwd),char(92),'/') IN (?, ?)"
            : "cwd=?";
        const projectKey = comparablePath(project).replace(/\\/g, "/");
        const extendedProjectKey = projectKey.startsWith("//")
          ? `//?/unc/${projectKey.slice(2)}`
          : `//?/${projectKey}`;
        const args = id
          ? [id]
          : windows
            ? [projectKey, extendedProjectKey]
            : [project];
        const originFilter =
          id && linkedRollout ? "" : "AND originator='Codex Desktop'";
        return db
          .prepare(
            `SELECT id, title, name, cwd, rollout_path, updated_at FROM threads
           WHERE archived=0 ${originFilter} AND ${where}
           ORDER BY updated_at DESC LIMIT 100`
          )
          .all(...args)
          .flatMap((row) => {
            const uuid = string(row.id);
            if (
              !codexId.test(uuid) ||
              !isAbsolute(string(row.cwd)) ||
              comparablePath(string(row.cwd)) !== comparablePath(project)
            )
              return [];
            return [
              {
                id: uuid,
                title: (
                  string(row.name) ||
                  string(row.title) ||
                  "Codex 会话"
                ).slice(0, 180),
                updatedAt: new Date(
                  Number(row.updated_at) * 1000
                ).toISOString(),
                rollout: string(row.rollout_path),
              },
            ];
          });
      } finally {
        db.close(true);
      }
    } catch {
      throw observationError();
    }
  }

  async session(project: string, id: string, expectedRollout?: string) {
    const [session] = await this.find(project, id, expectedRollout);
    if (!session)
      throw new ToolRuntimeError(
        "CODEX_SESSION_MISSING",
        "该 Codex 会话已移走或归档，请重新选择。"
      );
    if (
      expectedRollout !== undefined &&
      comparablePath(session.rollout) !== comparablePath(expectedRollout)
    )
      throw new ToolRuntimeError(
        "CODEX_OBSERVATION_UNAVAILABLE",
        "Codex 的会话记录位置已变更，请打开原生会话查看。"
      );
    return session;
  }

  private async log(session: CodexSession) {
    try {
      const [root, path] = await Promise.all([
        realpath(join(this.home, "sessions")),
        realpath(session.rollout),
      ]);
      const rel = relative(root, path);
      if (
        !rel ||
        rel === ".." ||
        rel.startsWith(`..${sep}`) ||
        isAbsolute(rel) ||
        !path.endsWith(`-${session.id}.jsonl`)
      )
        throw observationError();
      return await open(path, "r");
    } catch {
      throw observationError();
    }
  }

  async end(session: CodexSession) {
    const file = await this.log(session);
    try {
      return await transcriptEnd(file);
    } finally {
      await file.close();
    }
  }

  async read(session: CodexSession, after: number) {
    const file = await this.log(session);
    try {
      return await readTranscriptPage(file, after, parseCodexEvent);
    } catch {
      throw observationError();
    } finally {
      await file.close();
    }
  }

  private async executable() {
    if (process.platform !== "win32") return "codex";
    const target =
      process.arch === "arm64" ? ["arm64", "aarch64"] : ["x64", "x86_64"];
    const roots = [
      process.env.APPDATA && join(process.env.APPDATA, "npm"),
      ...(process.env.PATH ?? "").split(";"),
    ];
    for (const root of roots) {
      if (!root || !isAbsolute(root)) continue;
      const pkg = `codex-win32-${target[0]}`;
      const bin = join(
        "vendor",
        `${target[1]}-pc-windows-msvc`,
        "bin",
        "codex.exe"
      );
      for (const path of [
        join(
          root,
          "node_modules",
          "@openai",
          "codex",
          "node_modules",
          "@openai",
          pkg,
          bin
        ),
        join(root, "node_modules", "@openai", pkg, bin),
        join(root, "codex.exe"),
      ]) {
        if (
          await access(path).then(
            () => true,
            () => false
          )
        )
          return path;
      }
    }
    throw new ToolRuntimeError(
      "CODEX_CLI_UNAVAILABLE",
      "找不到 Codex CLI，请安装支持 queue 命令的版本后重试。"
    );
  }

  async queue(sessionId: string, project: string, message: string) {
    const program = await this.executable();
    const socket = await this.controlSocket(program, project);
    try {
      const { stdout, stderr } = await exec(
        program,
        [
          "queue",
          "--thread",
          sessionId,
          `--message=${message}`,
          ...(socket ? ["--remote", `unix://${socket}`] : ["--resume"]),
        ],
        {
          cwd: project,
          env: { ...process.env, CODEX_HOME: this.home },
          windowsHide: true,
          timeout: 12_000,
          maxBuffer: 64 * 1024,
        }
      );
      const queueItemId = stdout
        .match(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi)
        ?.find((id) => id !== sessionId);
      let needsNativeOpen = /resume|daemon|wake/i.test(stderr);
      if (socket && queueItemId) {
        needsNativeOpen = !(await this.startQueued(
          program,
          socket,
          project,
          sessionId
        ));
      }
      return { queueItemId, needsNativeOpen };
    } catch (error) {
      if (fields(error).code === "ENOENT")
        throw new ToolRuntimeError(
          "CODEX_CLI_UNAVAILABLE",
          "找不到 Codex CLI，请检查安装位置及项目目录。"
        );
      throw new ToolRuntimeError(
        "CODEX_QUEUE_UNCERTAIN",
        "Codex 未确认入队，请打开原生会话核对这条消息。"
      );
    }
  }

  private get socketPath() {
    return resolve(this.home, "app-server-control", "app-server-control.sock");
  }

  async hasControlSocket() {
    return access(this.socketPath).then(
      () => true,
      () => false
    );
  }

  async canCreate(project: string) {
    if (!(await this.hasControlSocket())) return false;
    const program = await this.executable().catch(() => undefined);
    return !!program && !!(await this.controlSocket(program, project));
  }

  async watchSession(
    project: string,
    threadId: string,
    signal: AbortSignal,
    observation: CodexSessionObservation
  ) {
    const { approvals } = observation;
    const program = await this.executable();
    const socket = await this.controlSocket(program, project);
    if (!socket || signal.aborted) return;
    const requests = new Map<
      string | number,
      { id: string; confirmed?: () => void }
    >();
    let subscribed = false;
    let receivedTurnUpdate = false;
    try {
      await withCodexControl(
        program,
        socket,
        { cwd: project, home: this.home },
        async (request, peer) => {
          while (!signal.aborted) {
            const status = await controlThread(request, threadId, project);
            if (status === undefined) return;
            if (status === "active" || status === "idle") {
              // Resume an already-loaded thread to subscribe and replay pending requests.
              subscribed = true;
              await request("thread/resume", { threadId, excludeTurns: true });
              const turn = await latestTurn(request, threadId).catch(
                () => undefined
              );
              if (turn && !receivedTurnUpdate) {
                const id = string(turn.id);
                observation.activeTurnId =
                  turn.status === "inProgress" && codexId.test(id) ? id : null;
              }
              await peer.closed;
              return;
            }
            await delay(1_200, undefined, { signal });
          }
        },
        {
          signal,
          receive: (message, peer) => {
            const params = fields(message.params);
            if (!subscribed || params.threadId !== threadId) return;
            const rawId = message.id;
            if (message.method === "turn/started") {
              const id = string(fields(params.turn).id);
              if (codexId.test(id)) {
                receivedTurnUpdate = true;
                observation.activeTurnId = id;
                if (observation.preview?.turnId !== id)
                  delete observation.preview;
              }
              return;
            }
            if (message.method === "item/agentMessage/delta") {
              const turnId = string(params.turnId);
              const itemId = string(params.itemId);
              const delta = string(params.delta);
              if (
                !codexId.test(turnId) ||
                !itemId ||
                !delta ||
                (observation.activeTurnId !== undefined &&
                  observation.activeTurnId !== turnId)
              )
                return;
              receivedTurnUpdate = true;
              observation.activeTurnId = turnId;
              const previous = observation.preview;
              observation.preview = {
                turnId,
                itemId,
                text: (
                  (previous?.turnId === turnId && previous.itemId === itemId
                    ? previous.text
                    : "") + delta
                ).slice(0, 18_000),
              };
              return;
            }
            if (
              message.method === "item/completed" &&
              observation.preview?.turnId === params.turnId &&
              observation.preview?.itemId === fields(params.item).id
            ) {
              delete observation.preview;
              return;
            }
            if (message.method === "serverRequest/resolved") {
              const resolved = requests.get(
                params.requestId as string | number
              );
              if (resolved) {
                approvals.delete(resolved.id);
                resolved.confirmed?.();
              }
              requests.delete(params.requestId as string | number);
              return;
            }
            if (message.method === "turn/completed") {
              const completed = fields(params.turn).id;
              receivedTurnUpdate = true;
              if (observation.preview?.turnId === completed)
                delete observation.preview;
              if (
                observation.activeTurnId === completed ||
                observation.activeTurnId === undefined
              )
                observation.activeTurnId = null;
              for (const [requestId, { id }] of requests) {
                if (approvals.get(id)?.turnId !== completed) continue;
                approvals.delete(id);
                requests.delete(requestId);
              }
              return;
            }
            if (
              message.method !== "item/commandExecution/requestApproval" ||
              (params.kind !== undefined && params.kind !== "command") ||
              params.networkApprovalContext ||
              !string(params.command) ||
              (typeof rawId !== "string" && typeof rawId !== "number") ||
              requests.has(rawId)
            )
              return;
            const choices = params.availableDecisions;
            const deny =
              !Array.isArray(choices) || choices.includes("decline")
                ? "decline"
                : choices.includes("cancel")
                  ? "cancel"
                  : undefined;
            if (!deny) return;
            const turnId = string(params.turnId);
            if (!codexId.test(turnId)) return;
            const id = crypto.randomUUID();
            const canApprove =
              !Array.isArray(choices) || choices.includes("accept");
            const request: { id: string; confirmed?: () => void } = { id };
            requests.set(rawId, request);
            approvals.set(id, {
              turnId,
              detail: {
                id,
                title: "Codex 请求执行命令",
                paths: string(params.cwd) ? [string(params.cwd)] : [],
                command: string(params.command),
                reviewReason: string(params.reason) || undefined,
                canApprove,
                denyLabel: deny === "cancel" ? "取消请求" : undefined,
              },
              decide: async (decision) => {
                if (request.confirmed || !approvals.has(id))
                  throw new Error("Codex approval is no longer actionable");
                const confirmed = new Promise<void>((resolve) => {
                  request.confirmed = resolve;
                });
                try {
                  await peer.reply(rawId, {
                    decision: decision === "approve" ? "accept" : deny,
                  });
                  const result = await Promise.race([
                    confirmed.then(() => true),
                    peer.closed.then(() => false),
                    delay(3_500, false, { ref: false }),
                  ]);
                  if (!result)
                    throw new Error("Codex approval was not confirmed");
                } finally {
                  request.confirmed = undefined;
                }
              },
            });
          },
        }
      );
    } finally {
      observation.activeTurnId = undefined;
      delete observation.preview;
      approvals.clear();
    }
  }

  async create(project: string, name: string): Promise<CodexSession> {
    const program = await this.executable();
    const socket = await this.controlSocket(program, project);
    if (!socket)
      throw new ToolRuntimeError(
        "CODEX_CONTROL_UNAVAILABLE",
        "暂时连不上 Codex 共享服务，请在 Codex Desktop 新建会话后再关联。"
      );
    try {
      return await withCodexControl(
        program,
        socket,
        { cwd: project, home: this.home },
        async (request) => {
          const started = await request("thread/start", {
            cwd: project,
            ephemeral: false,
          });
          const thread = fields(started.thread);
          const id = string(thread.id);
          const cwd = string(thread.cwd);
          const rollout = string(thread.path);
          if (
            !codexId.test(id) ||
            !isAbsolute(cwd) ||
            comparablePath(cwd) !== comparablePath(project) ||
            !isAbsolute(rollout)
          )
            throw observationError();
          // Naming the thread makes the owner persist its rollout before turn one.
          await request("thread/name/set", { threadId: id, name });
          return this.session(project, id, rollout);
        }
      );
    } catch {
      throw new ToolRuntimeError(
        "CODEX_CREATE_UNCONFIRMED",
        "Codex 未确认会话已保存，请重新加载项目核对会话。"
      );
    }
  }

  private async controlSocket(program: string, project: string) {
    const socket = this.socketPath;
    try {
      await access(socket);
      const { stdout } = await exec(
        program,
        ["app-server", "daemon", "version"],
        {
          cwd: project,
          env: { ...process.env, CODEX_HOME: this.home },
          windowsHide: true,
          timeout: 2_000,
          maxBuffer: 64 * 1024,
        }
      );
      const info = fields(JSON.parse(stdout));
      const reported = string(info.socketPath);
      if (
        info.status === "running" &&
        isAbsolute(reported) &&
        comparablePath(reported) === comparablePath(socket)
      )
        return socket;
    } catch {
      // A missing or stale socket still allows the ordinary local queue.
    }
  }

  private async startQueued(
    program: string,
    socket: string,
    project: string,
    sessionId: string
  ) {
    const params = { threadId: sessionId };
    try {
      return await withCodexControl(
        program,
        socket,
        { cwd: project, home: this.home },
        async (request) => {
          const status = await controlThread(request, sessionId, project);
          if (status === "active") return true;
          if (status === "notLoaded")
            await request("thread/resume", { ...params, excludeTurns: true });
          else if (status !== "idle") return false;
          // The owner may have already consumed the item during resume.
          const queued = await request("thread/queue/list", {
            ...params,
            limit: 1,
          });
          if (!Array.isArray(queued.data)) return false;
          if (!queued.data.length) return true;
          // Start the head of the existing queue, preserving native ordering.
          const started = await request("thread/queue/start", params);
          return Boolean(string(fields(started.turn).id));
        }
      );
    } catch (error) {
      return (
        error instanceof CodexControlError &&
        error.message === "thread already has an active or pending turn"
      );
    }
  }

  async controlTurn(
    project: string,
    sessionId: string,
    turnId: string,
    {
      message,
      waitForInterrupt = false,
      expectedInput,
    }: {
      message?: string;
      waitForInterrupt?: boolean;
      expectedInput?: string;
    } = {}
  ) {
    const program = await this.executable();
    const socket = await this.controlSocket(program, project);
    if (!socket)
      throw new ToolRuntimeError(
        "CODEX_CONTROL_UNAVAILABLE",
        "暂时连不上 Codex 会话，请在原生窗口操作。"
      );
    let resolveCompletion: ((status: string) => void) | undefined;
    const completion = waitForInterrupt
      ? new Promise<string>((resolve) => {
          resolveCompletion = resolve;
        })
      : undefined;
    let status: string | undefined;
    try {
      status = await withCodexControl(
        program,
        socket,
        { cwd: project, home: this.home },
        async (request, peer) => {
          if ((await controlThread(request, sessionId, project)) !== "active")
            return "changed";
          if (completion)
            await request("thread/resume", {
              threadId: sessionId,
              excludeTurns: true,
            });
          const turn = await latestTurn(
            request,
            sessionId,
            expectedInput === undefined ? "notLoaded" : "full"
          );
          if (turn.id !== turnId || turn.status !== "inProgress")
            return "changed";
          if (expectedInput !== undefined) {
            const users = Array.isArray(turn.items)
              ? turn.items
                  .map(fields)
                  .filter((item) => item.type === "userMessage")
              : [];
            const content = users[0]?.content;
            if (
              users.length !== 1 ||
              !Array.isArray(content) ||
              content.length !== 1 ||
              fields(content[0]).type !== "text" ||
              fields(content[0]).text !== expectedInput
            )
              return "changed";
          }
          if (message === undefined) {
            await request("turn/interrupt", { threadId: sessionId, turnId });
            return completion
              ? Promise.race([completion, peer.closed.then(() => undefined)])
              : "accepted";
          }
          const response = await request("turn/steer", {
            threadId: sessionId,
            expectedTurnId: turnId,
            input: [{ type: "text", text: message, text_elements: [] }],
          });
          return response.turnId === turnId ? "accepted" : "changed";
        },
        completion
          ? {
              signal: AbortSignal.timeout(8_000),
              receive(notification) {
                if (notification.method !== "turn/completed") return;
                const params = fields(notification.params);
                const turn = fields(params.turn);
                if (params.threadId === sessionId && turn.id === turnId)
                  resolveCompletion?.(string(turn.status));
              },
            }
          : undefined
      );
    } catch {
      throw new ToolRuntimeError(
        "CODEX_CONTROL_UNCERTAIN",
        "Codex 未确认本次操作，请在原生会话核对。"
      );
    }
    if (status === "accepted" || status === "interrupted") return;
    if (status !== "changed")
      throw new ToolRuntimeError(
        "EXTERNAL_STOP_UNCONFIRMED",
        status === "completed"
          ? "本轮已自行完成，请重新选择发送方式。"
          : "未收到停止确认，请检查本轮状态后再发送。"
      );
    throw new ToolRuntimeError(
      "EXTERNAL_TURN_CHANGED",
      "所选轮次已结束或状态已变化，请查看当前轮次。"
    );
  }

  async changeQueue(
    sessionId: string,
    project: string,
    queueItemId: string,
    message?: string
  ) {
    const executable = await this.executable();
    const editing = message !== undefined;
    const method = editing ? "thread/queue/update" : "thread/queue/delete";
    const unavailable = () =>
      new ToolRuntimeError(
        "CODEX_QUEUE_CONTROL_UNAVAILABLE",
        "无法在工作台更改 Codex 队列，请打开原生会话操作。"
      );
    const uncertain = () =>
      new ToolRuntimeError(
        "CODEX_QUEUE_CHANGE_UNCERTAIN",
        "Codex 未确认队列变更，请打开原生会话核对。"
      );
    const decoder = new StringDecoder("utf8");
    let buffer = "";
    let sent = false;
    let result: Fields | undefined;
    let rejection: ToolRuntimeError | undefined;
    let send: (frame: Fields) => void;
    let finish: () => void;
    const receive = (line: string) => {
      if (!line.trim()) return;
      const reply = fields(JSON.parse(line));
      if (reply.id === 1 && !sent) {
        if (!reply.result || reply.error) {
          rejection = unavailable();
          finish();
          return;
        }
        send({ method: "initialized" });
        sent = true;
        send({
          id: 2,
          method,
          params: {
            threadId: sessionId,
            queuedSubmissionId: queueItemId,
            ...(editing
              ? { input: [{ type: "text", text: message, text_elements: [] }] }
              : {}),
          },
        });
      } else if (reply.id === 2 && sent) {
        if (reply.error) {
          rejection = /^queued submission not found:/.test(
            string(fields(reply.error).message)
          )
            ? queueChanged()
            : unavailable();
        } else {
          result = fields(reply.result);
        }
        finish();
      }
    };
    try {
      await runCapturedProcess(executable, ["app-server", "--stdio"], {
        cwd: project,
        env: { CODEX_HOME: this.home },
        maxOutputBytes: 256 * 1024,
        ownedProcessTree: true,
        timeoutMs: 12_000,
        onStdin(stdin) {
          send = (frame) => stdin.write(JSON.stringify(frame) + "\n");
          finish = () => stdin.end();
          send({
            id: 1,
            method: "initialize",
            params: {
              clientInfo: { name: "aio_hub", version: "1.0" },
              capabilities: {
                experimentalApi: true,
                requestAttestation: false,
              },
            },
          });
        },
        onStdoutChunk(chunk) {
          const lines = (buffer + decoder.write(chunk)).split("\n");
          buffer = lines.pop() ?? "";
          lines.forEach(receive);
        },
      });
    } catch {
      if (!result && !rejection) throw sent ? uncertain() : unavailable();
    }
    if (rejection) throw rejection;
    if (!result) throw sent ? uncertain() : unavailable();
    if (!editing && result.deleted === false) throw queueChanged();
    if (editing) {
      const item = fields(result.queuedSubmission);
      if (item.id === queueItemId && contentText(item.input) === message)
        return;
    } else if (result.deleted === true) {
      return;
    }
    throw uncertain();
  }
}
