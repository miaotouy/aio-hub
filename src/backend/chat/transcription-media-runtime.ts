// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { ChatContextConfiguration } from "./context-configuration";
import { canonicalPath } from "../../background-runtime/host/file-security";
import { assetPath } from "../../background-runtime/host/asset-path";
import {
  runCapturedProcess,
  type CapturedProcess,
} from "../../background-runtime/host/process-runner";
import { waitForOwnerOperation } from "../../utils/waitForOwnerOperation";
import type { BackgroundContextHostCapabilities } from "../../background-runtime/host/capabilities";
import type { TranscriptionMediaPorts } from "../../tools/transcription/core/ports";

type MediaPorts = Pick<
  TranscriptionMediaPorts,
  | "getFfmpegPath"
  | "stat"
  | "checkFfmpeg"
  | "probeMedia"
  | "runFfmpegPlan"
  | "supportsFileUpload"
>;
interface ScopeOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

/** Private transcription preprocessing. Plans are produced by the shared engines, never accepted over RPC. */
export class ChatTranscriptionMediaRuntime {
  private configuration: ChatContextConfiguration;
  private closing = false;
  private stopping?: Promise<void>;
  private lifetimes = new Set<AbortController>();
  private preparing = new Set<Promise<unknown>>();
  private scopes = new Set<() => Promise<void>>();
  private outputs = new Set<string>();
  constructor(
    root: string,
    private host: Pick<BackgroundContextHostCapabilities, "getAssetRoot">,
    private run: CapturedProcess = runCapturedProcess
  ) {
    this.configuration = new ChatContextConfiguration(root);
  }
  createScope(options: ScopeOptions = {}) {
    if (this.closing)
      return Promise.reject(new Error("后台媒体处理服务正在退出"));
    const timeoutMs = options.timeoutMs ?? 30 * 60 * 1000;
    if (
      !Number.isFinite(timeoutMs) ||
      timeoutMs <= 0 ||
      timeoutMs > 24 * 60 * 60 * 1000
    )
      return Promise.reject(new Error("媒体处理超时设置无效"));
    const lifetime = new AbortController();
    this.lifetimes.add(lifetime);
    const signal = AbortSignal.any([
      lifetime.signal,
      ...(options.signal ? [options.signal] : []),
    ]);
    const opening = (async () => {
      try {
        const [settings, root] = await Promise.all([
          this.configuration.read("app-settings/settings.json", signal),
          waitForOwnerOperation(() => this.host.getAssetRoot(signal), signal),
        ]);
        signal.throwIfAborted();
        if (!path.isAbsolute(root)) throw new Error("资产目录需为绝对路径");
        const environment = settings?.environment as
          { ffmpegPath?: unknown } | undefined;
        const globalPath =
          typeof environment?.ffmpegPath === "string"
            ? environment.ffmpegPath.trim()
            : "";
        const executables = new Set<string>();
        const pending = new Set<Promise<unknown>>();
        let disposed = false,
          disposal: Promise<void> | undefined;
        const check = () => {
          signal.throwIfAborted();
          if (disposed || this.closing)
            throw new Error("后台媒体处理作用域已关闭");
        };
        const track = <T>(operation: () => Promise<T>): Promise<T> => {
          try {
            check();
          } catch (error) {
            return Promise.reject(error);
          }
          const promise = operation();
          pending.add(promise);
          void promise.then(
            () => pending.delete(promise),
            () => pending.delete(promise)
          );
          return promise;
        };
        const checkedPath = async (filename: string) => {
          check();
          if (!path.isAbsolute(filename))
            throw new Error("媒体文件需为绝对路径");
          const resolved = await assetPath(root, path.relative(root, filename));
          check();
          return resolved;
        };
        const executable = (filename: string) => {
          check();
          if (!executables.has(filename))
            throw new Error("媒体程序需来自当前转写配置");
          return filename;
        };
        const env: Record<string, string> = {};
        for (const key of [
          "PATH",
          "Path",
          "SystemRoot",
          "WINDIR",
          "TEMP",
          "TMP",
          "LANG",
          "LC_ALL",
        ])
          if (process.env[key] !== undefined) env[key] = process.env[key]!;
        const execute = (
          filename: string,
          args: string[],
          processTimeout = timeoutMs
        ) =>
          this.run(executable(filename), args, {
            signal,
            timeoutMs: processTimeout,
            cwd: root,
            env,
            inheritEnv: false,
            ownedProcessTree: true,
            maxOutputBytes: 1024 * 1024,
            outputLimit: "truncate",
          });
        const ports: MediaPorts = {
          getFfmpegPath: (privatePath) => {
            check();
            const selected = privatePath?.trim() || globalPath || "ffmpeg";
            if (selected.includes("\0")) throw new Error("FFmpeg 程序路径无效");
            executables.add(selected);
            return selected;
          },
          supportsFileUpload: () => true,
          stat: (filename) =>
            track(async () => {
              const stat = await fs.stat(await checkedPath(filename));
              check();
              if (!stat.isFile()) throw new Error("转写输入需为文件");
              return { size: stat.size };
            }),
          checkFfmpeg: (filename) =>
            track(async () => {
              executable(filename);
              try {
                const output = await execute(
                  filename,
                  ["-version"],
                  Math.min(timeoutMs, 5000)
                );
                check();
                return output.exitCode === 0;
              } catch {
                check();
                return false;
              }
            }),
          probeMedia: (filename, input) =>
            track(async () => {
              const output = await execute(
                filename,
                ["-nostdin", "-hide_banner", "-i", await checkedPath(input)],
                Math.min(timeoutMs, 10000)
              );
              check();
              const match = /Duration:\s*(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/.exec(
                output.stderr
              );
              const duration = match
                ? Number(match[1]) * 3600 +
                  Number(match[2]) * 60 +
                  Number(match[3])
                : undefined;
              return {
                duration,
                hasAudio: /Audio:\s*[^,\s]+/.test(output.stderr),
              };
            }),
          runFfmpegPlan: (_task, source) =>
            track(async () => {
              // Snapshot before the first await; callers cannot replace paths or argv mid-validation.
              const plan = structuredClone(source);
              executable(plan.executable);
              const expected = [
                ...plan.globalArgs,
                ...plan.inputArgs,
                "-i",
                plan.inputPath,
                ...plan.outputArgs,
                plan.outputPath,
              ];
              if (
                !plan.args.length ||
                plan.args.length > 512 ||
                plan.args.some(
                  (arg, i) =>
                    typeof arg !== "string" ||
                    arg.includes("\0") ||
                    arg !== expected[i]
                ) ||
                expected.length !== plan.args.length ||
                plan.args.filter((arg) => arg === "-i").length !== 1
              )
                throw new Error("转写媒体执行计划无效");
              const input = await checkedPath(plan.inputPath),
                output = await checkedPath(plan.outputPath);
              if (
                (await canonicalPath(input)) === (await canonicalPath(output))
              )
                throw new Error("媒体输出需使用独立路径");
              const realOutput = await canonicalPath(output);
              const key =
                process.platform === "win32"
                  ? realOutput.toLowerCase()
                  : realOutput;
              if (this.outputs.has(key))
                throw new Error("该媒体文件正在处理中，请稍后重试");
              this.outputs.add(key);
              const temporary = path.join(
                path.dirname(output),
                `.transcription-${randomUUID()}${path.extname(output)}`
              );
              try {
                await fs.mkdir(path.dirname(output), { recursive: true });
                await checkedPath(temporary);
                const args = [...plan.args];
                args[plan.globalArgs.length + plan.inputArgs.length + 1] =
                  input;
                args[args.length - 1] = temporary;
                const result = await execute(plan.executable, [
                  "-nostdin",
                  ...args,
                ]);
                check();
                if (result.exitCode !== 0)
                  throw new Error(
                    "媒体转换失败，请检查 FFmpeg、编码器和输入文件"
                  );
                const stat = await fs.stat(await checkedPath(temporary));
                if (!stat.isFile() || !stat.size)
                  throw new Error("媒体转换未生成有效文件");
                await checkedPath(output);
                check();
                await fs.rename(temporary, output);
              } finally {
                try {
                  await checkedCleanup();
                } finally {
                  this.outputs.delete(key);
                }
              }
              async function checkedCleanup() {
                // Cancellation still drains cleanup; path confinement remains checked without the cancelled signal.
                await assetPath(root, path.relative(root, temporary));
                await fs.rm(temporary, { force: true });
              }
            }),
        };
        const dispose = () => {
          if (disposal) return disposal;
          disposed = true;
          lifetime.abort();
          return (disposal = Promise.allSettled([...pending]).then(() => {
            this.scopes.delete(dispose);
            this.lifetimes.delete(lifetime);
          }));
        };
        this.scopes.add(dispose);
        return { ports, signal, dispose };
      } catch (error) {
        lifetime.abort();
        this.lifetimes.delete(lifetime);
        throw error;
      }
    })();
    this.preparing.add(opening);
    void opening.then(
      () => this.preparing.delete(opening),
      () => this.preparing.delete(opening)
    );
    return opening;
  }
  shutdown(): Promise<void> {
    if (this.stopping) return this.stopping;
    this.closing = true;
    for (const lifetime of this.lifetimes) lifetime.abort();
    return (this.stopping = (async () => {
      await Promise.allSettled([...this.preparing]);
      await Promise.all([...this.scopes].map((dispose) => dispose()));
    })());
  }
}
