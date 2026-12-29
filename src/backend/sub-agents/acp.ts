// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { access, readFile, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import {
  delimiter,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
} from "node:path";
import { StringDecoder } from "node:string_decoder";
import type { Writable } from "node:stream";
import { runCapturedProcess } from "../../background-runtime/host/process-runner";
import type {
  ExternalAgentAnswers,
  ExternalAgentQuestion,
  ExternalAgentQuestionField,
  ExternalAgentSession,
} from "../../shared/runtime/external-agents";
import { ToolRuntimeError } from "../tools/types";

type Fields = Record<string, unknown>;
type Send = (message: Fields) => void;
type Request = (method: string, params: Fields) => Promise<Fields>;
const fields = (value: unknown): Fields =>
  value && typeof value === "object" ? (value as Fields) : {};
const string = (value: unknown) => (typeof value === "string" ? value : "");
const refused = () =>
  new ToolRuntimeError(
    "ACP_UNAVAILABLE",
    "无法完成 ACP 请求，请检查适配器安装、登录或原生权限设置。"
  );

type AcpProvider = "claude" | "antigravity" | "dsh";
const acpLaunch: Record<
  AcpProvider,
  {
    program: string;
    args: string[];
    env: Record<string, string>;
    missing: string;
  }
> = {
  claude: {
    program: "claude-agent-acp",
    args: [],
    env: { CLAUDE_AGENT_ACP_PROTOCOL: "v1" },
    missing:
      "找不到 Claude ACP。请安装 claude-agent-acp，并让 AIO Hub 能从 PATH 找到该程序。",
  },
  antigravity: {
    program: "agy",
    args: ["acp", "--stdio"],
    env: {},
    missing:
      "找不到 Antigravity CLI。请安装 agy，并让 AIO Hub 能从 PATH 找到该程序。",
  },
  dsh: {
    program: "dsh",
    args: ["--profile", "acp"],
    env: {},
    missing:
      "找不到 DeepSeek Harness CLI（dsh）。请安装 @deepseek-ai/dsh，并让 AIO Hub 能从 PATH 找到该程序。",
  },
};

const PERMISSION_PREVIEW_LIMIT = 8000;

export interface AcpPermission {
  title: string;
  kind: string;
  paths: string[];
  completePaths: boolean;
  command?: string;
  change?: string;
  completeDetails: boolean;
  fullDetails?: { command?: string; change?: string };
  approve?: string;
  deny?: string;
}

interface AcpToolCall {
  title: string;
  settled: boolean;
  rawInput?: unknown;
}

interface Prompt {
  project: string;
  sessionId?: string;
  message: string;
  signal: AbortSignal;
  onSession: (id: string) => void;
  onReady: () => void;
  onText: (text: string) => void;
  onActivity: (kind: "tool" | "files" | "plan", text: string) => void;
  decide: (
    request: AcpPermission,
    signal: AbortSignal
  ) => Promise<string | undefined>;
  ask: (
    request: Pick<ExternalAgentQuestion, "title" | "fields">,
    signal: AbortSignal
  ) => Promise<ExternalAgentAnswers | undefined>;
}

const fileExists = (path: string) =>
  access(path).then(
    () => true,
    () => false
  );

async function findNodeExecutable(preferredRoot?: string) {
  const names = process.platform === "win32" ? ["node.exe", "node"] : ["node"];
  const programFiles = process.env.ProgramFiles;
  const programFilesX86 = process.env["ProgramFiles(x86)"];
  const roots = [
    preferredRoot,
    programFiles && join(programFiles, "nodejs"),
    programFilesX86 && join(programFilesX86, "nodejs"),
    ...(process.env.PATH ?? "").split(delimiter),
  ];
  for (const root of roots) {
    if (!root || !isAbsolute(root)) continue;
    for (const name of names) {
      const path = join(root, name);
      if (await fileExists(path)) return path;
    }
  }
}

async function dshShim(executable: string) {
  const root = dirname(executable);
  const packageRoots = [
    join(root, "node_modules", "@deepseek-ai", "dsh"),
    join(root, "..", "@deepseek-ai", "dsh"),
    join(root, "..", "node_modules", "@deepseek-ai", "dsh"),
  ];
  for (const packageRoot of packageRoots) {
    try {
      const manifest = fields(
        JSON.parse(await readFile(join(packageRoot, "package.json"), "utf8"))
      );
      const bin =
        typeof manifest.bin === "string"
          ? manifest.bin
          : string(fields(manifest.bin).dsh);
      if (!bin) continue;
      const entry = resolve(packageRoot, bin);
      const rel = relative(packageRoot, entry);
      if (!rel || rel.startsWith("..") || isAbsolute(rel)) continue;
      if (!(await fileExists(entry))) continue;
      const node = await findNodeExecutable(root);
      if (node) return { node, entry };
    } catch {
      continue;
    }
  }
}

const invalidDshShim = (path: string) =>
  new ToolRuntimeError(
    "ACP_CLI_UNAVAILABLE",
    "找到 DSH 启动脚本（" +
      path +
      "），但无法解析可执行的 Node 入口。请重新安装 @deepseek-ai/dsh，并确认 Node 可从 PATH 找到。"
  );

function dshPermission(
  params: Fields,
  toolCalls: Map<string, AcpToolCall>,
  project: string
): AcpPermission {
  const call = fields(params.toolCall);
  const options = Array.isArray(params.options)
    ? params.options.map(fields)
    : [];
  const option = (kind: string) =>
    string(options.find((item) => item.kind === kind)?.optionId) || undefined;
  const id = string(call.toolCallId);
  const stored = toolCalls.get(id);
  const correlated = stored && !stored.settled ? stored : undefined;
  const input =
    correlated?.rawInput &&
    typeof correlated.rawInput === "object" &&
    !Array.isArray(correlated.rawInput)
      ? (correlated.rawInput as Fields)
      : undefined;
  const rawTitle = correlated?.title || string(call.title).trim();
  const title = rawTitle.slice(0, 240) || "外部工具请求";
  const base = {
    kind: "",
    title,
    paths: [] as string[],
    completePaths: false,
    completeDetails: false,
    approve: option("allow_once"),
    deny: option("reject_once"),
  };
  if (!input) return base;
  const toolName = correlated?.title.toLowerCase();
  const projectRoot = resolve(project);
  const resolvePath = (value: unknown) => {
    const path = string(value);
    if (!path || path.length > 4096) return "";
    const absolute = resolve(projectRoot, path);
    return absolute.length <= 4096 ? absolute : "";
  };
  let kind = "";
  let paths: string[] = [];
  let command: string | undefined;
  let change: string | undefined;
  let completePaths = false;
  let completeDetails = false;
  if (toolName === "bash" || toolName === "pwsh") {
    const raw = string(input.command);
    if (raw) {
      const workdir = string(input.workdir);
      const cwd = resolve(projectRoot, workdir);
      command = cwd !== projectRoot ? `工作目录：${cwd}\n命令：${raw}` : raw;
      const permissionMode = string(input.sandbox_permissions);
      if (permissionMode) command += `\n原生权限：${permissionMode}`;
      kind = "execute";
      completeDetails = command.length <= PERMISSION_PREVIEW_LIMIT;
    }
  } else if (toolName === "read" || toolName === "read_image") {
    kind = "read";
    const path = resolvePath(input.file_path);
    if (path) {
      paths = [path];
      completePaths = true;
      completeDetails = true;
    }
  } else if (toolName === "write" || toolName === "edit") {
    kind = "edit";
    const path = resolvePath(input.file_path);
    const content =
      toolName === "write"
        ? typeof input.content === "string"
          ? input.content
          : undefined
        : typeof input.old_string === "string" &&
            typeof input.new_string === "string"
          ? "原内容：\n" +
            input.old_string +
            "\n\n新内容：\n" +
            input.new_string
          : undefined;
    if (path && content !== undefined) {
      paths = [path];
      change = content;
      completePaths = true;
      completeDetails = content.length <= PERMISSION_PREVIEW_LIMIT;
    }
  } else if (toolName === "apply_patch") {
    kind = "edit";
    if (typeof input.input === "string") change = input.input;
  } else if (toolName === "glob" || toolName === "grep") {
    kind = "search";
    const path = resolvePath(input.path);
    if (path) {
      paths = [path];
      completePaths = true;
    }
  } else {
    return base;
  }
  const fullDetails: AcpPermission["fullDetails"] = {};
  if (command && command.length > PERMISSION_PREVIEW_LIMIT)
    fullDetails.command = command;
  if (change && change.length > PERMISSION_PREVIEW_LIMIT)
    fullDetails.change = change;
  return {
    kind,
    title,
    paths,
    completePaths,
    command: command?.slice(0, PERMISSION_PREVIEW_LIMIT) || undefined,
    change: change?.slice(0, PERMISSION_PREVIEW_LIMIT) || undefined,
    fullDetails:
      fullDetails.command || fullDetails.change ? fullDetails : undefined,
    completeDetails,
    approve: base.approve,
    deny: base.deny,
  };
}

function permission(
  params: Fields,
  provider: AcpProvider,
  toolCalls: Map<string, AcpToolCall>,
  project: string
): AcpPermission {
  if (provider === "dsh") return dshPermission(params, toolCalls, project);
  const call = fields(params.toolCall);
  const input = fields(call.rawInput);
  const options = Array.isArray(params.options)
    ? params.options.map(fields)
    : [];
  const option = (kind: string) =>
    string(options.find((item) => item.kind === kind)?.optionId) || undefined;
  const locations = Array.isArray(call.locations) ? call.locations : [];
  const paths = locations
    .slice(0, 16)
    .map((item) => string(fields(item).path))
    .filter((path) => !!path && path.length <= 4096);
  const command = string(
    provider === "antigravity"
      ? (input.CommandLine ?? input.command)
      : input.command
  );
  const content =
    provider === "antigravity"
      ? (input.Content ?? input.content)
      : input.content;
  const oldText = string(input.old_string);
  const newText = string(input.new_string);
  const change =
    typeof content === "string"
      ? content
      : typeof input.old_string === "string" &&
          typeof input.new_string === "string"
        ? `原内容：\n${oldText}\n\n新内容：\n${newText}`
        : "";
  return {
    kind: string(call.kind).slice(0, 80),
    title: string(call.title).slice(0, 240) || "外部工具请求",
    paths,
    completePaths: paths.length === locations.length,
    command: command.slice(0, 8000) || undefined,
    change: change.slice(0, 8000) || undefined,
    completeDetails: command.length <= 8000 && change.length <= 8000,
    approve: option("allow_once"),
    deny: option("reject_once"),
  };
}

function antigravityFailure(text: string) {
  const warning = text.trim();
  // AGY 1.6.1 reports these failures as assistant text with an end_turn response.
  if (
    /^⚠\s+You do not have a valid license of this product\.[^\r\n]*\(#3501\)$/.test(
      warning
    )
  )
    return new ToolRuntimeError(
      "ANTIGRAVITY_LICENSE_REQUIRED",
      "Antigravity 返回许可证错误 #3501，请检查 agy 登录账号和使用资格后重试。"
    );
  if (warning.startsWith("⚠ agent executor error:")) {
    if (warning.includes("API key not valid"))
      return new ToolRuntimeError(
        "ANTIGRAVITY_API_KEY_INVALID",
        "Gemini API 拒绝了当前 key。请检查启动 AIO Hub 时传入的 GEMINI_API_KEY。"
      );
    if (warning.includes("exceeded the output token limit"))
      return new ToolRuntimeError(
        "ANTIGRAVITY_OUTPUT_DISCARDED",
        "Antigravity 达到输出 token 上限，重试后放弃了本轮。可以缩小任务后继续。"
      );
    return new ToolRuntimeError(
      "ANTIGRAVITY_EXECUTION_FAILED",
      "Antigravity 执行失败，请检查 agy 的模型配置和网络连接后重试。"
    );
  }
}

function elicitation(params: Fields) {
  const schema = fields(params.requestedSchema);
  if (params.mode !== "form" || schema.type !== "object") return;
  const requested = Object.entries(fields(schema.properties));
  if (!requested.length) return;
  const required = Array.isArray(schema.required) ? schema.required : [];
  const questionFields: ExternalAgentQuestionField[] = [];
  for (const [id, value] of requested) {
    const field = fields(value);
    const multiple = field.type === "array";
    if ((!multiple && field.type !== "string") || field.format) return;
    const choices = multiple ? fields(field.items).anyOf : field.oneOf;
    if (choices !== undefined && !Array.isArray(choices)) return;
    const options = Array.isArray(choices)
      ? choices.map((choice) => ({
          value: string(fields(choice).const),
          label: string(fields(choice).title),
        }))
      : undefined;
    if (
      (multiple && !options?.length) ||
      options?.some((item) => !item.value || !item.label)
    )
      return;
    questionFields.push({
      id,
      label: string(field.title) || id,
      description: string(field.description) || undefined,
      required: required.includes(id),
      multiple,
      options,
    });
  }
  return {
    title: string(params.message) || "智能体有问题需要确认",
    fields: questionFields,
  };
}

/** ACP v1 over owned stdio. Each AIO turn owns one transport and one native session. */
export class AcpAgent {
  constructor(private provider: AcpProvider) {}

  async executable() {
    const { program, missing } = acpLaunch[this.provider];
    const roots = [
      join(homedir(), ".local", "bin"),
      join(homedir(), ".bun", "bin"),
      process.env.APPDATA && join(process.env.APPDATA, "npm"),
      ...(process.env.PATH ?? "").split(delimiter),
    ];
    const names =
      process.platform === "win32"
        ? this.provider === "dsh"
          ? [`${program}.exe`, `${program}.cmd`, `${program}.bat`]
          : [`${program}.exe`]
        : [program];
    let invalid: string | undefined;
    for (const root of roots) {
      if (!root || !isAbsolute(root)) continue;
      for (const name of names) {
        const path = join(root, name);
        if (!(await fileExists(path))) continue;
        if (process.platform === "win32" && /\.(?:cmd|bat)$/i.test(name)) {
          if (await dshShim(path)) return path;
          invalid ??= path;
          continue;
        }
        return path;
      }
    }
    if (invalid) throw invalidDshShim(invalid);
    throw new ToolRuntimeError("ACP_CLI_UNAVAILABLE", missing);
  }

  private async launch() {
    const executable = await this.executable();
    const { args, env } = acpLaunch[this.provider];
    if (this.provider !== "dsh") return { executable, args, env };
    if (/\.(?:cmd|bat)$/i.test(executable)) {
      const shim = await dshShim(executable);
      if (!shim) throw invalidDshShim(executable);
      return { executable: shim.node, args: [shim.entry, ...args], env };
    }
    return { executable, args, env };
  }

  private async connect<T>(
    project: string,
    timeoutMs: number,
    execute: (capabilities: Fields, request: Request, send: Send) => Promise<T>,
    signal?: AbortSignal,
    handleMessage?: (message: Fields, send: Send) => boolean
  ) {
    const { executable, args, env } = await this.launch();
    signal?.throwIfAborted();
    const pending = new Map<
      number,
      {
        resolve: (result: Fields) => void;
        reject: (error: unknown) => void;
      }
    >();
    let stream: Writable | undefined;
    let nextId = 0;
    let outcome: Promise<T> | undefined;
    const send: Send = (message) => {
      if (stream && !stream.destroyed && !stream.writableEnded)
        stream.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
    };
    const request: Request = (method, params) =>
      new Promise((resolve, reject) => {
        const id = ++nextId;
        pending.set(id, { resolve, reject });
        send({ id, method, params });
      });
    const start = async () => {
      const init = await request("initialize", {
        protocolVersion: 1,
        clientCapabilities:
          this.provider === "antigravity" && handleMessage
            ? { elicitation: { form: {} } }
            : {},
        clientInfo: { name: "aio-hub", version: "1.0" },
      });
      if (init.protocolVersion !== 1) throw refused();
      return execute(fields(init.agentCapabilities), request, send);
    };
    const receive = (line: string) => {
      if (!line.trim()) return;
      const message = fields(JSON.parse(line));
      if (message.jsonrpc !== "2.0") throw refused();
      if (handleMessage?.(message, send)) return;
      const { id, method } = message;
      if (method && (typeof id === "number" || typeof id === "string")) {
        send({
          id,
          error: { code: -32601, message: "Unsupported ACP client method" },
        });
      } else if (typeof id === "number") {
        const waiter = pending.get(id);
        if (!waiter) return;
        pending.delete(id);
        if (message.error) waiter.reject(refused());
        else waiter.resolve(fields(message.result));
      }
    };
    let lines = "";
    const decoder = new StringDecoder("utf8");
    try {
      const output = await runCapturedProcess(executable, args, {
        cwd: project,
        env,
        signal,
        ownedProcessTree: true,
        maxOutputBytes: 16 * 1024 * 1024,
        timeoutMs,
        onStdin: (stdin) => {
          stream = stdin;
          outcome = start().finally(() => stdin.end());
          void outcome.catch(() => {});
        },
        onStdoutChunk: (chunk) => {
          lines += decoder.write(chunk);
          const complete = lines.split("\n");
          lines = complete.pop() ?? "";
          complete.forEach(receive);
        },
      });
      if (lines) receive(lines + decoder.end());
      if (output.exitCode !== 0 || pending.size || !outcome) throw refused();
      return await outcome;
    } finally {
      for (const waiter of pending.values()) waiter.reject(refused());
    }
  }

  async find(project: string, sessionId?: string) {
    return this.connect(project, 15_000, async (capabilities, request) => {
      if (!fields(capabilities.sessionCapabilities).list) return [];
      const cursors = new Set<string>();
      const sessions = new Map<string, ExternalAgentSession>();
      let cursor: string | undefined;
      do {
        const page = await request("session/list", { cwd: project, cursor });
        if (!Array.isArray(page.sessions)) throw refused();
        for (const value of page.sessions) {
          const { sessionId: id, title, cwd, updatedAt } = fields(value);
          if (
            typeof id !== "string" ||
            (sessionId && id !== sessionId) ||
            sessions.has(id)
          )
            continue;
          if (typeof cwd !== "string" || !isAbsolute(cwd)) continue;
          if (relative(project, cwd)) {
            const canonical = await realpath(cwd).catch(() => undefined);
            if (!canonical || relative(project, canonical)) continue;
          }
          sessions.set(id, {
            id,
            title: string(title).trim().slice(0, 240) || "Antigravity 会话",
            updatedAt: string(updatedAt),
          });
        }
        if (sessionId && sessions.size) break;
        cursor = string(page.nextCursor);
        if (!cursor || cursors.has(cursor)) break;
        cursors.add(cursor);
      } while (cursor);
      return [...sessions.values()];
    });
  }

  async prompt(input: Prompt) {
    input.signal.throwIfAborted();
    const transport = new AbortController();
    const toolCalls = new Map<string, AcpToolCall>();
    let lastPlan = "";
    const reportTool = (update: Fields) => {
      const id = string(update.toolCallId);
      const previous = toolCalls.get(id);
      if (previous?.settled) return;
      const title =
        string(update.title).trim().slice(0, 240) || previous?.title;
      if (!title) return;
      const { status } = update;
      const settled = status === "completed" || status === "failed";
      if (id)
        toolCalls.set(id, {
          title,
          settled,
          rawInput:
            this.provider === "dsh" && !settled
              ? update.rawInput !== undefined
                ? update.rawInput
                : previous?.rawInput
              : undefined,
        });
      if (!settled) {
        if (update.sessionUpdate === "tool_call" && !previous)
          input.onActivity("tool", title);
        return;
      }
      input.onActivity(
        "tool",
        `${status === "completed" ? "已完成" : "失败"} · ${title}`
      );

      if (status !== "completed" || !Array.isArray(update.content)) return;
      const paths = new Set<string>();
      for (const item of update.content) {
        const change = fields(item);
        const path = string(change.path);
        if (change.type === "diff" && path) paths.add(path);
      }
      if (paths.size)
        input.onActivity("files", [...paths].join("\n").slice(0, 4000));
    };
    const reportPlan = (entries: unknown[]) => {
      const plan = entries
        .flatMap((item) => {
          const step = fields(item);
          const text = string(step.content).trim();
          if (!text) return [];
          if (step.status === "completed") return [`已完成 · ${text}`];
          if (step.status === "in_progress") return [`进行中 · ${text}`];
          return [`待执行 · ${text}`];
        })
        .join("\n")
        .slice(0, 4000);
      if (!plan || plan === lastPlan) return;
      lastPlan = plan;
      input.onActivity("plan", plan);
    };
    const clientRequests = new Map<string | number, AbortController>();
    const seenPermissionRequests = new Set<string | number>();
    let sessionId = input.sessionId;
    let active = false;
    let answer = "";
    let agentError: ToolRuntimeError | undefined;
    let notify: Send | undefined;
    let cancelTimer: ReturnType<typeof setTimeout> | undefined;
    const cancel = () => {
      if (!active || !sessionId) {
        transport.abort();
        return;
      }
      notify?.({ method: "session/cancel", params: { sessionId } });
      for (const controller of clientRequests.values()) controller.abort();
      cancelTimer = setTimeout(() => transport.abort(), 3000);
    };
    const execute = async (
      capabilities: Fields,
      request: Request,
      send: Send
    ) => {
      notify = send;
      input.signal.throwIfAborted();
      const params = { cwd: input.project, mcpServers: [] };
      if (sessionId) {
        if (fields(capabilities.sessionCapabilities).resume) {
          await request("session/resume", { ...params, sessionId });
        } else {
          if (!capabilities.loadSession) throw refused();
          await request("session/load", { ...params, sessionId });
        }
      } else {
        const opened = await request("session/new", params);
        sessionId = string(opened.sessionId);
        if (!sessionId || sessionId.length > 240) throw refused();
        input.onSession(sessionId);
      }
      input.signal.throwIfAborted();
      if (this.provider !== "dsh")
        await request("session/set_mode", { sessionId, modeId: "default" });
      input.signal.throwIfAborted();
      active = true;
      input.onReady();
      const result = await request("session/prompt", {
        sessionId,
        prompt: [{ type: "text", text: input.message }],
      });
      active = false;
      if (result.stopReason === "cancelled")
        throw new ToolRuntimeError("ACP_CANCELLED", "ACP 已停止本轮。");
      if (this.provider === "antigravity")
        agentError ??= antigravityFailure(answer);
      if (agentError) throw agentError;
      switch (result.stopReason) {
        case "end_turn":
          return answer;
        case "max_tokens":
          throw new ToolRuntimeError(
            "ACP_TOKEN_LIMIT",
            "本轮达到 token 上限。可以在同一会话中请下游继续。"
          );
        case "max_turn_requests":
          throw new ToolRuntimeError(
            "ACP_REQUEST_LIMIT",
            "本轮达到模型请求次数上限。可以在同一会话中分步继续。"
          );
        case "refusal":
          throw new ToolRuntimeError("ACP_REFUSED", "下游拒绝继续本轮。");
        default:
          throw refused();
      }
    };
    const handleMessage = (message: Fields, send: Send) => {
      const params = fields(message.params);
      const id = message.id;
      if (message.method === "$/cancel_request") {
        const key = params.requestId ?? params.id;
        if (typeof key === "number" || typeof key === "string")
          clientRequests.get(key)?.abort();
      } else if (
        this.provider === "antigravity" &&
        message.method === "elicitation/create" &&
        (typeof id === "number" || typeof id === "string")
      ) {
        if (!active || params.sessionId !== sessionId || input.signal.aborted) {
          send({ id, result: { action: "cancel" } });
          return true;
        }
        if (clientRequests.has(id)) return true;
        const question = elicitation(params);
        if (!question) {
          send({ id, result: { action: "decline" } });
          return true;
        }
        const controller = new AbortController();
        clientRequests.set(id, controller);
        void input
          .ask(question, controller.signal)
          .then(
            (content) =>
              send({
                id,
                result: controller.signal.aborted
                  ? { action: "cancel" }
                  : content
                    ? { action: "accept", content }
                    : { action: "decline" },
              }),
            () => send({ id, result: { action: "cancel" } })
          )
          .finally(() => clientRequests.delete(id));
      } else if (
        message.method === "session/request_permission" &&
        (typeof id === "number" || typeof id === "string")
      ) {
        if (this.provider === "dsh" && seenPermissionRequests.has(id))
          return true;
        if (
          !active ||
          params.sessionId !== sessionId ||
          input.signal.aborted ||
          clientRequests.has(id)
        ) {
          if (this.provider === "dsh") seenPermissionRequests.add(id);
          send({ id, result: { outcome: { outcome: "cancelled" } } });
          return true;
        }
        const controller = new AbortController();
        clientRequests.set(id, controller);
        if (this.provider === "dsh") seenPermissionRequests.add(id);
        const details = permission(
          params,
          this.provider,
          toolCalls,
          input.project
        );
        void input
          .decide(details, controller.signal)
          .then(
            (optionId) => {
              const selected =
                !controller.signal.aborted &&
                optionId &&
                (optionId === details.approve || optionId === details.deny);
              send({
                id,
                result: {
                  outcome: selected
                    ? { outcome: "selected", optionId }
                    : { outcome: "cancelled" },
                },
              });
            },
            () => send({ id, result: { outcome: { outcome: "cancelled" } } })
          )
          .finally(() => clientRequests.delete(id));
      } else if (
        message.method === "session/update" &&
        active &&
        params.sessionId === sessionId
      ) {
        const update = fields(params.update);
        const content = fields(update.content);
        if (
          update.sessionUpdate === "agent_message_chunk" &&
          content.type === "text"
        ) {
          const text = string(content.text);
          if (this.provider === "antigravity")
            agentError ??= antigravityFailure(text);
          if (!agentError) {
            answer = (answer + text).slice(0, 24_000);
            input.onText(answer);
          }
        } else if (
          update.sessionUpdate === "tool_call" ||
          update.sessionUpdate === "tool_call_update"
        ) {
          reportTool(update);
        } else if (
          update.sessionUpdate === "plan" &&
          Array.isArray(update.entries)
        ) {
          reportPlan(update.entries);
        }
      } else return false;
      return true;
    };
    input.signal.addEventListener("abort", cancel, { once: true });
    try {
      return await this.connect(
        input.project,
        10 * 60_000,
        execute,
        transport.signal,
        handleMessage
      );
    } finally {
      clearTimeout(cancelTimer);
      input.signal.removeEventListener("abort", cancel);
      for (const controller of clientRequests.values()) controller.abort();
    }
  }
}
