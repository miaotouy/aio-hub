// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

// 文件名只用于导入前的占位和探测失败时的提示。.ts 默认保留给 TypeScript。
export const MEDIA_MIME_BY_EXTENSION: Record<string, string> = {
  mp3: "audio/mpeg",
  mp2: "audio/mp2",
  wav: "audio/wav",
  wave: "audio/wav",
  ogg: "audio/ogg",
  oga: "audio/ogg",
  opus: "audio/ogg",
  spx: "audio/ogg",
  flac: "audio/flac",
  aac: "audio/aac",
  adts: "audio/aac",
  m4a: "audio/mp4",
  m4b: "audio/mp4",
  m4r: "audio/mp4",
  alac: "audio/mp4",
  mka: "audio/matroska",
  weba: "audio/webm",
  wma: "audio/x-ms-wma",
  aiff: "audio/aiff",
  aif: "audio/aiff",
  aifc: "audio/aiff",
  amr: "audio/amr",
  awb: "audio/amr-wb",
  ac3: "audio/ac3",
  eac3: "audio/eac3",
  dts: "audio/vnd.dts",
  au: "audio/basic",
  snd: "audio/basic",
  caf: "audio/x-caf",
  wv: "audio/wavpack",
  tta: "audio/x-tta",
  ape: "audio/ape",
  mid: "audio/midi",
  midi: "audio/midi",
  mp4: "video/mp4",
  m4v: "video/mp4",
  m4s: "video/iso.segment",
  webm: "video/webm",
  avi: "video/x-msvideo",
  mov: "video/quicktime",
  mkv: "video/x-matroska",
  flv: "video/x-flv",
  wmv: "video/x-ms-wmv",
  asf: "video/x-ms-asf",
  ogv: "video/ogg",
  mpg: "video/mpeg",
  mpeg: "video/mpeg",
  vob: "video/mpeg",
  m2ts: "video/mp2t",
  mts: "video/mp2t",
  "3gp": "video/3gpp",
  "3g2": "video/3gpp2",
};

export function mediaMimeHint(filename: string) {
  const ext = filename.slice(filename.lastIndexOf(".") + 1).toLowerCase();
  return Object.hasOwn(MEDIA_MIME_BY_EXTENSION, ext)
    ? MEDIA_MIME_BY_EXTENSION[ext]
    : undefined;
}

// 同一容器可能由 file-type、系统或旧版资产库标记为不同的 MIME。
const containers = new Map<
  string,
  { audio: string; video: string; iso: boolean }
>();
function container(
  audio: string,
  video: string,
  aliases: string[],
  iso = false
) {
  for (const mime of [audio, video, ...aliases])
    containers.set(mime, { audio, video, iso });
}
container(
  "audio/mp4",
  "video/mp4",
  [
    "video/iso.segment",
    "audio/iso.segment",
    "application/mp4",
    "audio/x-m4a",
    "audio/m4a",
    "video/quicktime",
    "video/x-m4v",
  ],
  true
);
container("audio/3gpp", "video/3gpp", [], true);
container("audio/3gpp2", "video/3gpp2", [], true);
container("audio/webm", "video/webm", []);
container("audio/matroska", "video/matroska", [
  "audio/x-matroska",
  "video/x-matroska",
]);
container("audio/ogg", "video/ogg", ["application/ogg"]);
container("audio/x-ms-asf", "video/x-ms-asf", [
  "video/x-ms-wmv",
  "audio/x-ms-wma",
  "application/vnd.ms-asf",
]);
container("audio/vnd.avi", "video/vnd.avi", ["video/x-msvideo", "video/avi"]);
container("audio/x-flv", "video/x-flv", []);
container("audio/mp2t", "video/mp2t", []);
container("audio/mp1s", "video/mp1s", ["video/mpeg"]);
container("audio/mp2p", "video/mp2p", []);

export function mediaContainer(mime: string) {
  return containers.get(mime?.split(";", 1)[0].trim().toLowerCase());
}

export function needsMediaCheck(mime: string, name: string) {
  return (
    !!mediaContainer(mime) ||
    (mime === "application/octet-stream" && !!mediaMimeHint(name)) ||
    (mime === "audio/mpeg" && /\.mp2$/i.test(name)) ||
    mime === "audio/vnd.dolby.dd-raw"
  );
}
