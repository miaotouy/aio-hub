// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import fs from "node:fs/promises";
import path from "node:path";
import { canonicalPath } from "../../background-runtime/host/application-files";
import { checkSessionWorkspace } from "../../background-runtime/host/file-security";
import {
  getToolWorkDirectory,
  sessionWorkspaces,
} from "../../background-runtime/host/tool-work-directory";
import { ProcessExecutionError } from "../../background-runtime/host/process-runner";
import {
  ProcessExecutionService,
  shellPreference,
  executionEnvironment,
  shellArguments,
} from "../../background-runtime/host/process-execution";
import { processDecision } from "../../shared/runtime/process-permissions";
import type { ShellKind } from "../../shared/runtime/process-settings";
import {
  bunSnippetMethod,
  closeSessionShellMethod,
  processSettingsFields,
  sessionShellMethod,
} from "../../shared/runtime/process-settings";
import {
  PowerShellSession,
  type PowerShellLaunch,
} from "../../background-runtime/host/powershell-session";
import { ConversationShells } from "./conversation-shells";
import { isAgentId } from "../../shared/agents/identity";
import type { BinaryProcessOutput } from "../../background-runtime/host/process-runner";
import type {
  JsonValue,
  ToolArguments,
  ToolParameter,
} from "../../shared/runtime/tools";
import type { ToolCallContext, ToolService } from "./types";
import { ToolRuntimeError } from "./types";
import { createDirectory } from "../file-operator/directory";
import { FileReplacementJournals } from "../file-operator/transfer-journal";

function text(value: unknown, label: string): string {
  if (
    typeof value !== "string" ||
    !value ||
    value.includes("\0") ||
    value.length > 16000
  )
    throw new ToolRuntimeError("INVALID_ARGUMENTS", `请提供有效的${label}`);
  return value;
}
function integer(value: unknown, fallback: number, min: number, max: number) {
  const result = value === undefined ? fallback : value;
  if (
    typeof result !== "number" ||
    !Number.isSafeInteger(result) ||
    result < min ||
    result > max
  )
    throw new ToolRuntimeError(
      "INVALID_ARGUMENTS",
      `数字参数需在 ${min} 至 ${max} 之间`
    );
  return result;
}
function summarizeCommand(args: ToolArguments, fields: string[]) {
  const summary = Object.fromEntries(
    fields
      .filter((key) => args[key] !== undefined)
      .map((key) => [key, args[key]])
  );
  return Buffer.byteLength(JSON.stringify(summary)) <= 15000 ? summary : null;
}
function identity(info: Awaited<ReturnType<typeof fs.stat>>): string {
  return [info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs].join(":");
}
function outputValue(output: BinaryProcessOutput, durationMs: number) {
  return {
    stdout: output.stdout.toString("utf8"),
    stderr: output.stderr.toString("utf8"),
    exitCode: output.exitCode,
    truncated: output.truncated ?? false,
    durationMs,
  };
}

/** Resolve final host targets before applying the saved Agent policy or prompting. */
export function createProcessTool(
  root: string,
  replacementJournals?: FileReplacementJournals,
  execution = new ProcessExecutionService()
): ToolService {
  const sessions = new ConversationShells();
  const journals = replacementJournals ?? new FileReplacementJournals(root);
  const sharedParameters: ToolParameter[] = [
    {
      name: "cwd",
      type: "string",
      description:
        "绝对工作目录；优先使用已保存的默认目录，其次使用会话或全局工作区",
    },
    {
      name: "timeoutMs",
      type: "number",
      defaultValue: 60000,
      description:
        "本次脚本或程序的执行超时，默认 60000 毫秒，范围 100 至 3600000 毫秒；排队与审批等待单独保留",
    },
    {
      name: "maxOutputBytes",
      type: "number",
      defaultValue: 256 * 1024,
      description: "标准输出与错误合计的字节上限；超出部分截断并继续排空",
    },
  ];
  async function workingDirectory(
    explicit: unknown,
    settings: Readonly<ToolArguments>,
    sessionId?: string
  ) {
    const saved =
      typeof settings.defaultCwd === "string" ? settings.defaultCwd.trim() : "";
    const scope = await sessionWorkspaces(root, sessionId);
    const input =
      explicit === undefined
        ? saved || scope.current || (await getToolWorkDirectory(root))
        : text(explicit, "工作目录");
    if (!path.isAbsolute(input))
      throw new ToolRuntimeError("INVALID_DIRECTORY", "请填写绝对工作目录");
    const cwd = await canonicalPath(input);
    checkSessionWorkspace(cwd, scope);
    const workspace =
      (explicit === undefined && !saved) || input === scope.current;
    const directory = await fs
      .stat(cwd)
      .catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT" && workspace) return undefined;
        if (error.code === "ENOENT" || error.code === "ENOTDIR")
          throw new ToolRuntimeError(
            "INVALID_DIRECTORY",
            "工作目录不可用，请重新选择"
          );
        throw error;
      });
    if (directory && !directory.isDirectory())
      throw new ToolRuntimeError("INVALID_DIRECTORY", "工作目录需为已有目录");
    return { cwd, directory, workspace, input };
  }
  async function prepareTarget(
    context: ToolCallContext,
    target: Awaited<ReturnType<typeof workingDirectory>>,
    executable: string,
    programId: string
  ) {
    const { cwd, directory, workspace, input } = target;
    const directoryId = directory && [directory.dev, directory.ino].join(":");
    const guardWorkspace = async () => {
      context.signal.throwIfAborted();
      if (
        (await getToolWorkDirectory(root, context.chatSessionId)) !== cwd ||
        (await canonicalPath(executable)) !== executable ||
        identity(await fs.stat(executable)) !== programId
      )
        throw new ToolRuntimeError(
          "PROCESS_TARGET_CHANGED",
          "程序或工作目录已变化，请重新发起审批"
        );
    };
    if (!directory && workspace) {
      await guardWorkspace();
      await createDirectory(
        "get_working_directory",
        cwd,
        { guard: guardWorkspace },
        context,
        journals,
        true
      );
    }
    const currentDirectory = await fs.stat(cwd);
    if (
      (workspace &&
        (await getToolWorkDirectory(root, context.chatSessionId)) !== input) ||
      (await canonicalPath(workspace ? input : cwd)) !== cwd ||
      !currentDirectory.isDirectory() ||
      (directoryId !== undefined &&
        [currentDirectory.dev, currentDirectory.ino].join(":") !==
          directoryId) ||
      (await canonicalPath(executable)) !== executable ||
      identity(await fs.stat(executable)) !== programId
    )
      throw new ToolRuntimeError(
        "PROCESS_TARGET_CHANGED",
        "程序或工作目录已变化，请重新发起审批"
      );
  }
  async function execute(
    args: ToolArguments,
    context: ToolCallContext,
    method: "run" | "shell" | typeof bunSnippetMethod
  ) {
    context.signal.throwIfAborted();
    const env = executionEnvironment(context.settings);
    let executable: string, argv: string[];
    let shellDetails: { shell: ShellKind; script: string } | undefined;
    let snippet: string | undefined;
    if (method === bunSnippetMethod) {
      snippet = text(args.script, "JS/TS 脚本正文");
      if (!process.versions.bun)
        throw new ToolRuntimeError(
          "BUN_UNAVAILABLE",
          "此操作需要应用的 Bun 后台"
        );
      executable = await execution.executable(process.execPath, env);
      argv = ["--no-env-file", "--no-install", "--eval", snippet];
    } else if (method === "shell") {
      const selected = await execution.shell(args.shell, context.settings, env);
      executable = selected.executable;
      shellDetails = {
        shell: selected.shell,
        script: text(args.script, "脚本正文"),
      };
      argv = shellArguments(shellDetails.shell, shellDetails.script);
    } else {
      executable = await execution.executable(
        text(args.executable, "程序路径"),
        env
      );
      const values = args.args ?? [];
      if (
        !Array.isArray(values) ||
        values.length > 128 ||
        !values.every(
          (value) => typeof value === "string" && !value.includes("\0")
        )
      )
        throw new ToolRuntimeError(
          "INVALID_ARGUMENTS",
          "程序参数需为最多 128 项的文本数组"
        );
      argv = values as string[];
    }
    if (Buffer.byteLength(JSON.stringify({ executable, args: argv })) > 16000)
      throw new ToolRuntimeError(
        "INVALID_ARGUMENTS",
        "程序参数过长，请改用工作目录中的脚本文件"
      );
    const resolvedDirectory = await workingDirectory(
      args.cwd,
      context.settings,
      context.chatSessionId
    );
    const { cwd } = resolvedDirectory;
    const programId = identity(await fs.stat(executable));
    const timeoutMs = integer(args.timeoutMs, 60000, 100, 3600000);
    const maxOutputBytes = integer(
      args.maxOutputBytes,
      256 * 1024,
      1024,
      1024 * 1024
    );
    const decision = processDecision(
      context.processPermissions,
      shellDetails
        ? { method: "shell", executable, cwd, ...shellDetails }
        : { method: "run", executable, cwd, args: argv }
    );
    if (decision === "deny")
      throw new ToolRuntimeError(
        "PROCESS_RULE_DENIED",
        "此命令被智能体的进程规则拒绝"
      );
    if (decision !== "allow")
      await context.requestApproval(
        {
          kind: "permission",
          title: snippet
            ? "运行本机 JS/TS 脚本"
            : shellDetails
              ? "运行本机 Shell 脚本"
              : "运行本机程序",
          details: {
            executable,
            args: argv,
            ...(snippet
              ? { script: snippet, language: "JS/TS" }
              : shellDetails),
            cwd,
            timeoutMs,
            maxOutputBytes,
            access: "host",
            permission: "命令按当前系统账户权限访问本机文件、进程和网络",
          },
        },
        context.signal,
        decision === "manual"
      );
    context.signal.throwIfAborted();
    await prepareTarget(context, resolvedDirectory, executable, programId);
    const started = Date.now();
    context.reportProgress("正在运行命令", undefined, { startedAt: started });
    try {
      const output = await execution.runBytes(executable, argv, {
        cwd,
        timeoutMs,
        maxOutputBytes,
        env,
        outputLimit: "truncate",
        signal: context.signal,
      });
      return outputValue(output, Date.now() - started);
    } catch (error) {
      if (error instanceof ProcessExecutionError)
        throw new ToolRuntimeError(
          error.code,
          error.message,
          error.output
            ? outputValue(error.output, Date.now() - started)
            : undefined
        );
      throw error;
    }
  }
  async function invokeSession(
    args: ToolArguments,
    context: ToolCallContext
  ): Promise<JsonValue> {
    if (!context.agent || !context.chatSessionId)
      throw new ToolRuntimeError(
        "SHELL_CHAT_REQUIRED",
        "请在已启用会话 Shell 的智能体聊天中调用"
      );
    const key = ConversationShells.key(context.agent.id, context.chatSessionId);
    const action = args.action ?? "run";
    if (action === "status" || action === "close") {
      if (action === "close") await sessions.close(key);
      const current = sessions.status(key);
      return current
        ? { state: "active", shell: current.launch.shell, cwd: current.cwd }
        : { state: "closed", message: "下次执行会话命令时将启动新环境" };
    }
    if (action !== "run" && action !== "reset")
      throw new ToolRuntimeError(
        "INVALID_ARGUMENTS",
        "请选择 run、status、reset 或 close"
      );
    const script = text(args.script, "脚本正文");
    if (Buffer.byteLength(script) > 15000)
      throw new ToolRuntimeError(
        "INVALID_ARGUMENTS",
        "脚本正文过长，请改用工作目录中的脚本文件"
      );
    const timeoutMs = integer(args.timeoutMs, 60000, 100, 3600000);
    const maxOutputBytes = integer(
      args.maxOutputBytes,
      256 * 1024,
      1024,
      1024 * 1024
    );
    return sessions.run<JsonValue>(
      key,
      context.signal,
      async (slot, signal) => {
        const current = action === "reset" ? undefined : slot.session;
        if (
          current &&
          ((args.shell !== undefined && args.shell !== current.launch.shell) ||
            (args.cwd !== undefined && args.cwd !== current.cwd))
        )
          throw new ToolRuntimeError(
            "SHELL_SESSION_ACTIVE",
            "会话 Shell 已运行；请用 reset 切换解释器或起始目录"
          );
        let fresh:
          | {
              launch: PowerShellLaunch;
              target: Awaited<ReturnType<typeof workingDirectory>>;
              programId: string;
            }
          | undefined;
        if (!current) {
          const env = executionEnvironment(context.settings);
          const selected = await execution.shell(
            args.shell,
            context.settings,
            env
          );
          const name = selected.shell;
          if (name !== "powershell" && name !== "pwsh")
            throw new ToolRuntimeError(
              "SHELL_SESSION_UNSUPPORTED",
              "会话 Shell 目前支持 Windows PowerShell 或 pwsh；其他解释器可用一次性 Shell"
            );
          const target = await workingDirectory(
            args.cwd,
            context.settings,
            context.chatSessionId
          );
          fresh = {
            launch: {
              executable: selected.executable,
              shell: name,
              cwd: target.cwd,
              env,
            },
            target,
            programId: identity(await fs.stat(selected.executable)),
          };
        }
        const launch = current?.launch ?? fresh!.launch;
        const cwd = current?.cwd ?? launch.cwd;
        if (current)
          checkSessionWorkspace(
            await canonicalPath(cwd),
            await sessionWorkspaces(root, context.chatSessionId)
          );
        const decision = processDecision(context.processPermissions, {
          method: "shell",
          executable: launch.executable,
          shell: launch.shell,
          script,
          cwd,
        });
        if (decision === "deny")
          throw new ToolRuntimeError(
            "PROCESS_RULE_DENIED",
            "此命令被智能体的进程规则拒绝"
          );
        if (decision !== "allow")
          await context.requestApproval(
            {
              kind: "permission",
              title:
                action === "reset"
                  ? "重置会话 Shell 并执行脚本"
                  : "运行会话 Shell 脚本",
              details: {
                executable: launch.executable,
                args: [],
                shell: launch.shell,
                script,
                cwd,
                timeoutMs,
                maxOutputBytes,
                permission: current
                  ? "脚本将沿用此聊天的 Shell 环境，包括已有变量、函数和目录，并使用当前系统账户权限。"
                  : "脚本将在此聊天的新 Shell 环境中运行，使用当前系统账户权限。",
              },
            },
            signal,
            decision === "manual"
          );
        signal.throwIfAborted();
        if (fresh) {
          await prepareTarget(
            { ...context, signal },
            fresh.target,
            launch.executable,
            fresh.programId
          );
          await slot.session?.close();
          signal.throwIfAborted();
          slot.session = new PowerShellSession(fresh.launch);
        }
        const session = slot.session!;
        const started = Date.now();
        context.reportProgress("正在运行会话命令", undefined, {
          startedAt: started,
        });
        try {
          const { ended, ...output } = await session.run(
            script,
            timeoutMs,
            maxOutputBytes,
            signal
          );
          return {
            ...output,
            durationMs: Date.now() - started,
            sessionState: ended ? "ended" : current ? "reused" : "started",
            ...(ended
              ? { message: "会话 Shell 已退出，下次将启动新环境" }
              : {}),
          };
        } catch (error) {
          if (error instanceof ProcessExecutionError)
            throw new ToolRuntimeError(
              error.code,
              error.message,
              error.output
                ? {
                    ...outputValue(error.output, Date.now() - started),
                    cwd: session.cwd,
                    sessionState: "ended",
                  }
                : undefined
            );
          throw error;
        }
      }
    );
  }
  return {
    id: "process",
    settingsFields: processSettingsFields,
    async getExtraPromptContext(settings, signal, sessionId) {
      signal.throwIfAborted();
      const selected = await execution
        .shell(undefined, settings, executionEnvironment(settings))
        .catch((error) => {
          if (error instanceof ToolRuntimeError)
            return {
              shell: `${shellPreference(settings)}（${error.message}）`,
            };
          throw error;
        });
      const cwd =
        typeof settings.defaultCwd === "string" && settings.defaultCwd.trim();
      return `默认 Shell：${selected.shell}。默认工作目录：${cwd || (await getToolWorkDirectory(root, sessionId))}。cwd 和程序路径使用宿主绝对路径；每次命令独立执行。`;
    },
    async dispose() {
      await sessions.closeAll();
      if (!replacementJournals) await journals.close();
    },
    name: "进程与脚本",
    description:
      "在后台运行本机程序和 Shell；外部命令优先按参数数组执行，跨平台脚本优先使用已启用的 JS/TS 方法。",
    methods: [
      {
        timeoutPolicy: "domain" as const,
        completionBound: true,
        metadata: {
          name: sessionShellMethod,
          displayName: "会话 Shell",
          agentCallable: true,
          approval: "always",
          returnType: "object",
          description:
            "显式启用后，仅当前智能体聊天可用。使用 Windows PowerShell 或 pwsh，保留目录、变量和函数；脚本串行执行，遵循智能体的进程权限与审批设置。run 执行脚本（默认），reset 在新环境执行，status 查看目录，close 结束会话。请提交能自行结束的命令，避免交互输入和后台作业。",
          parameters: [
            { name: "action", type: "string" },
            {
              name: "script",
              type: "string",
              description: "run 和 reset 的脚本正文",
            },
            {
              name: "shell",
              type: "string",
              description: "首次启动或 reset 时可选择 powershell 或 pwsh",
            },
            ...sharedParameters,
          ],
        },
        summarizeRequest: (args) =>
          summarizeCommand(args, ["action", "script", "shell", "cwd"]),
        invoke: invokeSession,
      },
      {
        completionBound: true,
        metadata: {
          name: closeSessionShellMethod,
          displayName: "关闭会话 Shell",
          agentCallable: false,
          returnType: "object",
          parameters: [],
        },
        summarizeRequest: () => null,
        async invoke(args) {
          if (
            !isAgentId(args.agentId) ||
            typeof args.sessionId !== "string" ||
            !args.sessionId ||
            args.sessionId.length > 128
          )
            throw new ToolRuntimeError(
              "INVALID_ARGUMENTS",
              "请选择要关闭 Shell 的聊天"
            );
          await sessions.close(
            ConversationShells.key(args.agentId, args.sessionId)
          );
          return { state: "closed", message: "下次执行会话命令时将启动新环境" };
        },
      },
      {
        kind: "query",
        defaultTimeoutMs: 15000,
        metadata: {
          name: "test_environment",
          agentCallable: false,
          returnType: "object",
          parameters: [],
        },
        async invoke(_args, context) {
          const env = executionEnvironment(context.settings);
          const { executable, shell } = await execution.shell(
            undefined,
            context.settings,
            env
          );
          const { cwd, directory } = await workingDirectory(
            undefined,
            context.settings
          );
          // A new installation may not have published its task workspace yet.
          const versionArgs =
            shell === "powershell" || shell === "pwsh"
              ? shellArguments(shell, "$PSVersionTable.PSVersion.ToString()")
              : shell === "bash"
                ? ["--version"]
                : [
                    "-c",
                    "printf '%s' \"${BASH_VERSION:-${KSH_VERSION:-${ZSH_VERSION:-}}}\"",
                  ];
          const result = await execution.run(executable, versionArgs, {
            cwd: directory ? cwd : root,
            env,
            signal: context.signal,
            timeoutMs: 8000,
            maxOutputBytes: 8192,
            outputLimit: "truncate",
          });
          if (result.exitCode !== 0)
            throw new ToolRuntimeError(
              "SHELL_TEST_FAILED",
              "Shell 环境测试失败，请检查解释器路径"
            );
          return {
            executable,
            shell,
            cwd,
            version:
              result.stdout.trim().split(/\r?\n/, 1)[0] ||
              "该 Shell 未报告版本",
          };
        },
      },
      {
        timeoutPolicy: "domain" as const,
        completionBound: true,
        metadata: {
          name: "run",
          displayName: "运行程序",
          agentCallable: true,
          approval: "always",
          returnType: "object",
          description:
            "按字面参数数组运行程序，返回标准输出、错误、退出码与截断状态。通过解释器运行文件脚本时，把脚本路径作为独立参数。",
          parameters: [
            { name: "executable", type: "string", required: true },
            { name: "args", type: "array" },
            ...sharedParameters,
          ],
        },
        summarizeRequest: (args) =>
          summarizeCommand(args, ["executable", "args", "cwd"]),
        invoke: (args, context) => execute(args, context, "run"),
      },
      {
        timeoutPolicy: "domain" as const,
        completionBound: true,
        metadata: {
          name: bunSnippetMethod,
          displayName: "运行 JS/TS 片段",
          agentCallable: true,
          approval: "always",
          returnType: "object",
          description:
            "用应用自带的 Bun 在独立进程执行 JavaScript 或 TypeScript。处理 JSON、文本和文件时优先使用；script 直接填写代码，可用顶层 await，通过 console.log 返回输出。",
          parameters: [
            { name: "script", type: "string", required: true },
            ...sharedParameters,
          ],
        },
        summarizeRequest: (args) => summarizeCommand(args, ["script", "cwd"]),
        invoke: (args, context) => execute(args, context, bunSnippetMethod),
      },
      {
        timeoutPolicy: "domain" as const,
        completionBound: true,
        metadata: {
          name: "shell",
          displayName: "运行 Shell 命令",
          agentCallable: true,
          approval: "always",
          returnType: "object",
          description:
            "每次启动独立的 Shell。省略 shell 时使用已保存的解释器或平台默认值（Windows 优先 pwsh，再用 Windows PowerShell；其他平台用 sh）；Windows 指定 bash 时会自动查找 Git Bash。宿主路径使用绝对路径。",
          parameters: [
            { name: "script", type: "string", required: true },
            { name: "shell", type: "string" },
            ...sharedParameters,
          ],
        },
        summarizeRequest: (args) =>
          summarizeCommand(args, ["script", "shell", "cwd"]),
        invoke: (args, context) => execute(args, context, "shell"),
      },
    ],
  };
}
