// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import fs from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";
import {
  applicationPath,
  canonicalPath,
} from "../../background-runtime/host/application-files";
import {
  runCapturedProcessBytes,
  ProcessExecutionError,
} from "../../background-runtime/host/process-runner";
import type { BinaryProcessOutput } from "../../background-runtime/host/process-runner";
import type { ToolArguments, ToolParameter } from "../../shared/runtime/tools";
import type { ToolCallContext, ToolService } from "./types";
import { ToolRuntimeError } from "./types";
import { createDirectory } from "../file-operator/directory";
import { FileReplacementJournals } from "../file-operator/transfer-journal";

const environmentNames = new Set([
  "path",
  "pathext",
  "systemroot",
  "windir",
  "comspec",
  "temp",
  "tmp",
  "tmpdir",
  "home",
  "userprofile",
  "homedrive",
  "homepath",
  "lang",
  "lc_all",
  "lc_ctype",
]);
function executionEnvironment(): Record<string, string> {
  return Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] =>
        environmentNames.has(entry[0].toLowerCase()) && entry[1] !== undefined
    )
  );
}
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
async function executablePath(value: string): Promise<string> {
  const candidates: string[] = [];
  if (path.isAbsolute(value)) candidates.push(value);
  else {
    if (value.includes("/") || value.includes("\\"))
      throw new ToolRuntimeError(
        "INVALID_ARGUMENTS",
        "程序路径需为绝对路径或 PATH 中的程序名"
      );
    const searchPath =
      Object.entries(process.env).find(
        ([name]) => name.toLowerCase() === "path"
      )?.[1] ?? "";
    const suffixes =
      process.platform === "win32" && !path.extname(value)
        ? [".exe", ".com"]
        : [""];
    for (const directory of searchPath.split(path.delimiter))
      if (path.isAbsolute(directory))
        for (const suffix of suffixes)
          candidates.push(path.join(directory, value + suffix));
  }
  for (const candidate of candidates) {
    if (process.platform === "win32" && !/\.(exe|com)$/i.test(candidate))
      continue;
    try {
      const target = await canonicalPath(candidate);
      if (!(await fs.stat(target)).isFile()) continue;
      await fs.access(target, constants.X_OK);
      return target;
    } catch {
      /* Try the next absolute PATH entry. */
    }
  }
  throw new ToolRuntimeError(
    "PROGRAM_NOT_FOUND",
    "找不到可运行的程序，请检查绝对路径或 PATH 配置"
  );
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

/** Full-host commands always require a task-bound, durable approval. */
export function createProcessTool(
  root: string,
  replacementJournals?: FileReplacementJournals
): ToolService {
  const journals = replacementJournals ?? new FileReplacementJournals(root);
  const sharedParameters: ToolParameter[] = [
    {
      name: "cwd",
      type: "string",
      description: "绝对工作目录；默认使用应用任务工作目录",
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
  async function execute(
    args: ToolArguments,
    context: ToolCallContext,
    shell: boolean
  ) {
    context.signal.throwIfAborted();
    let executable: string, argv: string[];
    if (shell) {
      const command = text(args.script, "脚本正文");
      const name =
        args.shell ?? (process.platform === "win32" ? "powershell" : "sh");
      const shells: Record<string, { executable: string; args: string[] }> = {
        powershell: {
          executable: "powershell.exe",
          args: [
            "-NoLogo",
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); " +
              command,
          ],
        },
        pwsh: {
          executable: "pwsh",
          args: [
            "-NoLogo",
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); " +
              command,
          ],
        },
        sh: { executable: "sh", args: ["-c", command] },
        bash: {
          executable: "bash",
          args: ["--noprofile", "--norc", "-c", command],
        },
      };
      if (
        typeof name !== "string" ||
        !Object.prototype.hasOwnProperty.call(shells, name)
      )
        throw new ToolRuntimeError(
          "INVALID_ARGUMENTS",
          "请选择 powershell、pwsh、sh 或 bash"
        );
      executable = await executablePath(shells[name].executable);
      argv = shells[name].args;
    } else {
      executable = await executablePath(text(args.executable, "程序路径"));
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
    let cwd: string;
    if (args.cwd === undefined) {
      cwd = await applicationPath(root, "workspace");
    } else cwd = text(args.cwd, "工作目录");
    cwd = await canonicalPath(cwd);
    const directory = await fs
      .stat(cwd)
      .catch((error: NodeJS.ErrnoException) => {
        if (args.cwd === undefined && error.code === "ENOENT") return undefined;
        throw error;
      });
    if (directory && !directory.isDirectory())
      throw new ToolRuntimeError("INVALID_DIRECTORY", "工作目录需为已有目录");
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
    const env = executionEnvironment();
    await context.requestApproval(
      {
        kind: "permission",
        title: "运行本机命令",
        details: {
          executable,
          args: argv,
          cwd,
          timeoutMs,
          maxOutputBytes,
          access: "host",
          permission: "命令按当前系统账户权限访问本机文件、进程和网络",
        },
      },
      context.signal
    );
    context.signal.throwIfAborted();
    const guardWorkspace = async () => {
      context.signal.throwIfAborted();
      if (
        (await applicationPath(root, "workspace")) !== cwd ||
        (await canonicalPath(executable)) !== executable ||
        identity(await fs.stat(executable)) !== programId
      )
        throw new ToolRuntimeError(
          "PROCESS_TARGET_CHANGED",
          "程序或工作目录已变化，请重新发起审批"
        );
    };
    if (!directory && args.cwd === undefined) {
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
    context.reportProgress("正在运行命令");
    const started = Date.now();
    try {
      const output = await runCapturedProcessBytes(executable, argv, {
        cwd,
        timeoutMs,
        maxOutputBytes,
        env,
        inheritEnv: false,
        ownedProcessTree: true,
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
    dispose: () => (replacementJournals ? undefined : journals.close()),
    name: "进程与脚本",
    description:
      "在后台运行程序、Shell 和脚本；执行前需确认本机权限，产物保留在显式工作目录中",
    methods: [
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
            "按参数数组运行程序。审批通过后执行，返回标准输出、错误、退出码与截断状态。通过解释器运行工作目录中的脚本，产物由脚本写入该目录。",
          parameters: [
            { name: "executable", type: "string", required: true },
            { name: "args", type: "array" },
            ...sharedParameters,
          ],
        },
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
            "运行 PowerShell、pwsh、sh 或 bash 命令，使用与程序执行相同的审批、取消、输出和工作目录契约。",
          parameters: [
            { name: "script", type: "string", required: true },
            { name: "shell", type: "string" },
            ...sharedParameters,
          ],
        },
        invoke: (args, context) => execute(args, context, true),
      },
    ],
  };
}
