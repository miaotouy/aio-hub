// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import path from "node:path";
import os from "node:os";
import { terminateProcessTree } from "./process-runner";

interface Options {
  cwd?: string;
  env?: Record<string, string> | null;
  encoding?: string;
}
interface Input {
  program: string;
  args?: string | string[];
  options?: Options;
  sidecar?: boolean;
  event?: string;
}
interface Exit {
  code: number | null;
  signal: number | null;
}
interface Entry {
  owner: number;
  child: ChildProcessWithoutNullStreams;
  captured: boolean;
}
export class ShellProcesses {
  private children = new Map<number, Entry>();
  private pendingSidecars = new Set<{ owner: number; active: boolean }>();
  private closing = false;
  constructor(
    private readonly emit: (
      owner: number,
      event: string,
      payload: unknown
    ) => void,
    private readonly resolveSidecar?: (program: string) => Promise<string>
  ) {}
  private launch(input: Input) {
    const text = (value: unknown): string => {
      if (typeof value !== "string" || value.includes("\0"))
        throw Error("程序路径与参数需为有效文本");
      return value;
    };
    const program = text(input.program);
    if (!program) throw Error("请选择要启动的程序");
    const args = (
      typeof input.args === "string" ? [input.args] : (input.args ?? [])
    ).map(text);
    const options = input.options ?? {};
    const encoding = options.encoding ?? "utf-8";
    // Validate before starting the process, then retain split multibyte characters per stream.
    if (encoding !== "raw") new TextDecoder(encoding);
    const env = options.env === null ? {} : { ...process.env, ...options.env };
    const common = {
      cwd: options.cwd === undefined ? undefined : text(options.cwd),
      env,
      windowsHide: true,
      detached: process.platform !== "win32",
    };
    if (process.platform === "win32" && /\.(cmd|bat)$/i.test(program)) {
      // Batch files require cmd.exe. Expand quoted environment values once with delayed expansion off;
      // spaces, %, !, & and other path characters remain literal, not shell syntax.
      for (const value of [program, ...args])
        if (/["\r\n]/.test(value))
          throw Error("批处理程序的路径和参数不能包含引号或换行");
      const names = [
        "AIO_SHELL_PROGRAM",
        ...args.map((_, i) => `AIO_SHELL_ARG_${i}`),
      ];
      const values = [program, ...args];
      const batchEnv = {
        ...env,
        ...Object.fromEntries(names.map((name, i) => [name, values[i]])),
      };
      return {
        child: spawn(
          path.join(process.env.SystemRoot ?? "C:/Windows", "System32/cmd.exe"),
          [
            "/d",
            "/s",
            "/v:off",
            "/c",
            '"' + names.map((name) => `"%${name}%"`).join(" ") + '"',
          ],
          { ...common, env: batchEnv, windowsVerbatimArguments: true }
        ),
        encoding,
      };
    }
    return { child: spawn(program, args, common), encoding };
  }
  async start(owner: number, input: Input, captured = false): Promise<unknown> {
    if (this.closing) throw new Error("应用正在退出");
    const event = input.event;
    if (
      !captured &&
      (typeof event !== "string" ||
        !/^shell:process:[a-f0-9-]{36}$/.test(event))
    )
      throw Error("程序事件标识无效");
    if (input.sidecar) {
      if (!this.resolveSidecar)
        throw Object.assign(
          new Error("应用未注册此 Sidecar 程序：" + input.program),
          { code: "SIDECAR_NOT_REGISTERED" }
        );
      const pending = { owner, active: true };
      this.pendingSidecars.add(pending);
      try {
        const program = await this.resolveSidecar(input.program);
        if (!pending.active || this.closing) throw new Error("程序启动已取消");
        input = { ...input, program, sidecar: false };
      } finally {
        this.pendingSidecars.delete(pending);
      }
    }
    const { child, encoding } = this.launch(input);
    if (child.pid) this.children.set(child.pid, { owner, child, captured });
    return new Promise((resolve, reject) => {
      let started = false,
        ownerActive = true,
        failure: Error | undefined,
        total = 0;
      const stdout: Buffer[] = [],
        stderr: Buffer[] = [];
      const send = (type: string, payload: unknown) => {
        if (
          ownerActive &&
          event &&
          (type === "close" || this.children.get(child.pid!)?.owner === owner)
        )
          this.emit(owner, event, { type, payload });
      };
      const pipe = (stream: "stdout" | "stderr", chunks: Buffer[]) => {
        const decoder =
          encoding === "raw" ? undefined : new TextDecoder(encoding);
        let pending = "";
        const lines = (value: string, final = false) => {
          pending += value;
          const parts = pending.split("\n");
          pending = parts.pop()!;
          for (const part of parts) send(stream, part.replace(/\r$/, ""));
          if (final && pending) send(stream, pending.replace(/\r$/, ""));
        };
        child[stream].on("data", (chunk: Buffer) => {
          if (captured) {
            total += chunk.length;
            if (total > 8 * 1024 * 1024) {
              failure ??= Error("程序输出超过 8 MiB，请使用流式读取");
              void terminateProcessTree(child.pid!);
            } else chunks.push(chunk);
          } else if (decoder) lines(decoder.decode(chunk, { stream: true }));
          else send(stream, Array.from(chunk));
        });
        child[stream].once("end", () => {
          if (!captured && decoder) lines(decoder.decode(), true);
        });
      };
      pipe("stdout", stdout);
      pipe("stderr", stderr);
      child.stdin.on("error", (error) => {
        if (started) send("error", error.message);
      });
      child.once("spawn", () => {
        started = true;
        if (!captured) resolve(child.pid!);
      });
      child.once("error", (error) => {
        failure = error;
        if (!started || captured) reject(error);
        else send("error", error.message);
      });
      child.once("close", (code, signal) => {
        ownerActive = this.children.get(child.pid!)?.owner === owner;
        this.children.delete(child.pid!);
        const exit: Exit = {
          code,
          signal: signal ? (os.constants.signals[signal] ?? null) : null,
        };
        if (captured) {
          if (failure) reject(failure);
          else {
            const output = (chunks: Buffer[]) =>
              encoding === "raw"
                ? Array.from(Buffer.concat(chunks))
                : new TextDecoder(encoding).decode(Buffer.concat(chunks));
            resolve({
              ...exit,
              stdout: output(stdout),
              stderr: output(stderr),
            });
          }
        } else send("close", exit);
      });
      if (captured) child.stdin.end();
    });
  }
  private own(owner: number, pid: number) {
    const entry = this.children.get(pid);
    if (!entry || entry.owner !== owner)
      throw Error("程序已退出或由其他窗口启动");
    return entry;
  }
  async write(owner: number, pid: number, value: unknown): Promise<void> {
    const { child } = this.own(owner, pid);
    const data =
      typeof value === "string"
        ? value
        : Array.isArray(value) &&
            value.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)
          ? Buffer.from(value)
          : undefined;
    if (data === undefined) throw Error("程序输入需为文本或字节数组");
    await new Promise<void>((resolve, reject) =>
      child.stdin.write(data, (error) => (error ? reject(error) : resolve()))
    );
  }
  async kill(owner: number, pid: number): Promise<void> {
    const { child } = this.own(owner, pid);
    await terminateProcessTree(child.pid!);
  }
  disposeOwner(owner: number): void {
    for (const pending of this.pendingSidecars)
      if (pending.owner === owner) pending.active = false;
    for (const [pid, entry] of this.children) {
      if (entry.owner !== owner) continue;
      if (entry.captured) void terminateProcessTree(pid);
      // User-launched editors outlive the source document, as with the native shell plugin.
      entry.child.stdin.end();
      this.children.delete(pid);
    }
  }
  shutdown(): void {
    this.closing = true;
    for (const pending of this.pendingSidecars) pending.active = false;
    for (const owner of new Set(
      [...this.children.values()].map((entry) => entry.owner)
    ))
      this.disposeOwner(owner);
  }
}
