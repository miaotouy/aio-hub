// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import type { JsonValue } from "@aiohub/llm-core";
import { assetPath } from "../../background-runtime/host/asset-path";
import type { BackgroundContextHostCapabilities } from "../../background-runtime/host/capabilities";
import {
  runCapturedProcessBytes,
  ProcessExecutionError,
} from "../../background-runtime/host/process-runner";
import type {
  OpenVideo,
  VideoSegment,
} from "../../llm-apis/adapters/openai/responses-video";
import type { EnvironmentSettings } from "../../shared/runtime/environment";
import { ChatContextConfiguration } from "./context-configuration";

type Item = Record<string, JsonValue>;
const object = (v: JsonValue): v is Item =>
  !!v && typeof v === "object" && !Array.isArray(v);
const positive = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v) && v > 0;
const dimension = (v: unknown): v is number =>
  positive(v) && Number.isInteger(v) && v <= 16384;
const smaller =
  "Request a shorter interval, lower frame rate or smaller frame size.";
const framePrefix = "data:image/jpeg;base64,";
const audioPrefix = "data:audio/wav;base64,";

function frameFilter(frames: JsonValue, width: number, height: number) {
  if (!object(frames) || !positive(frames.fps) || frames.fps > 240) return;
  const { fps, crop, size } = frames;
  const filters = [`fps=${fps}:start_time=0:round=up:eof_action=pass`];
  if (crop != null) {
    if (
      !object(crop) ||
      !dimension(crop.width) ||
      !dimension(crop.height) ||
      typeof crop.x !== "number" ||
      !Number.isInteger(crop.x) ||
      crop.x < 0 ||
      crop.x + crop.width > width ||
      typeof crop.y !== "number" ||
      !Number.isInteger(crop.y) ||
      crop.y < 0 ||
      crop.y + crop.height > height
    )
      return;
    filters.push(
      `crop=${crop.width}:${crop.height}:${crop.x}:${crop.y}:exact=1`
    );
    width = crop.width;
    height = crop.height;
  }
  if (size != null) {
    if (!object(size) || !dimension(size.width) || !dimension(size.height))
      return;
    width = size.width;
    height = size.height;
    filters.push(`scale=${width}:${height}`);
  }
  if (width * height > 16_777_216) return;
  return { fps, filter: filters.join(",") };
}

async function decode(
  program: string,
  args: string[],
  signal?: AbortSignal,
  maxOutputBytes = 1024 * 1024
) {
  const result = await runCapturedProcessBytes(
    program,
    ["-v", "error", ...args],
    { signal, timeoutMs: 60_000, maxOutputBytes }
  );
  if (result.exitCode !== 0) throw new Error("视频解码失败");
  return result.stdout;
}

async function probe(ffprobe: string, input: string[], signal?: AbortSignal) {
  const bytes = await decode(
    ffprobe,
    [
      "-show_entries",
      "format=duration:stream=codec_type,width,height,avg_frame_rate,r_frame_rate,duration:stream_side_data=rotation:stream_disposition=attached_pic",
      "-of",
      "json",
      ...input,
    ],
    signal
  );
  const { streams, format } = JSON.parse(bytes.toString("utf8"));
  const video = streams.find(
    (s: { codec_type: string; disposition?: { attached_pic?: number } }) =>
      s.codec_type === "video" && !s.disposition?.attached_pic
  );
  const rate = (value: string) => {
    const [n, d] = value.split("/").map(Number);
    return n / d;
  };
  const source_fps = rate(video.avg_frame_rate) || rate(video.r_frame_rate);
  const duration_seconds = Number(video.duration ?? format.duration);
  const rotation =
    video.side_data_list?.find((s: { rotation?: number }) => s.rotation != null)
      ?.rotation ?? 0;
  const rotated = Math.abs(rotation) % 180 === 90;
  const width = Number(rotated ? video.height : video.width);
  const height = Number(rotated ? video.width : video.height);
  if (
    !dimension(width) ||
    !dimension(height) ||
    !positive(duration_seconds) ||
    !positive(source_fps)
  )
    throw new Error("视频元数据无效");
  return {
    width,
    height,
    source_fps,
    duration_seconds,
    has_audio: streams.some(
      (s: { codec_type: string }) => s.codec_type === "audio"
    ) as boolean,
  };
}

async function readSegment(
  call: Item,
  remaining: number,
  metadata: Awaited<ReturnType<typeof probe>>,
  ffmpeg: string,
  input: string[],
  signal?: AbortSignal
) {
  const { start_seconds: start, end_seconds, modalities } = call;
  if (
    typeof start !== "number" ||
    !Number.isFinite(start) ||
    start < 0 ||
    !positive(end_seconds) ||
    !Array.isArray(modalities)
  )
    return "Specify a valid interval and modalities.";
  const end = Math.min(end_seconds, metadata.duration_seconds);
  if (end <= start) return "The requested interval is outside this video.";
  const base = ["-nostdin", "-ss", String(start), ...input];
  const result: VideoSegment = {};
  const limit = () => Math.max(1, Math.floor(remaining * 0.75));
  if (modalities.includes("frames")) {
    const sampling = frameFilter(call.frames, metadata.width, metadata.height);
    if (!sampling) return "Invalid frame rate, crop or output size.";
    const { fps, filter } = sampling;
    const count = Math.ceil((end - start) * fps - 1e-9);
    if (count < 1 || count > 512 || remaining <= 0) return smaller;
    const bytes = await decode(
      ffmpeg,
      [
        ...base,
        "-map",
        "0:V:0",
        "-vf",
        filter,
        "-frames:v",
        String(count),
        "-c:v",
        "mjpeg",
        "-q:v",
        "3",
        "-f",
        "image2pipe",
        "pipe:1",
      ],
      signal,
      limit()
    );
    const frames: NonNullable<typeof result.frames> = [];
    // FFmpeg emits consecutive JPEGs, with no per-frame container header.
    const eoi = Buffer.from([0xff, 0xd9]);
    for (let offset = 0; offset < bytes.length;) {
      const last = bytes.indexOf(eoi, offset);
      if (last < 0) return "Could not decode complete frames.";
      const timestamp_seconds = start + frames.length / fps;
      if (timestamp_seconds >= end) break;
      const image_url =
        framePrefix + bytes.toString("base64", offset, last + 2);
      remaining -= image_url.length + 80;
      if (remaining < 0) return smaller;
      frames.push({ timestamp_seconds, image_url });
      offset = last + 2;
    }
    if (frames.length) result.frames = frames;
  }
  if (
    modalities.includes("audio") &&
    metadata.has_audio &&
    end - start >= 0.0125
  ) {
    if ((end - start) * 32000 + 44 > limit()) return smaller;
    const wav = await decode(
      ffmpeg,
      [
        ...base,
        "-map",
        "0:a:0",
        "-t",
        String(end - start),
        "-ac",
        "1",
        "-ar",
        "16000",
        "-c:a",
        "pcm_s16le",
        "-bitexact",
        "-f",
        "wav",
        "pipe:1",
      ],
      signal,
      limit()
    );
    // A pipe is non-seekable, so finish the RIFF sizes after FFmpeg exits.
    const data = wav.indexOf("data");
    if (data >= 0 && wav.length - data - 8 >= 400) {
      wav.writeUInt32LE(wav.length - 8, 4);
      wav.writeUInt32LE(wav.length - data - 8, data + 4);
      result.audio = {
        start_seconds: start,
        audio_url: audioPrefix + wav.toString("base64"),
      };
      if (result.audio.audio_url.length > remaining) return smaller;
    }
  }
  return result.frames || result.audio
    ? result
    : "No requested media available in this interval.";
}

export function createVideoReader(
  root: string,
  host?: Pick<
    BackgroundContextHostCapabilities,
    "getAssetRoot" | "getAssetById"
  >
): OpenVideo {
  return async (source, signal) => {
    const settings = await new ChatContextConfiguration(root).read(
      "app-settings/settings.json",
      signal
    );
    const env = settings?.environment as EnvironmentSettings | undefined;
    const ffmpeg = env?.ffmpegPath?.trim() || "ffmpeg";
    const ffprobe = env?.ffprobePath?.trim() || "ffprobe";
    let directory: string | undefined;
    const dispose = async () => {
      if (directory) await fs.rm(directory, { recursive: true, force: true });
    };
    try {
      let filename: string;
      if (source.type === "video_asset") {
        const asset = await host?.getAssetById?.(source.assetId, signal);
        if (!host || asset?.type !== "video" || !asset.path)
          throw new Error("视频资产不可用");
        filename = await assetPath(await host.getAssetRoot(signal), asset.path);
      } else if (source.type === "base64") {
        const parent = path.join(root, "temp", "responses-video");
        await fs.mkdir(parent, { recursive: true });
        directory = await fs.mkdtemp(path.join(parent, "input-"));
        filename = path.join(directory, "video");
        const bytes =
          typeof source.data === "string"
            ? Buffer.from(source.data.replace(/^data:[^,]+,/, ""), "base64")
            : new Uint8Array(source.data);
        await fs.writeFile(filename, bytes, { signal });
      } else throw new Error("需要本地视频附件");
      // Restrict demuxing to self-contained media; never follow playlists or remote URLs.
      const input = [
        "-protocol_whitelist",
        "file",
        "-format_whitelist",
        "mov,matroska,webm,avi,mpeg,mpegts,flv,asf,ogg,h264,hevc",
        "-i",
        filename,
      ];
      const metadata = await probe(ffprobe, input, signal);
      return {
        metadata,
        dispose,
        async read(call, remaining) {
          try {
            return await readSegment(
              call,
              remaining,
              metadata,
              ffmpeg,
              input,
              signal
            );
          } catch (error) {
            signal?.throwIfAborted();
            if (
              error instanceof ProcessExecutionError &&
              error.code === "PROCESS_START_FAILED"
            )
              throw new Error("无法启动 FFmpeg，请检查设置中的程序路径");
            return error instanceof ProcessExecutionError &&
              error.code === "PROCESS_OUTPUT_LIMIT"
              ? smaller
              : "Could not decode the requested segment. Try a different interval.";
          }
        },
      };
    } catch {
      await dispose();
      signal?.throwIfAborted();
      throw new Error("无法读取本地视频，请检查附件和设置中的 FFprobe 路径");
    }
  };
}
