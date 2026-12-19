// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import { spawn } from "node:child_process";
import path from "node:path";
import { windowsJobCommand } from "./windows-job";
import { posixProcessCommand } from "./posix-process";
import type { Writable } from "node:stream";
export interface ProcessOptions {
  timeoutMs: number;
  input?: string | Uint8Array;
  /** Keep stdin open for a structured request/response protocol. */
  onStdin?: (stream: Writable) => void;
  /** Observe captured stdout bytes synchronously. Throwing terminates and drains the process tree. */
  onStdoutChunk?: (chunk: Buffer) => void;
  maxOutputBytes?: number;
  signal?: AbortSignal;
  cwd?: string;
  env?: Record<string, string>;
  /** Managed commands use a credential-free environment instead of inheriting the host. */
  inheritEnv?: boolean;
  outputLimit?: "error" | "truncate";
  /** Own a Windows Job or a POSIX command group with a parent-liveness supervisor. */
  ownedProcessTree?: boolean;
}
export interface ProcessOutput {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  truncated?: boolean;
}
export interface BinaryProcessOutput {
  stdout: Buffer;
  stderr: Buffer;
  exitCode: number | null;
  truncated?: boolean;
}
export class ProcessExecutionError extends Error {
  output?: BinaryProcessOutput;
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message);
  }
}
export type CapturedBinaryProcess = (
  executable: string,
  args: string[],
  options: ProcessOptions
) => Promise<BinaryProcessOutput>;
export type CapturedProcess = (
  executable: string,
  args: string[],
  options: ProcessOptions
) => Promise<ProcessOutput>;

/** Terminate this operation's process tree, never all processes sharing an executable name. */
export async function terminateProcessTree(pid: number): Promise<void> {
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return;
  if (process.platform !== "win32") {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        /* Already exited. */
      }
    }
    return;
  }
  await new Promise<void>((resolve) => {
    const killer = spawn(
      path.join(
        process.env.SystemRoot || "C:\\Windows",
        "System32/taskkill.exe"
      ),
      ["/PID", String(pid), "/T", "/F"],
      { windowsHide: true, stdio: "ignore" }
    );
    const timer = setTimeout(() => {
      killer.kill();
      resolve();
    }, 5000);
    killer.once("close", () => {
      clearTimeout(timer);
      resolve();
    });
    killer.once("error", () => {
      clearTimeout(timer);
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        /* Already exited. */
      }
      resolve();
    });
  });
}
export const runCapturedProcessBytes: CapturedBinaryProcess = (
  executable,
  args,
  options
) =>
  new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(options.signal.reason);
      return;
    }
    const ownedPosix = options.ownedProcessTree && process.platform !== "win32";
    const launch = options.ownedProcessTree
      ? (process.platform === "win32"
          ? windowsJobCommand
          : posixProcessCommand)(executable, args)
      : { executable, args };
    const child = spawn(launch.executable, launch.args, {
      cwd: options.cwd,
      env: {
        ...(options.inheritEnv === false ? {} : process.env),
        ...options.env,
        ...("env" in launch ? launch.env : {}),
      },
      windowsHide: true,
      shell: false,
      detached: process.platform !== "win32",
      stdio: [
        options.input === undefined && !options.onStdin ? "ignore" : "pipe",
        "pipe",
        "pipe",
        ...(ownedPosix ? ["pipe" as const] : []),
      ],
    });
    // The liveness channel may close concurrently with cancellation or a failed launch.
    if (ownedPosix) (child.stdio[3] as Writable | null)?.on("error", () => {});
    const stdout: Buffer[] = [],
      stderr: Buffer[] = [];
    let termination = Promise.resolve();
    let fallback: ReturnType<typeof setTimeout> | undefined;
    let truncated = false;
    let size = 0,
      failure: Error | undefined;
    const fail = (error: Error) => {
      if (failure) return;
      failure = error;
      if (ownedPosix) {
        (child.stdio[3] as Writable | null)?.end();
        fallback = setTimeout(() => {
          if (child.pid) termination = terminateProcessTree(child.pid);
        }, 2000);
      } else if (child.pid) termination = terminateProcessTree(child.pid);
    };
    const onAbort = () =>
      fail(new ProcessExecutionError("PROCESS_CANCELLED", "程序执行已取消"));
    options.signal?.addEventListener("abort", onAbort, { once: true });
    const collect = (output: Buffer[]) => (chunk: Buffer) => {
      if (failure) return;
      const limit = options.maxOutputBytes ?? 1024 ** 2;
      if (options.outputLimit === "truncate") {
        const accepted = chunk.subarray(0, Math.max(0, limit - size));
        if (accepted.length) output.push(Buffer.from(accepted));
        size += accepted.length;
        truncated ||= accepted.length < chunk.length;
        return accepted;
      } else {
        size += chunk.length;
        if (size > limit)
          fail(
            new ProcessExecutionError(
              "PROCESS_OUTPUT_LIMIT",
              "程序输出过多，请检查程序路径与文件格式"
            )
          );
        else {
          output.push(chunk);
          return chunk;
        }
      }
    };
    child.stdin?.on("error", (error: NodeJS.ErrnoException) => {
      if (!["EPIPE", "EOF", "ECONNRESET"].includes(error.code ?? ""))
        fail(new Error("写入程序输入失败: " + error.message));
    });
    if (options.input !== undefined) child.stdin?.end(options.input);
    else if (child.stdin && options.onStdin) {
      try {
        options.onStdin(child.stdin);
      } catch (error) {
        fail(error instanceof Error ? error : new Error(String(error)));
      }
    }
    const captureStdout = collect(stdout);
    child.stdout!.on("data", (chunk: Buffer) => {
      const accepted = captureStdout(chunk);
      if (!failure && accepted?.length && options.onStdoutChunk) {
        try {
          options.onStdoutChunk(accepted);
        } catch (error) {
          fail(error instanceof Error ? error : new Error(String(error)));
        }
      }
    });
    child.stderr!.on("data", collect(stderr));
    const timer = setTimeout(
      () => fail(new ProcessExecutionError("PROCESS_TIMEOUT", "程序执行超时")),
      options.timeoutMs
    );
    child.once("error", (error) => {
      clearTimeout(timer);
      if (fallback !== undefined) clearTimeout(fallback);
      options.signal?.removeEventListener("abort", onAbort);
      reject(
        new ProcessExecutionError(
          "PROCESS_START_FAILED",
          "无法启动程序: " + error.message
        )
      );
    });
    child.once("close", async (code) => {
      clearTimeout(timer);
      if (fallback !== undefined) clearTimeout(fallback);
      options.signal?.removeEventListener("abort", onAbort);
      const output: BinaryProcessOutput = {
        stdout: Buffer.concat(stdout),
        stderr: Buffer.concat(stderr),
        exitCode: code,
        ...(options.outputLimit === "truncate" ? { truncated } : {}),
      };
      await termination;
      if (
        !failure &&
        "failureMarker" in launch &&
        output.exitCode === 125 &&
        output.stderr.toString("utf8").startsWith(launch.failureMarker)
      ) {
        output.stderr = output.stderr.subarray(
          Buffer.byteLength(launch.failureMarker)
        );
        failure = new ProcessExecutionError(
          "PROCESS_START_FAILED",
          output.stderr.toString("utf8").trim()
        );
      }
      if (failure) {
        if (failure instanceof ProcessExecutionError) failure.output = output;
        reject(failure);
        return;
      }
      resolve(output);
    });
  });

export const runCapturedProcess: CapturedProcess = async (
  executable,
  args,
  options
) => {
  const output = await runCapturedProcessBytes(executable, args, options);
  return {
    ...output,
    stdout: output.stdout.toString("utf8"),
    stderr: output.stderr.toString("utf8"),
  };
};
