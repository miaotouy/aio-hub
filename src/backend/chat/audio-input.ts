// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import { runCapturedProcessBytes } from "../../background-runtime/host/process-runner";
import type { ChatContextConfiguration } from "./context-configuration";
import type { EnvironmentSettings } from "../../shared/runtime/environment";

// 使用已授权读取的快照。文件尾含 moov 的 M4A 需要可寻址的输入。
export async function convertAudioToMp3(
  buffer: ArrayBuffer,
  root: string,
  configuration: Pick<ChatContextConfiguration, "read">,
  signal?: AbortSignal
) {
  const settings = await configuration.read(
    "app-settings/settings.json",
    signal
  );
  const environment = settings?.environment as EnvironmentSettings | undefined;
  const parent = path.join(root, "temp", "chat-audio");
  await fs.mkdir(parent, { recursive: true });
  const directory = await fs.mkdtemp(path.join(parent, "input-"));
  try {
    const file = path.join(directory, "audio");
    await fs.writeFile(file, new Uint8Array(buffer), { signal });
    const result = await runCapturedProcessBytes(
      environment?.ffmpegPath?.trim() || "ffmpeg",
      [
        "-v",
        "error",
        "-xerror",
        "-protocol_whitelist",
        "file",
        "-format_whitelist",
        "matroska,webm,asf,avi,flv,mpeg,mpegts,mp3,mov,aac,ogg,flac,ac3,eac3,dts,aiff,au,caf,wv,tta,ape,amr",
        "-i",
        file,
        "-map",
        "0:a:0",
        "-map_metadata",
        "-1",
        "-c:a",
        "libmp3lame",
        "-b:a",
        "128k",
        "-f",
        "mp3",
        "pipe:1",
      ],
      { signal, timeoutMs: 60000, maxOutputBytes: 64 * 1024 ** 2 }
    );
    if (result.exitCode !== 0 || !result.stdout.length)
      throw new Error("FFmpeg 未能解码音频");
    return result.stdout;
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}
