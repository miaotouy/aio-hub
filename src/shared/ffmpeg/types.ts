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

export type ProcessingMode = "video" | "extract_audio" | "convert" | "custom";

export interface FFmpegParams {
  mode: ProcessingMode;
  inputPath: string;
  outputPath: string;
  ffmpegPath: string;
  hwaccel: boolean;

  // 视频参数
  videoEncoder?: string; // libx264, libx265, h264_nvenc, etc.
  preset?: string; // ultrafast, superfast, veryfast, faster, fast, medium, slow, slower, veryslow, placebo
  crf?: number;
  qualityMode?: "quality" | "bitrate" | "size";
  videoBitrate?: string;
  scale?: string; // e.g. "1920:-2"
  fps?: number;
  pixelFormat?: string; // yuv420p, yuv422p, etc.

  // 音频参数
  audioEncoder?: string; // aac, libmp3lame, opus, flac, copy
  audioBitrate?: string;
  sampleRate?: string;
  audioChannels?: number;
  copyCover?: boolean; // 音频提取时保留内嵌封面

  // 其他
  customArgs?: string[]; // 输出作用域参数（`-i` 之后）
  customGlobalArgs?: string[]; // 全局作用域参数（`-i` 之前）
  customInputArgs?: string[]; // 输入前作用域参数（`-i` 之前）
  maxSizeMb?: number; // 仍然保留用于自动计算
  appendParamsToName?: boolean; // 是否将参数信息附加到文件名末尾
  container?: string; // 输出容器扩展名，auto/undefined 时按模式推导

  // 时间裁剪
  trimStart?: number; // 裁剪开始时间（秒）
  trimEnd?: number; // 裁剪结束时间（秒）
  trimMode?: "fast" | "precise"; // fast=流拷贝，precise=重编码
}
