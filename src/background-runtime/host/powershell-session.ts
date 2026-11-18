// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { Writable } from "node:stream";
import { posixProcessCommand } from "./posix-process";
import { ProcessExecutionError, terminateProcessTree } from "./process-runner";
import { windowsJobCommand } from "./windows-job";
import type { ShellKind } from "../../shared/runtime/process-settings";

// Dot-source into the same PowerShell scope. The input is one envelope per command;
// stdin remains reserved for these envelopes, and no interactive console is attached.
const bootstrap = String.raw`
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$OutputEncoding = [Console]::OutputEncoding
$ProgressPreference = 'SilentlyContinue'
if ($PSVersionTable.PSVersion.Major -ge 7 -and $PSStyle) { $PSStyle.OutputRendering = 'PlainText' }
while ($null -ne ($__aioShellLine = [Console]::ReadLine())) {
  $__aioShellCall = Microsoft.PowerShell.Utility\ConvertFrom-Json -InputObject $__aioShellLine
  $global:LASTEXITCODE = 0
  try {
    . {
      . ([ScriptBlock]::Create($__aioShellCall.script))
      $__aioShellOk = $?
    } | Microsoft.PowerShell.Core\Out-Default
  } catch {
    [Console]::Error.WriteLine($_.ToString())
    $__aioShellOk = $false
  }
  $__aioShellCode = if ($global:LASTEXITCODE -ne 0) { [int]$global:LASTEXITCODE } elseif ($__aioShellOk) { 0 } else { 1 }
  $__aioShellPath = (Microsoft.PowerShell.Management\Get-Location).Path
  $__aioShellValue = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($__aioShellPath))
  $__aioShellMarker = [string][char]30 + $__aioShellCall.id + ':'
  [Console]::Error.WriteLine($__aioShellMarker)
  [Console]::WriteLine($__aioShellMarker + $__aioShellCode + ':' + $__aioShellValue)
}
`;

export interface PowerShellLaunch {
  executable: string;
  shell: Extract<ShellKind, "powershell" | "pwsh">;
  cwd: string;
  env: Record<string, string>;
}
interface ShellOutput {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  truncated: boolean;
  cwd: string;
  ended: boolean;
}

/** A marker can span chunks, even after the visible output has reached its limit. */
class FramedStream {
  private pending: Buffer = Buffer.alloc(0);
  private readingMarker = false;
  done = false;
  constructor(
    private marker: Buffer,
    private capture: (data: Buffer) => void
  ) {}
  push(chunk: Buffer): string | undefined {
    if (this.done) return;
    let data = this.pending.length
      ? Buffer.concat([this.pending, chunk])
      : chunk;
    this.pending = Buffer.alloc(0);
    if (!this.readingMarker) {
      const index = data.indexOf(this.marker);
      if (index < 0) {
        const end = Math.max(0, data.length - this.marker.length + 1);
        this.capture(data.subarray(0, end));
        this.pending = Buffer.from(data.subarray(end));
        return;
      }
      this.capture(data.subarray(0, index));
      data = data.subarray(index + this.marker.length);
      this.readingMarker = true;
    }
    const end = data.indexOf(10);
    if ((end < 0 ? data.length : end) > 65536)
      throw new ProcessExecutionError(
        "SHELL_SESSION_FRAME_INVALID",
        "会话 Shell 返回了无效状态，下次将启动新环境"
      );
    if (end < 0) {
      this.pending = Buffer.from(data);
      return;
    }
    this.done = true;
    return data.subarray(0, end).toString("utf8").trimEnd();
  }
  flushOutput() {
    if (!this.done && !this.readingMarker) this.capture(this.pending);
    this.pending = Buffer.alloc(0);
  }
}

/** One non-interactive PowerShell, owned by the same supervisors as one-shot tools. */
export class PowerShellSession {
  readonly launch: PowerShellLaunch;
  cwd: string;
  private child: ReturnType<typeof spawn>;
  private closed: Promise<void>;
  private closing?: Promise<void>;
  private consume?: (channel: "stdout" | "stderr", chunk: Buffer) => void;
  private settleExit?: (code: number | null, startError?: string) => void;
  exited = false;

  constructor(launch: PowerShellLaunch) {
    this.launch = launch;
    this.cwd = launch.cwd;
    const owned = (
      process.platform === "win32" ? windowsJobCommand : posixProcessCommand
    )(launch.executable, [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-InputFormat",
      "Text",
      "-OutputFormat",
      "Text",
      "-Command",
      bootstrap,
    ]);
    const child = (this.child = spawn(owned.executable, owned.args, {
      cwd: launch.cwd,
      env: { ...launch.env, ...owned.env },
      windowsHide: true,
      detached: process.platform !== "win32",
      stdio: [
        "pipe",
        "pipe",
        "pipe",
        ...(process.platform === "win32" ? [] : ["pipe" as const]),
      ],
    }));
    let startError: string | undefined;
    this.closed = new Promise<void>((resolve) => {
      child.once("error", (error) => {
        startError = error.message;
      });
      child.once("close", (code) => {
        this.exited = true;
        this.settleExit?.(code, startError);
        resolve();
      });
    });
    child.stdin!.on("error", () => {
      /* The owned process exit settles the in-flight command. */
    });
    (child.stdio[3] as Writable | null | undefined)?.on("error", () => {});
    child.stdout!.on("data", (chunk: Buffer) =>
      this.consume?.("stdout", chunk)
    );
    child.stderr!.on("data", (chunk: Buffer) =>
      this.consume?.("stderr", chunk)
    );
  }

  close() {
    return (this.closing ??= (async () => {
      if (this.exited) return;
      if (this.child.pid) {
        const lifetime = this.child.stdio[3] as Writable | null | undefined;
        if (lifetime) {
          lifetime.end();
          const timer = setTimeout(() => {
            if (this.child.pid && !this.exited)
              void terminateProcessTree(this.child.pid);
          }, 2000);
          try {
            await this.closed;
          } finally {
            clearTimeout(timer);
          }
        } else await terminateProcessTree(this.child.pid);
      }
      await this.closed;
    })());
  }

  run(
    script: string,
    timeoutMs: number,
    limit: number,
    signal: AbortSignal
  ): Promise<ShellOutput> {
    signal.throwIfAborted();
    if (this.exited || this.closing || this.consume)
      throw new ProcessExecutionError(
        "SHELL_SESSION_ENDED",
        "会话 Shell 已结束，下次将启动新环境"
      );
    return new Promise((resolve, reject) => {
      const id = randomUUID();
      const marker = Buffer.from("\x1e" + id + ":");
      let used = 0,
        truncated = false;
      const output = { stdout: [] as Buffer[], stderr: [] as Buffer[] };
      const capture = (channel: keyof typeof output) => (chunk: Buffer) => {
        const accepted = chunk.subarray(0, Math.max(0, limit - used));
        if (accepted.length) output[channel].push(Buffer.from(accepted));
        used += accepted.length;
        truncated ||= accepted.length < chunk.length;
      };
      const streams = {
        stdout: new FramedStream(marker, capture("stdout")),
        stderr: new FramedStream(marker, capture("stderr")),
      };
      let code: number | undefined,
        cwd = this.cwd;
      let failure: ProcessExecutionError | undefined;
      const abort = () =>
        stop(
          new ProcessExecutionError(
            "PROCESS_CANCELLED",
            "命令已取消，会话 Shell 已结束"
          )
        );
      const timer = setTimeout(
        () =>
          stop(
            new ProcessExecutionError(
              "PROCESS_TIMEOUT",
              "命令执行超时，下次将启动新的会话 Shell"
            )
          ),
        timeoutMs
      );
      const finish = (exitCode: number | null, ended: boolean) => {
        clearTimeout(timer);
        signal.removeEventListener("abort", abort);
        this.consume = undefined;
        this.settleExit = undefined;
        for (const stream of Object.values(streams)) stream.flushOutput();
        const value = {
          stdout: Buffer.concat(output.stdout).toString("utf8"),
          stderr: Buffer.concat(output.stderr).toString("utf8"),
          exitCode,
          truncated,
          cwd,
          ended,
        };
        if (failure) {
          // Match the one-shot runner's partial-output contract.
          failure.output = {
            stdout: Buffer.concat(output.stdout),
            stderr: Buffer.concat(output.stderr),
            exitCode,
            truncated,
          };
          reject(failure);
        } else resolve(value);
      };
      const stop = (error: ProcessExecutionError) => {
        if (failure) return;
        failure = error;
        void this.close();
      };
      this.settleExit = (exitCode, startError) => {
        if (startError)
          failure ??= new ProcessExecutionError(
            "PROCESS_START_FAILED",
            "无法启动会话 Shell：" + startError
          );
        finish(exitCode, true);
      };
      this.consume = (channel, chunk) => {
        try {
          const record = streams[channel].push(chunk);
          if (channel === "stdout" && record !== undefined) {
            const match = /^(-?\d+):([\w+/=]*)$/.exec(record);
            if (!match)
              throw new ProcessExecutionError(
                "SHELL_SESSION_FRAME_INVALID",
                "会话 Shell 返回了无效状态，下次将启动新环境"
              );
            code = Number(match[1]);
            cwd = Buffer.from(match[2], "base64").toString("utf8");
          }
          if (!failure && code !== undefined && streams.stderr.done) {
            this.cwd = cwd;
            finish(code, false);
          }
        } catch (error) {
          stop(error as ProcessExecutionError);
        }
      };
      signal.addEventListener("abort", abort, { once: true });
      this.child.stdin!.write(JSON.stringify({ id, script }) + "\n", "utf8");
    });
  }
}
