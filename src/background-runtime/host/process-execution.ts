// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import fs from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";
import { ToolRuntimeError } from "../../backend/tools/types";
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
export const powerShellUtf8 = `[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$OutputEncoding = [Console]::OutputEncoding
if ($PSVersionTable.PSVersion.Major -ge 7 -and $PSStyle) { $PSStyle.OutputRendering = 'PlainText' }
`;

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

function configuredShell(
  settings: Readonly<ToolArguments>
): ShellKind | undefined {
  const value = settings.defaultShell;
  return shellKinds.includes(value as ShellKind)
    ? (value as ShellKind)
    : undefined;
}

function shellForCustomPath(
  settings: Readonly<ToolArguments>,
  platform: NodeJS.Platform
) {
  const name = path.parse(String(settings.shellPath).trim()).name.toLowerCase();
  return shellKinds.includes(name as ShellKind)
    ? (name as ShellKind)
    : platform === "win32"
      ? "powershell"
      : "sh";
}

export function shellPreference(
  settings: Readonly<ToolArguments>,
  platform = process.platform
) {
  return (
    configuredShell(settings) ??
    (typeof settings.shellPath === "string" && settings.shellPath.trim()
      ? shellForCustomPath(settings, platform)
      : platform === "win32"
        ? "自动（优先 pwsh，其次 Windows PowerShell）"
        : "sh")
  );
}

function pathDirectories(env: Record<string, string>) {
  const value =
    Object.entries(env).find(([key]) => key.toLowerCase() === "path")?.[1] ??
    "";
  return value
    .split(path.delimiter)
    .map((entry) => entry.replace(/^"|"$/g, ""))
    .filter((dir) => path.isAbsolute(dir));
}

export function shellArguments(shell: ShellKind, script: string) {
  if (shell === "powershell" || shell === "pwsh")
    return [...psFlags, "-Command", powerShellUtf8 + script];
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
      const suffixes =
        this.platform === "win32" && !path.extname(value)
          ? [".exe", ".com"]
          : [""];
      for (const dir of pathDirectories(env))
        for (const suffix of suffixes)
          candidates.push(path.join(dir, value + suffix));
    }
    return this.findExecutable(candidates);
  }

  private async findExecutable(
    candidates: string[],
    skip?: (file: string) => boolean
  ) {
    for (const candidate of new Set(candidates)) {
      if (skip?.(candidate)) continue;
      if (this.platform === "win32" && !/\.(exe|com)$/i.test(candidate))
        continue;
      try {
        const target = await fs.realpath(candidate);
        if (skip?.(target)) continue;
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

  private async interpreter(name: string, env: Record<string, string>) {
    if (
      this.platform !== "win32" ||
      !["bash", "sh", "pwsh", "powershell"].includes(name)
    )
      return this.executable(name, env);
    const dirs = pathDirectories(env);
    const candidates = dirs.map((dir) => path.join(dir, `${name}.exe`));
    const add = (base: string | undefined, relative: string) => {
      if (base && path.isAbsolute(base))
        candidates.push(path.join(base, relative));
    };
    if (name === "bash" || name === "sh") {
      // Git for Windows normally puts only Git/cmd on PATH. Use its bin wrapper
      // so MSYSTEM and the Unix tool PATH are initialized for this child only.
      for (const dir of dirs) {
        if (
          path.basename(dir).toLowerCase() === "cmd" &&
          (await fs.stat(path.join(dir, "git.exe")).then(
            (s) => s.isFile(),
            () => false
          ))
        )
          add(path.dirname(dir), `bin/${name}.exe`);
      }
      for (const base of [
        process.env.ProgramFiles,
        process.env["ProgramFiles(x86)"],
      ])
        add(base, `Git/bin/${name}.exe`);
      add(process.env.LOCALAPPDATA, `Programs/Git/bin/${name}.exe`);
      return this.findExecutable(candidates, (file) =>
        /[\\/](?:system32|syswow64|sysnative|windowsapps)[\\/]/i.test(file)
      );
    }
    if (name === "pwsh") add(process.env.ProgramFiles, "PowerShell/7/pwsh.exe");
    else
      add(
        process.env.SystemRoot,
        "System32/WindowsPowerShell/v1.0/powershell.exe"
      );
    return this.findExecutable(candidates);
  }

  async shell(
    explicit: unknown,
    settings: Readonly<ToolArguments>,
    env: Record<string, string>
  ) {
    const custom =
      explicit === undefined && typeof settings.shellPath === "string"
        ? settings.shellPath.trim()
        : "";
    const preferred =
      explicit ??
      configuredShell(settings) ??
      (custom ? shellForCustomPath(settings, this.platform) : undefined);
    if (preferred !== undefined && !shellKinds.includes(preferred as ShellKind))
      throw new ToolRuntimeError(
        "INVALID_ARGUMENTS",
        "请选择 powershell、pwsh、sh 或 bash"
      );
    if (custom && !path.isAbsolute(custom))
      throw new ToolRuntimeError(
        "INVALID_SHELL_PATH",
        "请选择 Shell 可执行文件的绝对路径"
      );
    const choices: ShellKind[] =
      preferred !== undefined
        ? [preferred as ShellKind]
        : this.platform === "win32"
          ? ["pwsh", "powershell"]
          : ["sh"];
    for (const shell of choices) {
      try {
        const executable = custom
          ? await this.executable(custom, env)
          : await this.interpreter(shell, env);
        return { shell, executable };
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
      custom
        ? "保存的 Shell 路径不可用，请重新选择可执行文件"
        : this.platform === "win32" && preferred === "bash"
          ? "找不到本机 Bash，请安装 Git for Windows 或在执行环境中选择 Bash 可执行文件"
          : `找不到 ${choices.join(" / ")}，请检查执行环境中的解释器路径`
    );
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
            powershell: ["pwsh", "powershell"],
          }[engine];
    for (const candidate of candidates) {
      try {
        const executable = await this.interpreter(candidate, env);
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
