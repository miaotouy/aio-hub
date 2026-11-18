// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import fs from "node:fs/promises";
import path from "node:path";
import {
  applicationPath,
  canonicalPath,
} from "../../background-runtime/host/application-files";
import { ProcessExecutionError } from "../../background-runtime/host/process-runner";
import {
  ProcessExecutionService,
  defaultShell,
  executionEnvironment,
  shellArguments,
} from "../../background-runtime/host/process-execution";
import { processDecision } from "../../shared/runtime/process-permissions";
import type { ShellKind } from "../../shared/runtime/process-settings";
import { processSettingsFields } from "../../shared/runtime/process-settings";
import type { BinaryProcessOutput } from "../../background-runtime/host/process-runner";
import type { ToolArguments, ToolParameter } from "../../shared/runtime/tools";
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
  const journals = replacementJournals ?? new FileReplacementJournals(root);
  const sharedParameters: ToolParameter[] = [
    {
      name: "cwd",
      type: "string",
      description: "绝对工作目录；默认使用已保存的目录或应用任务工作目录",
    },
    {
      name: "timeoutMs",
      type: "number",
      defaultValue: 60000,
      description: "执行超时，100 至 3600000 毫秒；审批等待单独保留",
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
    settings: Readonly<ToolArguments>
  ) {
    const saved =
      typeof settings.defaultCwd === "string" ? settings.defaultCwd.trim() : "";
    const workspace = explicit === undefined && !saved;
    const input =
      explicit === undefined
        ? saved || applicationPath(root, "workspace")
        : text(explicit, "工作目录");
    if (!path.isAbsolute(input))
      throw new ToolRuntimeError("INVALID_DIRECTORY", "请填写绝对工作目录");
    const cwd = await canonicalPath(input);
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
    return { cwd, directory, workspace };
  }
  async function execute(
    args: ToolArguments,
    context: ToolCallContext,
    shell: boolean
  ) {
    context.signal.throwIfAborted();
    const env = executionEnvironment(context.settings);
    let executable: string, argv: string[];
    let shellDetails: { shell: ShellKind; script: string } | undefined;
    if (shell) {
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
    const { cwd, directory, workspace } = await workingDirectory(
      args.cwd,
      context.settings
    );
    const directoryId = directory && [directory.dev, directory.ino].join(":");
    const programId = identity(await fs.stat(executable));
    const timeoutMs = Math.min(
      integer(args.timeoutMs, 60000, 100, 3600000),
      context.timeoutMs ?? Infinity
    );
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
          title: shellDetails ? "运行本机 Shell 脚本" : "运行本机程序",
          details: {
            executable,
            args: argv,
            ...(shellDetails ?? {}),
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
    const guardWorkspace = async () => {
      context.signal.throwIfAborted();
      if (
        applicationPath(root, "workspace") !== cwd ||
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
      (await canonicalPath(cwd)) !== cwd ||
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
  return {
    id: "process",
    settingsFields: processSettingsFields,
    async getExtraPromptContext(settings, signal) {
      signal.throwIfAborted();
      return `默认 Shell：${defaultShell(settings)}。默认工作目录：${settings.defaultCwd || applicationPath(root, "workspace")}。cwd 和程序路径使用宿主绝对路径；每次命令独立执行。`;
    },
    dispose: () => (replacementJournals ? undefined : journals.close()),
    name: "进程与脚本",
    description:
      "在后台运行本机程序和 Shell；每次执行使用独立进程，审批遵循当前智能体的进程权限。",
    methods: [
      {
        kind: "query",
        timeoutMs: 15000,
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
        timeoutMs: null,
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
        invoke: (args, context) => execute(args, context, false),
      },
      {
        timeoutMs: null,
        completionBound: true,
        metadata: {
          name: "shell",
          displayName: "运行 Shell 命令",
          agentCallable: true,
          approval: "always",
          returnType: "object",
          description:
            "每次启动独立的 Shell。省略 shell 时使用已保存的解释器或平台默认值（Windows PowerShell / sh）；宿主路径使用绝对路径。",
          parameters: [
            { name: "script", type: "string", required: true },
            { name: "shell", type: "string" },
            ...sharedParameters,
          ],
        },
        summarizeRequest: (args) =>
          summarizeCommand(args, ["script", "shell", "cwd"]),
        invoke: (args, context) => execute(args, context, true),
      },
    ],
  };
}
