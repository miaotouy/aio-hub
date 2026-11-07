// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ChatTranscriptionMediaRuntime } from "./transcription-media-runtime";
import { buildExecutionPlan } from "../../tools/ffmpeg-tools/utils/executionPlan";
import type { CapturedProcess } from "../../background-runtime/host/process-runner";
import type { TranscriptionTask } from "../../tools/transcription/types";
let root: string, assets: string, runtime: ChatTranscriptionMediaRuntime;
const task = { id: "task" } as TranscriptionTask;
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-transcription-media-"));
  assets = path.join(root, "assets");
  await fs.mkdir(assets);
  await fs.mkdir(path.join(root, "app-settings"));
  await fs.writeFile(
    path.join(root, "app-settings/settings.json"),
    JSON.stringify({ environment: { ffmpegPath: "saved-ffmpeg" } })
  );
  await fs.writeFile(path.join(assets, "original.mp3"), "input");
});
afterEach(async () => {
  await runtime?.shutdown();
  const directory = path.resolve(root),
    temp = path.resolve(os.tmpdir()),
    relative = path.relative(temp, directory);
  if (relative && !relative.startsWith("..") && !path.isAbsolute(relative))
    await fs.rm(directory, { recursive: true, force: true });
});
function plan(executable: string, output = "original.mp3_stt.wav") {
  return buildExecutionPlan({
    mode: "extract_audio",
    hwaccel: false,
    ffmpegPath: executable,
    inputPath: path.join(assets, "original.mp3"),
    outputPath: path.join(assets, output),
    audioEncoder: "pcm_s16le",
  });
}
it("uses saved/private FFmpeg paths and publishes only complete converted files", async () => {
  const run = vi.fn<CapturedProcess>(async (_file, args, options) => {
    expect(options).toMatchObject({
      inheritEnv: false,
      ownedProcessTree: true,
      cwd: assets,
    });
    if (args.includes("-version"))
      return { exitCode: 0, stdout: "FFmpeg", stderr: "" };
    if (args.length === 4)
      return {
        exitCode: 1,
        stdout: "",
        stderr:
          "Duration: 00:01:02.50, start: 0\nStream #0:0: Audio: aac, 48000 Hz",
      };
    await fs.writeFile(args[args.length - 1], "complete output");
    return { exitCode: 0, stdout: "", stderr: "" };
  });
  runtime = new ChatTranscriptionMediaRuntime(
    root,
    { getAssetRoot: async () => assets },
    run
  );
  const scope = await runtime.createScope(),
    ports = scope.ports;
  expect(ports.getFfmpegPath()).toBe("saved-ffmpeg");
  expect(ports.getFfmpegPath(" custom-ffmpeg ")).toBe("custom-ffmpeg");
  expect(await ports.checkFfmpeg("saved-ffmpeg")).toBe(true);
  expect(
    await ports.probeMedia("saved-ffmpeg", path.join(assets, "original.mp3"))
  ).toEqual({ duration: 62.5, hasAudio: true });
  await ports.runFfmpegPlan(task, plan("custom-ffmpeg"));
  expect(
    await fs.readFile(path.join(assets, "original.mp3_stt.wav"), "utf8")
  ).toBe("complete output");
  expect(await fs.readdir(assets)).toEqual([
    "original.mp3",
    "original.mp3_stt.wav",
  ]);
  expect(run.mock.calls[run.mock.calls.length - 1]?.[1]).toEqual(
    expect.arrayContaining([
      "-nostdin",
      "-i",
      path.join(assets, "original.mp3"),
    ])
  );
  expect(run.mock.calls[run.mock.calls.length - 1]?.[1].slice(-1)[0]).not.toBe(
    path.join(assets, "original.mp3_stt.wav")
  );
  await scope.dispose();
  await expect(ports.stat(path.join(assets, "original.mp3"))).rejects.toThrow();
});
it("confines reads/writes to assets including symlink ancestors before executing a plan", async () => {
  const run = vi.fn<CapturedProcess>();
  runtime = new ChatTranscriptionMediaRuntime(
    root,
    { getAssetRoot: async () => assets },
    run
  );
  const { ports } = await runtime.createScope();
  const executable = ports.getFfmpegPath();
  await expect(ports.stat(path.join(root, "settings.json"))).rejects.toThrow();
  await expect(
    ports.probeMedia(executable, path.join(root, "settings.json"))
  ).rejects.toThrow();
  await expect(
    ports.runFfmpegPlan(task, plan(executable, "../outside.wav"))
  ).rejects.toThrow();
  await fs.symlink(
    root,
    path.join(assets, "escape"),
    process.platform === "win32" ? "junction" : "dir"
  );
  await expect(
    ports.stat(path.join(assets, "escape/settings.json"))
  ).rejects.toThrow();
  await expect(
    ports.runFfmpegPlan(task, plan(executable, "escape/out.wav"))
  ).rejects.toThrow();
  expect(run).not.toHaveBeenCalled();
});
it("cancellation drains the owned process and staging cleanup, preserving prior results and sibling scopes", async () => {
  const started = deferred(),
    exited = deferred(),
    finish = deferred();
  const run = vi.fn<CapturedProcess>(async (_file, args, options) => {
    if (args.includes("-version"))
      return { exitCode: 0, stdout: "", stderr: "" };
    await fs.writeFile(args[args.length - 1], "partial");
    options.signal!.addEventListener("abort", () => exited.resolve(), {
      once: true,
    });
    started.resolve();
    await finish.promise;
    options.signal!.throwIfAborted();
    return { exitCode: 0, stdout: "", stderr: "" };
  });
  runtime = new ChatTranscriptionMediaRuntime(
    root,
    { getAssetRoot: async () => assets },
    run
  );
  const first = await runtime.createScope(),
    sibling = await runtime.createScope();
  const target = path.join(assets, "original.mp3_stt.wav");
  await fs.writeFile(target, "previous complete output");
  const work = first.ports.runFfmpegPlan(
    task,
    plan(first.ports.getFfmpegPath())
  );
  const rejected = expect(work).rejects.toThrow();
  await started.promise;
  await expect(
    sibling.ports.runFfmpegPlan(task, plan(sibling.ports.getFfmpegPath()))
  ).rejects.toThrow("正在处理中");
  let disposed = false;
  const disposal = first.dispose().then(() => {
    disposed = true;
  });
  await exited.promise;
  expect(disposed).toBe(false);
  expect(await fs.readFile(target, "utf8")).toBe("previous complete output");
  expect(await sibling.ports.checkFfmpeg(sibling.ports.getFfmpegPath())).toBe(
    true
  );
  finish.resolve();
  await Promise.all([rejected, disposal]);
  expect(await fs.readdir(assets)).toEqual([
    "original.mp3",
    "original.mp3_stt.wav",
  ]);
  expect(await fs.readFile(target, "utf8")).toBe("previous complete output");
  await runtime.shutdown();
  await expect(runtime.createScope()).rejects.toThrow();
});
it("failed conversion removes staging data and leaves the previous result available", async () => {
  runtime = new ChatTranscriptionMediaRuntime(
    root,
    { getAssetRoot: async () => assets },
    async (_file, args) => {
      await fs.writeFile(args[args.length - 1], "partial");
      return { exitCode: 1, stdout: "", stderr: "encoder unavailable" };
    }
  );
  const scope = await runtime.createScope();
  await fs.writeFile(path.join(assets, "original.mp3_stt.wav"), "previous");
  await expect(
    scope.ports.runFfmpegPlan(task, plan(scope.ports.getFfmpegPath()))
  ).rejects.toThrow("媒体转换失败");
  expect(
    await fs.readFile(path.join(assets, "original.mp3_stt.wav"), "utf8")
  ).toBe("previous");
  expect(await fs.readdir(assets)).toEqual([
    "original.mp3",
    "original.mp3_stt.wav",
  ]);
});
