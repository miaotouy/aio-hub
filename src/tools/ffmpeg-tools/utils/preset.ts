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

import type { FFmpegParams } from "../../../shared/ffmpeg/types";

const presetParamKeys = [
  "mode",
  "hwaccel",
  "videoEncoder",
  "preset",
  "crf",
  "qualityMode",
  "container",
  "videoBitrate",
  "scale",
  "fps",
  "pixelFormat",
  "audioEncoder",
  "copyCover",
  "audioBitrate",
  "sampleRate",
  "audioChannels",
  "customArgs",
  "customGlobalArgs",
  "customInputArgs",
  "maxSizeMb",
  "appendParamsToName",
  "trimStart",
  "trimEnd",
  "trimMode",
] as const satisfies readonly (keyof FFmpegParams)[];

/**
 * 将预设的配置快照应用到当前参数，不覆盖输入、输出和 FFmpeg 可执行文件等运行时字段。
 */
export function applyPresetParams(
  params: FFmpegParams,
  presetParams: Partial<FFmpegParams>
) {
  // 视频预设应作为完整快照：先移除会改变编码、画质或尺寸的旧值，
  // 再应用预设实际定义的参数，避免 CRF、码率、缩放等状态残留。
  if (presetParams.mode === "video" || presetParams.mode === "convert") {
    params.container = undefined;
    params.videoEncoder = undefined;
    params.preset = undefined;
    params.crf = undefined;
    params.qualityMode = undefined;
    params.videoBitrate = undefined;
    params.scale = undefined;
    params.fps = undefined;
    params.pixelFormat = undefined;
    params.maxSizeMb = undefined;
  }

  if (presetParams.mode === "extract_audio") {
    params.container = undefined;
    params.copyCover = true;
    params.audioBitrate = undefined;
    params.sampleRate = undefined;
    params.audioChannels = undefined;
  }
  for (const key of presetParamKeys) {
    if (Object.prototype.hasOwnProperty.call(presetParams, key)) {
      Object.assign(params, { [key]: presetParams[key] });
    }
  }
}
