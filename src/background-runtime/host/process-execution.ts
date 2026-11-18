// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import fs from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";
import { ToolRuntimeError } from "../../backend/tools/types";
import { canonicalPath } from "./application-files";
import {
  runCapturedProcess,
  runCapturedProcessBytes,
  type CapturedBinaryProcess,
  type CapturedProcess,
  type ProcessOptions,
} from "./process-runner";
import {
  shellKinds,
  scriptEngines,
  type ShellKind,
  type ScriptEngine,
} from "../../shared/runtime/process-settings";
import type { ToolArguments } from "../../shared/runtime/tools";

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
const psFlags = ["-NoLogo", "-NoProfile", "-NonInteractive"];
const utf8 = "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); ";

export function executionEnvironment(settings: Readonly<ToolArguments>) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] =>
        environmentNames.has(entry[0].toLowerCase()) && entry[1] !== undefined
    )
  );
  const pathKey =
    Object.keys(env).find((name) => name.toLowerCase() === "path") ?? "PATH";
  const extra = settings.extraPath ?? [];
  if (
    !Array.isArray(extra) ||
    extra.some(
      (dir) =>
        typeof dir !== "string" ||
        !path.isAbsolute(dir) ||
        dir.includes(path.delimiter) ||
        dir.includes("\0")
    )
  )
    throw new ToolRuntimeError(
      "INVALID_PATH",
      "请在进程与脚本设置中逐行填写绝对 PATH 目录"
    );
  if (extra.length)
    env[pathKey] = [env[pathKey], ...extra]
      .filter(Boolean)
      .join(path.delimiter);
  return env;
}

export function defaultShell(
  settings: Readonly<ToolArguments>,
  platform = process.platform
): ShellKind {
  const value = settings.defaultShell;
  if (value && shellKinds.includes(value as ShellKind))
    return value as ShellKind;
  return platform === "win32" ? "powershell" : "sh";
}

export function shellArguments(shell: ShellKind, script: string) {
  if (shell === "powershell" || shell === "pwsh")
    return [...psFlags, "-Command", utf8 + script];
  return shell === "bash"
    ? ["--noprofile", "--norc", "-c", script]
    : ["-c", script];
}

export class ProcessExecutionService {
  constructor(private platform = process.platform) {}

  async executable(
    value: string,
    env: Record<string, string>
  ): Promise<string> {
    const candidates: string[] = [];
    if (path.isAbsolute(value)) candidates.push(value);
    else {
      if (/[\\/]/.test(value))
        throw new ToolRuntimeError(
          "INVALID_ARGUMENTS",
          "程序路径需为绝对路径或 PATH 中的程序名"
        );
      const searchPath =
        Object.entries(env).find(
          ([name]) => name.toLowerCase() === "path"
        )?.[1] ?? "";
      const suffixes =
        this.platform === "win32" && !path.extname(value)
          ? [".exe", ".com"]
          : [""];
      for (const entry of searchPath.split(path.delimiter)) {
        const directory = entry.replace(/^"|"$/g, "");
        if (path.isAbsolute(directory))
          for (const suffix of suffixes)
            candidates.push(path.join(directory, value + suffix));
      }
    }
    for (const candidate of candidates) {
      if (this.platform === "win32" && !/\.(exe|com)$/i.test(candidate))
        continue;
      try {
        const target = await canonicalPath(candidate);
        if (!(await fs.stat(target)).isFile()) continue;
        await fs.access(target, constants.X_OK);
        return target;
      } catch {
        /* Try the next PATH entry. */
      }
    }
    throw new ToolRuntimeError(
      "PROGRAM_NOT_FOUND",
      "找不到可运行的程序，请检查路径和 PATH 设置"
    );
  }

  async shell(
    explicit: unknown,
    settings: Readonly<ToolArguments>,
    env: Record<string, string>
  ) {
    const shell = explicit ?? defaultShell(settings, this.platform);
    if (!shellKinds.includes(shell as ShellKind))
      throw new ToolRuntimeError(
        "INVALID_ARGUMENTS",
        "请选择 powershell、pwsh、sh 或 bash"
      );
    const selected = shell as ShellKind;
    const custom =
      explicit === undefined && typeof settings.shellPath === "string"
        ? settings.shellPath.trim()
        : "";
    if (custom && !path.isAbsolute(custom))
      throw new ToolRuntimeError(
        "INVALID_SHELL_PATH",
        "请选择 Shell 可执行文件的绝对路径"
      );
    const executable = await this.executable(custom || selected, env).catch(
      (error) => {
        if (
          custom &&
          error instanceof ToolRuntimeError &&
          error.code === "PROGRAM_NOT_FOUND"
        )
          throw new ToolRuntimeError(
            "PROGRAM_NOT_FOUND",
            "保存的 Shell 路径不可用，请重新选择可执行文件"
          );
        throw error;
      }
    );
    return { shell: selected, executable };
  }

  async script(
    file: string,
    settings: Readonly<ToolArguments>,
    env: Record<string, string>
  ) {
    const extension = path.extname(file).toLowerCase();
    const engine: ScriptEngine | undefined = {
      ".js": "javascript",
      ".ts": "javascript",
      ".py": "python",
      ".sh": "shell",
      ".bash": "shell",
      ".ps1": "powershell",
    }[extension] as ScriptEngine | undefined;
    if (!engine) throw new Error("不支持的脚本类型: " + extension);
    const preferred = settings[scriptEngines[engine].field];
    const candidates =
      typeof preferred === "string" && preferred.trim()
        ? [preferred.trim()]
        : {
            javascript: ["bun", "node"],
            python:
              this.platform === "win32"
                ? ["python", "python3"]
                : ["python3", "python"],
            shell: ["bash", "sh"],
            powershell:
              this.platform === "win32"
                ? ["powershell", "pwsh"]
                : ["pwsh", "powershell"],
          }[engine];
    for (const candidate of candidates) {
      try {
        const executable = await this.executable(candidate, env);
        return {
          executable,
          args: [
            ...(engine === "powershell" ? [...psFlags, "-File"] : []),
            file,
          ],
        };
      } catch (error) {
        if (
          !(error instanceof ToolRuntimeError) ||
          error.code !== "PROGRAM_NOT_FOUND"
        )
          throw error;
      }
    }
    throw new ToolRuntimeError(
      "PROGRAM_NOT_FOUND",
      `找不到 ${scriptEngines[engine].label} 引擎，请在进程与脚本设置中检查路径`
    );
  }

  runBytes: CapturedBinaryProcess = (executable, args, options) =>
    runCapturedProcessBytes(executable, args, this.options(options));

  run(
    executable: string,
    args: string[],
    options: ProcessOptions,
    runner: CapturedProcess = runCapturedProcess
  ) {
    return runner(executable, args, this.options(options));
  }

  private options(options: ProcessOptions): ProcessOptions {
    return { ...options, inheritEnv: false, ownedProcessTree: true };
  }
}
