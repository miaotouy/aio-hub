// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { access, open, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join, resolve } from "node:path";
import { StringDecoder } from "node:string_decoder";
import {
  ProcessExecutionError,
  runCapturedProcess,
  type CapturedProcess,
} from "../../background-runtime/host/process-runner";
import type {
  ExternalAgentEvent,
  ExternalAgentSession,
  ExternalNativeState,
} from "../../shared/runtime/external-agents";
import { ToolRuntimeError } from "../tools/types";
import { codexId } from "./codex-desktop";
import { readTranscriptPage, transcriptEnd } from "./native-transcript";

const fields = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" ? (value as Record<string, unknown>) : {};
const string = (value: unknown) => (typeof value === "string" ? value : "");
const pathKey = (path: string) =>
  process.platform === "win32" ? resolve(path).toLowerCase() : resolve(path);
const unavailable = (message: string) =>
  new ToolRuntimeError("CLAUDE_UNAVAILABLE", message);
const nativeUnavailable = () =>
  unavailable("暂时无法读取该 Claude Code 后台会话，请在终端核对。");

interface BackgroundSession extends ExternalAgentSession {
  nativeId: string;
  state: ExternalNativeState;
}

export class ClaudeCode {
  constructor(
    private home = process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"),
    private run = runCapturedProcess as CapturedProcess
  ) {}

  async executable() {
    if (process.platform !== "win32") return "claude";
    const roots = [
      join(homedir(), ".local", "bin"),
      process.env.APPDATA && join(process.env.APPDATA, "npm"),
      ...(process.env.PATH ?? "").split(delimiter),
    ];
    for (const root of roots) {
      if (!root || !isAbsolute(root)) continue;
      for (const path of [
        join(root, "claude.exe"),
        join(
          root,
          "node_modules",
          "@anthropic-ai",
          "claude-code",
          "bin",
          "claude.exe"
        ),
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
    throw unavailable("找不到 Claude Code，请安装 CLI 后重试。");
  }

  private options(project: string) {
    return {
      cwd: project,
      env: { CLAUDE_CONFIG_DIR: this.home },
      timeoutMs: 10_000,
      maxOutputBytes: 512 * 1024,
    };
  }

  async find(project: string, id?: string): Promise<BackgroundSession[]> {
    const program = await this.executable();
    try {
      const output = await this.run(
        program,
        ["agents", "--json", "--all", "--cwd", project],
        this.options(project)
      );
      if (output.exitCode !== 0) throw nativeUnavailable();
      const rows: unknown = JSON.parse(output.stdout);
      if (!Array.isArray(rows)) throw nativeUnavailable();
      return rows.flatMap((row) => {
        const item = fields(row);
        const uuid = string(item.sessionId);
        const nativeId = string(item.id);
        const cwd = string(item.cwd);
        if (
          item.kind !== "background" ||
          !codexId.test(uuid) ||
          !/^[a-f0-9]{8}$/i.test(nativeId) ||
          (id && id !== uuid && id !== nativeId) ||
          !isAbsolute(cwd) ||
          pathKey(cwd) !== pathKey(project)
        )
          return [];
        const startedAt = new Date(Number(item.startedAt));
        const state = string(item.state);
        return [
          {
            id: uuid,
            nativeId,
            title: (string(item.name) || "Claude Code 会话").slice(0, 180),
            updatedAt: Number.isFinite(startedAt.getTime())
              ? startedAt.toISOString()
              : new Date(0).toISOString(),
            state:
              state === "working"
                ? "working"
                : state === "stopped"
                  ? "stopped"
                  : state === "done" || state === "idle"
                    ? "idle"
                    : state === "waiting"
                      ? "waiting"
                      : "unknown",
          } satisfies BackgroundSession,
        ];
      });
    } catch {
      throw nativeUnavailable();
    }
  }

  async background(project: string, id: string) {
    const matches = await this.find(project, id);
    if (matches.length !== 1) throw nativeUnavailable();
    return matches[0];
  }

  private async transcript(project: string, sessionId: string) {
    const directory = project.replace(/[^a-zA-Z0-9]/g, "-");
    const root = await realpath(join(this.home, "projects"));
    const expected = join(root, directory, `${sessionId}.jsonl`);
    const actual = await realpath(expected);
    if (pathKey(expected) !== pathKey(actual)) throw nativeUnavailable();
    return open(actual, "r");
  }

  async hasHistory(project: string, sessionId: string) {
    try {
      const file = await this.transcript(project, sessionId);
      await file.close();
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw error;
    }
  }

  async end(project: string, sessionId: string) {
    const file = await this.transcript(project, sessionId);
    try {
      return await transcriptEnd(file);
    } finally {
      await file.close();
    }
  }

  async read(project: string, sessionId: string, after: number) {
    const file = await this.transcript(project, sessionId);
    try {
      const { events, next } = await readTranscriptPage<ExternalAgentEvent>(
        file,
        after,
        (line, position) => {
          const item = fields(JSON.parse(line));
          if (item.sessionId !== sessionId || item.isSidechain || item.isMeta)
            return;
          const message = fields(item.message);
          if (
            (item.type !== "assistant" || message.role !== "assistant") &&
            (item.type !== "user" || message.role !== "user")
          )
            return;
          const content = message.content;
          const parts = Array.isArray(content) ? content.map(fields) : [];
          const text =
            string(content) ||
            parts
              .filter((part) => part.type === "text")
              .map((part) => string(part.text))
              .join("\n");
          const tools = parts
            .filter((part) => part.type === "tool_use")
            .map((part) => string(part.name))
            .filter(Boolean);
          const event = { position, at: string(item.timestamp) };
          if (text)
            return {
              ...event,
              kind: item.type === "user" ? "user" : "assistant",
              text: text.slice(0, 18_000),
              origin: item.type === "user" ? "native" : undefined,
            };
          if (tools.length && item.type === "assistant")
            return {
              ...event,
              kind: "tool",
              text: tools.join("、").slice(0, 240),
            };
        },
        60
      );
      return { events, next };
    } catch {
      throw nativeUnavailable();
    } finally {
      await file.close();
    }
  }

  async stop(project: string, sessionId: string) {
    const before = await this.background(project, sessionId);
    if (before.state !== "working" && before.state !== "waiting")
      return before.state;
    const output = await this.run(
      await this.executable(),
      ["stop", before.nativeId],
      this.options(project)
    );
    if (output.exitCode !== 0)
      throw unavailable("Claude Code 未确认停止，请在原生会话核对。");
    return (await this.background(project, sessionId)).state;
  }

  async prompt(input: {
    id: string;
    project: string;
    resume: boolean;
    message: string;
    signal: AbortSignal;
    onReady: () => void;
    onText: (text: string) => void;
  }) {
    const decoder = new StringDecoder("utf8");
    let buffer = "";
    let text = "";
    let ready = false;
    let result: Record<string, unknown> | undefined;
    const line = (value: string) => {
      if (!value.trim()) return;
      const event = fields(JSON.parse(value));
      if (event.session_id !== input.id) return;
      if (event.type === "system" && event.subtype === "init" && !ready) {
        ready = true;
        input.onReady();
      }
      if (!ready) return;
      if (event.type === "result") result = event;
      if (event.type !== "stream_event" || event.parent_tool_use_id) return;
      const part = fields(event.event);
      const delta = fields(part.delta);
      if (part.type === "content_block_delta" && delta.type === "text_delta") {
        text = (text + string(delta.text)).slice(0, 18_000);
        input.onText(text);
      }
    };
    const output = await this.run(
      await this.executable(),
      [
        "-p",
        "--verbose",
        "--output-format",
        "stream-json",
        "--include-partial-messages",
        "--safe-mode",
        "--strict-mcp-config",
        "--no-chrome",
        "--tools=",
        "--disable-slash-commands",
        input.resume ? "--resume" : "--session-id",
        input.id,
      ],
      {
        ...this.options(input.project),
        timeoutMs: 10 * 60_000,
        maxOutputBytes: 12 * 1024 * 1024,
        ownedProcessTree: true,
        signal: input.signal,
        input: input.message,
        onStdoutChunk: (chunk) => {
          buffer += decoder.write(chunk);
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";
          lines.forEach(line);
        },
      }
    ).catch((error) => {
      if (
        error instanceof ProcessExecutionError &&
        error.code === "PROCESS_CANCELLED" &&
        result?.subtype === "success" &&
        !result.is_error
      )
        return { exitCode: 0 };
      throw error;
    });
    line(buffer + decoder.end());
    if (
      output.exitCode !== 0 ||
      result?.subtype !== "success" ||
      result.is_error
    )
      throw unavailable(
        "Claude Code 本轮执行失败，请检查 CLI 登录和会话状态。"
      );
    return string(result.result).slice(0, 24_000);
  }
}
