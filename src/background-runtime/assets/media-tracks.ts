// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import { mediaContainer, mediaMimeHint } from "../../shared/media-formats";
import { runCapturedProcess } from "../host/process-runner";

// ISO BMFF 的 ftyp 只标识容器。沿 moov/trak/mdia/hdlr 读取轨道类型，
// 跳过 mdat 和封面元数据，也适用于 moov 位于文件尾部的录音。
async function mp4Kind(filename: string) {
  const file = await fs.open(filename, "r");
  try {
    const header = Buffer.alloc(16);
    const levels = ["moov", "trak", "mdia", "hdlr"];
    const tracks = new Set<string>();
    let remaining = 1024;
    async function scan(
      start: number,
      end: number,
      depth: number
    ): Promise<boolean> {
      let found = false;
      let offset = start;
      while (offset < end) {
        if (--remaining < 0 || offset + 8 > end) return false;
        const { bytesRead } = await file.read(header, 0, 16, offset);
        if (bytesRead < 8) return false;
        const size = header.readUInt32BE(0);
        const kind = header.toString("ascii", 4, 8);
        const data = offset + (size === 1 ? 16 : 8);
        if (size === 1 && bytesRead < 16) return false;
        const next =
          size === 0
            ? end
            : offset + (size === 1 ? Number(header.readBigUInt64BE(8)) : size);
        if (next < data || next > end) return false;
        if (kind === levels[depth]) {
          found = true;
          if (kind === "hdlr") {
            if (
              data + 12 > next ||
              (await file.read(header, 0, 4, data + 8)).bytesRead !== 4
            )
              return false;
            tracks.add(header.toString("ascii", 0, 4));
          } else if (!(await scan(data, next, depth + 1))) return false;
          if (kind === "moov") return true;
        }
        offset = next;
      }
      return found;
    }
    if (!(await scan(0, (await file.stat()).size, 0))) return;
    if (tracks.has("vide")) return "video";
    if (tracks.has("soun")) return "audio";
  } finally {
    await file.close();
  }
}

// 仅允许本地、自包含媒体，避免解复用器跟随播放列表或外部地址。
export function localMediaInput(filename: string) {
  return [
    "-protocol_whitelist",
    "file",
    "-format_whitelist",
    "mov,matroska,webm,avi,mpeg,mpegts,flv,asf,ogg,h264,hevc",
    "-i",
    filename,
  ];
}

interface Stream {
  codec_type: string;
  disposition?: { attached_pic?: number };
}

export function isVideoTrack(stream: Stream) {
  return stream.codec_type === "video" && !stream.disposition?.attached_pic;
}

async function probeKind(filename: string, ffprobe: string) {
  const result = await runCapturedProcess(
    ffprobe,
    [
      "-v",
      "error",
      "-show_entries",
      "stream=codec_type:stream_disposition=attached_pic",
      "-of",
      "json",
      ...localMediaInput(filename),
    ],
    { timeoutMs: 5000, maxOutputBytes: 64 * 1024 }
  );
  if (result.exitCode !== 0) return;
  const { streams } = JSON.parse(result.stdout) as { streams: Stream[] };
  if (streams.some(isVideoTrack)) return "video";
  if (streams.some((s) => s.codec_type === "audio")) return "audio";
}

export async function resolveMediaMime(
  filename: string,
  mime: string,
  ffprobe = "ffprobe",
  name = filename
) {
  const container = mediaContainer(mime);
  if (!container) {
    if (mime === "audio/mpeg" && /\.mp2$/i.test(name)) return "audio/mp2";
    if (mime === "audio/vnd.dolby.dd-raw")
      return /\.eac3$/i.test(name) ? "audio/eac3" : "audio/ac3";
    return mime;
  }
  try {
    const kind = container.iso
      ? await mp4Kind(filename)
      : await probeKind(filename, ffprobe);
    if (kind) {
      // 保留原有容器子类型与 codecs 参数，只有类别冲突时才替换。
      return mime.startsWith(kind + "/") ? mime : container[kind];
    }
  } catch {
    // 缺少探测工具或文件残缺时继续采用已知容器信息。
  }
  const hint = mediaMimeHint(name);
  return hint &&
    mediaContainer(hint)?.audio === container.audio &&
    /\.(mka|weba|m4a|m4b|m4r|alac|wma|oga|opus|spx|ogv|wmv)$/i.test(name)
    ? hint
    : mime;
}
