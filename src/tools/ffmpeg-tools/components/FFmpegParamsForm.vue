<!--
  Copyright 2025-2026 miaotouy(Github@miaotouy)

  Licensed under the Apache License, Version 2.0 (the "License");
  you may not use this file except in compliance with the License.
  You may obtain a copy of the License at

      http://www.apache.org/licenses/LICENSE-2.0

  Unless required by applicable law or agreed to in writing, software
  distributed under the License is distributed on an "AS IS" BASIS,
  WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
  See the License for the specific language governing permissions and
  limitations under the License.
-->

<template>
  <el-form :model="params" label-position="top" class="params-form">
    <el-form-item label="处理模式" class="mode-select">
      <el-radio-group
        v-model="params.mode"
        class="mode-group"
        @change="handleModeChange"
      >
        <el-radio-button value="video">视频</el-radio-button>
        <el-radio-button value="extract_audio">音频</el-radio-button>
        <el-radio-button value="convert">转换</el-radio-button>
        <el-radio-button value="custom">自定义</el-radio-button>
      </el-radio-group>
    </el-form-item>

    <el-form-item
      v-if="params.mode !== 'custom'"
      label="输出容器"
      class="container-select"
    >
      <el-select
        v-model="container"
        placeholder="自动"
        @change="onContainerChange"
      >
        <el-option
          v-for="option in containerOptions"
          :key="option.value"
          :label="option.label"
          :value="option.value"
        />
      </el-select>
    </el-form-item>

    <!-- 自定义命令模式 -->
    <template v-if="params.mode === 'custom'">
      <el-divider content-position="left">自定义命令</el-divider>
      <FFmpegCustomCommand
        :params="params"
        @save-as-preset="emit('save-as-preset')"
      />

      <el-divider content-position="left">通用选项</el-divider>
      <div class="advanced-options">
        <div class="switch-row">
          <span>硬件加速 (解码)</span>
          <el-switch v-model="params.hwaccel" />
        </div>
        <div class="switch-row">
          <span>智能命名 (将参数附加到文件名)</span>
          <el-switch v-model="params.appendParamsToName" />
        </div>
      </div>
    </template>

    <!-- 视频配置区 -->
    <template
      v-if="params.mode !== 'extract_audio' && params.mode !== 'custom'"
    >
      <el-divider content-position="left">视频配置</el-divider>

      <!-- 简单模式：质量预设 -->
      <template v-if="!isProfessional">
        <el-form-item label="编码设备">
          <el-select
            v-model="simpleEncoderDevice"
            :disabled="isVideoPassthrough"
          >
            <el-option label="CPU (软件编码)" value="cpu" />
            <el-option label="GPU · NVIDIA (NVENC)" value="nvenc" />
            <el-option label="GPU · Intel (QSV)" value="qsv" />
          </el-select>
          <div v-if="simpleEncoderDevice !== 'cpu'" class="help-text">
            GPU 编码需对应显卡、驱动及 FFmpeg 编码器支持。
          </div>
        </el-form-item>
        <div class="form-row">
          <el-form-item label="编码格式" class="flex-1">
            <el-select v-model="simpleVideoCodec" placeholder="选择编码器">
              <el-option label="H.264 (兼容性好)" value="h264" />
              <el-option label="H.265 (体积更小)" value="hevc" />
              <el-option label="流拷贝 (不重编码)" value="copy" />
              <el-option label="禁用视频流 (-vn)" value="none" />
            </el-select>
          </el-form-item>
          <el-form-item
            label="输出质量"
            class="flex-1"
            v-if="!isVideoPassthrough"
          >
            <el-select v-model="qualityPreset" placeholder="选择质量">
              <el-option
                :label="`极高 (${videoQualitySpec.label.toUpperCase()} 18)`"
                value="high"
              />
              <el-option
                :label="`平衡 (${videoQualitySpec.label.toUpperCase()} 23)`"
                value="medium"
              />
              <el-option
                :label="`紧凑 (${videoQualitySpec.label.toUpperCase()} 26)`"
                value="low"
              />
              <el-option
                :label="`极小 (${videoQualitySpec.label.toUpperCase()} 30)`"
                value="lowest"
              />
            </el-select>
          </el-form-item>
        </div>
        <div class="form-row">
          <el-form-item label="分辨率缩放" class="flex-1">
            <el-select v-model="resolution" clearable placeholder="选择分辨率">
              <el-option
                label="保持原始分辨率"
                :value="KEEP_ORIGINAL_RESOLUTION"
              />
              <el-option label="4K (UHD)" value="scale=3840:-2" />
              <el-option label="2K (QHD)" value="scale=2560:-2" />
              <el-option label="1080p (FHD)" value="scale=1920:-2" />
              <el-option label="720p (HD)" value="scale=1280:-2" />
              <el-option label="480p (SD)" value="scale=854:-2" />
            </el-select>
          </el-form-item>
        </div>
      </template>

      <!-- 专业模式：详细视频参数 -->
      <template v-else>
        <div class="form-row">
          <el-form-item label="视频编码器" class="flex-1">
            <el-select
              v-model="params.videoEncoder"
              placeholder="自动选择"
              clearable
            >
              <el-option label="H.264 (libx264)" value="libx264" />
              <el-option label="H.265 (libx265)" value="libx265" />
              <el-option label="AV1 (libaom-av1)" value="libaom-av1" />
              <el-option label="VP9 (libvpx-vp9)" value="libvpx-vp9" />
              <el-option label="NVIDIA H.264 (NVENC)" value="h264_nvenc" />
              <el-option label="Intel H.264 (QSV)" value="h264_qsv" />
              <el-option label="直接流拷贝 (Copy)" value="copy" />
              <el-option label="禁用视频流 (None)" value="none" />
            </el-select>
          </el-form-item>
          <el-form-item label="编码预设 (Preset)" class="flex-1">
            <el-select v-model="params.preset" placeholder="默认">
              <el-option
                v-for="option in presetOptions"
                :key="option.value"
                :label="option.label"
                :value="option.value"
              />
            </el-select>
          </el-form-item>
        </div>

        <div class="form-row">
          <el-form-item label="画质控制" class="flex-1">
            <el-radio-group v-model="strategy" size="small">
              <el-radio-button value="quality">质量</el-radio-button>
              <el-radio-button value="bitrate">码率</el-radio-button>
              <el-radio-button value="size">大小</el-radio-button>
            </el-radio-group>
          </el-form-item>

          <el-form-item
            v-if="strategy === 'quality'"
            :label="qualityLabel"
            class="flex-1"
          >
            <el-input-number
              v-model="params.crf"
              :min="videoQualitySpec.min"
              :max="videoQualitySpec.max"
            />
          </el-form-item>
          <el-form-item
            v-else-if="strategy === 'bitrate'"
            label="视频码率"
            class="flex-1"
          >
            <el-input v-model="params.videoBitrate" placeholder="e.g. 4000k" />
          </el-form-item>
          <el-form-item v-else label="目标大小 (MB)" class="flex-1">
            <el-input-number
              v-model="params.maxSizeMb"
              :min="1"
              :precision="1"
            />
          </el-form-item>
        </div>

        <div class="form-row">
          <el-form-item label="分辨率缩放" class="flex-1">
            <el-select v-model="resolution" clearable placeholder="选择分辨率">
              <el-option
                label="保持原始分辨率"
                :value="KEEP_ORIGINAL_RESOLUTION"
              />
              <el-option label="4K (UHD)" value="scale=3840:-2" />
              <el-option label="2K (QHD)" value="scale=2560:-2" />
              <el-option label="1080p (FHD)" value="scale=1920:-2" />
              <el-option label="720p (HD)" value="scale=1280:-2" />
              <el-option label="480p (SD)" value="scale=854:-2" />
            </el-select>
          </el-form-item>
          <el-form-item label="帧率 (FPS)" class="flex-1">
            <el-input-number
              v-model="params.fps"
              :min="1"
              :max="120"
              placeholder="默认"
            />
          </el-form-item>
        </div>

        <el-form-item label="像素格式 (Pixel Format)">
          <el-select
            v-model="params.pixelFormat"
            clearable
            placeholder="自动选择"
          >
            <el-option label="yuv420p (兼容性最好)" value="yuv420p" />
            <el-option label="yuv422p" value="yuv422p" />
            <el-option label="yuv444p" value="yuv444p" />
            <el-option label="yuv420p10le (10-bit)" value="yuv420p10le" />
            <el-option label="nv12" value="nv12" />
          </el-select>
        </el-form-item>
      </template>
    </template>

    <!-- 音频配置区（自定义模式下不显示，用户在命令中自行指定） -->
    <template v-if="params.mode !== 'custom'">
      <el-divider
        v-if="params.mode !== 'extract_audio'"
        content-position="left"
      >
        音频配置
      </el-divider>

      <!-- 简单音频配置 (非音频模式且非专业模式) -->
      <template v-if="!isProfessional && params.mode !== 'extract_audio'">
        <div class="form-row">
          <el-form-item label="音频编码" class="flex-1">
            <el-select v-model="params.audioEncoder">
              <el-option label="AAC (默认)" value="aac" />
              <el-option label="直接流拷贝 (Copy)" value="copy" />
              <el-option label="禁用音频流 (-an)" value="none" />
            </el-select>
          </el-form-item>
          <el-form-item
            v-if="params.audioEncoder !== 'copy'"
            label="音频质量"
            class="flex-1"
          >
            <el-select v-model="params.audioBitrate">
              <el-option label="标准 (128 kbps)" value="128k" />
              <el-option label="高音质 (192 kbps)" value="192k" />
              <el-option label="超高音质 (320 kbps)" value="320k" />
              <el-option label="语音 (64 kbps)" value="64k" />
            </el-select>
          </el-form-item>
        </div>
      </template>

      <!-- 增强音频配置 (音频模式 或 专业模式) -->
      <template v-else>
        <div class="form-row">
          <el-form-item label="音频编码器" class="flex-1">
            <el-select
              v-model="params.audioEncoder"
              @change="onAudioEncoderChange"
            >
              <el-option
                v-for="item in encoderOptions"
                :key="item.encoder"
                :label="item.label"
                :value="item.encoder"
              />
              <el-option label="原音频流拷贝" value="copy" />
              <el-option
                v-if="params.mode !== 'extract_audio'"
                label="禁用音频流"
                value="none"
              />
            </el-select>
          </el-form-item>
          <el-form-item
            v-if="usesAudioBitrate(params.audioEncoder)"
            label="音频比特率"
            class="flex-1"
          >
            <el-select v-model="params.audioBitrate">
              <el-option
                v-for="rate in [64, 96, 128, 160, 192, 224, 256, 320]"
                :key="rate"
                :label="rate + ' kbps'"
                :value="rate + 'k'"
              />
            </el-select>
          </el-form-item>
        </div>
        <div
          class="form-row"
          v-if="
            params.audioEncoder !== 'copy' && params.audioEncoder !== 'none'
          "
        >
          <el-form-item label="采样率" class="flex-1">
            <el-select
              v-model="params.sampleRate"
              clearable
              placeholder="保持原始"
            >
              <el-option
                v-for="rate in sampleRates"
                :key="rate"
                :label="rate + ' Hz'"
                :value="String(rate)"
              />
            </el-select>
          </el-form-item>
          <el-form-item label="声道" class="flex-1">
            <el-select
              v-model="params.audioChannels"
              clearable
              placeholder="保持原始"
            >
              <el-option label="单声道 (Mono)" :value="1" />
              <el-option label="双声道 (Stereo)" :value="2" />
              <el-option label="5.1 声道" :value="6" />
            </el-select>
          </el-form-item>
        </div>
        <div
          v-if="params.mode === 'extract_audio'"
          class="switch-row cover-row"
        >
          <div>
            <span>保留内嵌封面</span>
            <div class="help-text">
              {{
                canCopyCover
                  ? "从源文件复制专辑封面"
                  : "可切换到 M4A、MP3 或 FLAC 保留封面"
              }}
            </div>
          </div>
          <el-switch
            :model-value="canCopyCover && !!params.copyCover"
            :disabled="!canCopyCover"
            aria-label="保留内嵌封面"
            @change="params.copyCover = Boolean($event)"
          />
        </div>
      </template>
    </template>

    <template v-if="isProfessional && params.mode !== 'custom'">
      <el-divider content-position="left">高级选项</el-divider>
      <div class="advanced-options">
        <div class="switch-row">
          <span>硬件加速 (解码)</span>
          <el-switch v-model="params.hwaccel" />
        </div>
        <div class="switch-row">
          <span>智能命名 (将参数附加到文件名)</span>
          <el-switch v-model="params.appendParamsToName" />
        </div>
        <el-form-item label="附加参数 (Custom Arguments)">
          <el-input
            v-model="customArgsStr"
            type="textarea"
            :rows="2"
            placeholder="例如: -threads 4 -aspect 16:9"
          />
          <div class="help-text">额外参数，会追加到自动生成的命令之后</div>
        </el-form-item>
      </div>
    </template>
  </el-form>
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type {
  FFmpegParams,
  ProcessingMode,
} from "../../../shared/ffmpeg/types";
import {
  audioFormats,
  supportsAudioCover,
  usesAudioBitrate,
} from "../../../shared/ffmpeg/audio";
import { resolveContainer } from "../utils/naming";
import { hasTrimRange } from "../../../shared/ffmpeg/trim";
import { buildQuickCommandArgs } from "../utils/command";
import { parseCommandLine } from "../../../shared/ffmpeg/args";
import {
  resolveEncoderPreset,
  resolveVideoQuality,
  toX264Preset,
} from "../../../shared/ffmpeg/execution-plan";
import FFmpegCustomCommand from "./FFmpegCustomCommand.vue";

const props = defineProps<{
  params: FFmpegParams;
  isProfessional: boolean;
  outputExtension?: string;
  sourceAudioCodec?: string;
}>();

const emit = defineEmits<{
  (e: "save-as-preset"): void;
}>();

type QualityStrategy = "quality" | "bitrate" | "size";

interface PresetOption {
  label: string;
  value: string;
}

const customArgsStr = ref("");
const qualityPreset = ref("medium");
const isVideoPassthrough = computed(() =>
  ["copy", "none"].includes(props.params.videoEncoder || "")
);
const simpleEncoderDevice = computed({
  get: () => {
    const encoder = props.params.videoEncoder || "";
    return encoder.includes("nvenc")
      ? "nvenc"
      : encoder.includes("qsv")
        ? "qsv"
        : "cpu";
  },
  set: (device: string) => {
    const codec = simpleVideoCodec.value === "hevc" ? "hevc" : "h264";
    props.params.videoEncoder =
      device === "cpu"
        ? codec === "hevc"
          ? "libx265"
          : "libx264"
        : `${codec}_${device}`;
  },
});
const simpleVideoCodec = computed({
  get: () => {
    const encoder = props.params.videoEncoder || "libx264";
    if (encoder === "libx264" || encoder.startsWith("h264_")) return "h264";
    if (encoder === "libx265" || encoder.startsWith("hevc_")) return "hevc";
    return encoder;
  },
  set: (codec: string) => {
    const device = simpleEncoderDevice.value;
    props.params.videoEncoder =
      codec === "copy" || codec === "none"
        ? codec
        : device === "cpu"
          ? codec === "hevc"
            ? "libx265"
            : "libx264"
          : `${codec}_${device}`;
  },
});
const KEEP_ORIGINAL_RESOLUTION = "__keep_original_resolution__";
const lastQuickMode = ref<Exclude<ProcessingMode, "custom">>("video");

const VIDEO_CONTAINER_OPTIONS: PresetOption[] = [
  { label: "自动", value: "auto" },
  { label: "MP4", value: "mp4" },
  { label: "MKV", value: "mkv" },
  { label: "MOV", value: "mov" },
  { label: "WebM", value: "webm" },
  { label: "AVI", value: "avi" },
  { label: "M4A", value: "m4a" },
  { label: "MP3", value: "mp3" },
  { label: "FLAC", value: "flac" },
  { label: "WAV", value: "wav" },
  { label: "OGG", value: "ogg" },
  { label: "GIF", value: "gif" },
];

const AUDIO_CONTAINER_OPTIONS: PresetOption[] = [
  { label: "自动", value: "auto" },
  ...Array.from(
    new Set(audioFormats.flatMap((item) => item.containers)),
    (value) => ({ label: value.toUpperCase(), value })
  ),
];
const canCopyCover = computed(() =>
  supportsAudioCover(props.outputExtension || "")
);
const encoderOptions = computed(() =>
  props.params.mode === "extract_audio"
    ? audioFormats
    : audioFormats.filter((item) =>
        ["aac", "libmp3lame", "libopus", "flac"].includes(item.encoder)
      )
);
const sampleRates = computed(() => {
  switch (props.params.audioEncoder) {
    case "libopus":
      return [8000, 12000, 16000, 24000, 48000];
    case "ac3":
    case "eac3":
      return [32000, 44100, 48000];
    case "libmp3lame":
      return [8000, 16000, 22050, 24000, 32000, 44100, 48000];
    default:
      return [8000, 16000, 22050, 24000, 32000, 44100, 48000, 88200, 96000];
  }
});

function onContainerChange(ext: string) {
  const p = props.params;
  if (p.mode !== "extract_audio" || ext === "auto") return;
  if (hasTrimRange(p)) p.trimMode = "precise";
  if (
    p.audioEncoder === "copy" &&
    resolveContainer(
      { ...p, container: undefined },
      { inputFileName: "", sourceAudioCodec: props.sourceAudioCodec }
    ) === ext
  )
    return;
  const current = audioFormats.find((item) => item.encoder === p.audioEncoder);
  if (!current?.containers.includes(ext)) {
    p.audioEncoder = audioFormats.find((item) =>
      item.containers.includes(ext)
    )?.encoder;
  }
}

function onAudioEncoderChange(encoder: string) {
  const p = props.params;
  if (p.mode !== "extract_audio") return;
  if (hasTrimRange(p)) p.trimMode = encoder === "copy" ? "fast" : "precise";
  if (!p.container) return;
  const format = audioFormats.find((item) => item.encoder === encoder);
  if (!format?.containers.includes(p.container)) p.container = undefined;
}

const container = computed({
  get: () => props.params.container || "auto",
  set: (value: string) => {
    props.params.container = value === "auto" ? undefined : value;
  },
});

const containerOptions = computed<PresetOption[]>(() =>
  props.params.mode === "extract_audio"
    ? AUDIO_CONTAINER_OPTIONS
    : VIDEO_CONTAINER_OPTIONS
);

const inferStrategyFromParams = (): QualityStrategy => {
  if (props.params.maxSizeMb) return "size";
  if (props.params.videoBitrate) return "bitrate";
  return "quality";
};

const strategy = computed<QualityStrategy>({
  get: () => props.params.qualityMode ?? inferStrategyFromParams(),
  set: (value) => {
    props.params.qualityMode = value;
  },
});

const videoQualitySpec = computed(() =>
  resolveVideoQuality(props.params.videoEncoder || "libx264")
);

const qualityLabel = computed(
  () =>
    `${videoQualitySpec.value.label.toUpperCase()} 值 (${videoQualitySpec.value.min}-${videoQualitySpec.value.max})`
);

const X264_PRESET_OPTIONS: PresetOption[] = [
  { label: "Ultrafast", value: "ultrafast" },
  { label: "Superfast", value: "superfast" },
  { label: "Veryfast", value: "veryfast" },
  { label: "Faster", value: "faster" },
  { label: "Fast", value: "fast" },
  { label: "Medium", value: "medium" },
  { label: "Slow", value: "slow" },
  { label: "Slower", value: "slower" },
  { label: "Veryslow", value: "veryslow" },
  { label: "Placebo", value: "placebo" },
];

const NVENC_PRESET_OPTIONS: PresetOption[] = [
  { label: "P1 (最快)", value: "p1" },
  { label: "P2", value: "p2" },
  { label: "P3", value: "p3" },
  { label: "P4", value: "p4" },
  { label: "P5", value: "p5" },
  { label: "P6", value: "p6" },
  { label: "P7 (最慢)", value: "p7" },
];

const QSV_PRESET_OPTIONS: PresetOption[] = [
  { label: "Veryfast", value: "veryfast" },
  { label: "Faster", value: "faster" },
  { label: "Fast", value: "fast" },
  { label: "Medium", value: "medium" },
  { label: "Slow", value: "slow" },
  { label: "Slower", value: "slower" },
  { label: "Veryslow", value: "veryslow" },
];

const presetOptions = computed<PresetOption[]>(() => {
  const encoder = props.params.videoEncoder || "";
  if (encoder.includes("nvenc")) return NVENC_PRESET_OPTIONS;
  if (encoder.includes("qsv")) return QSV_PRESET_OPTIONS;
  return X264_PRESET_OPTIONS;
});

/**
 * 将“保持原始分辨率”映射为 undefined，避免把 UI 哨兵值发送给 FFmpeg。
 */
const resolution = computed({
  get: () => props.params.scale ?? KEEP_ORIGINAL_RESOLUTION,
  set: (value: string | undefined) => {
    props.params.scale =
      value && value !== KEEP_ORIGINAL_RESOLUTION ? value : undefined;
  },
});

/**
 * 用户从快捷配置切换到自定义时，将当前快捷参数带入编辑器，避免重新手写或复制预览命令。
 */
const handleModeChange = (mode: ProcessingMode) => {
  if (mode === "custom") {
    props.params.customArgs = buildQuickCommandArgs(
      {
        ...props.params,
        outputPath: props.outputExtension
          ? "output." + props.outputExtension
          : props.params.outputPath,
      },
      lastQuickMode.value
    );
  } else {
    if (mode === "extract_audio" || lastQuickMode.value === "extract_audio") {
      props.params.container = undefined;
      if (
        mode === "video" ||
        ["none", "copy"].includes(props.params.audioEncoder || "")
      )
        props.params.audioEncoder = "aac";
    }
    lastQuickMode.value = mode;
  }
};

const qualityMap: Record<string, number> = {
  high: 18,
  medium: 23,
  low: 26,
  lowest: 30,
};

// 监听质量预设变化
watch(qualityPreset, (val) => {
  if (!props.isProfessional && !isVideoPassthrough.value) {
    props.params.crf = qualityMap[val];
  }
});

// 监听专业模式切换，如果在简单模式，强制使用 CRF 策略
watch(
  () => props.isProfessional,
  (isPro) => {
    if (!isPro && !isVideoPassthrough.value) {
      strategy.value = "quality";
      props.params.crf = qualityMap[qualityPreset.value];
      props.params.videoBitrate = undefined;
      props.params.maxSizeMb = undefined;
    }
  },
  { immediate: true }
);

// 监听策略变化，清除互斥参数
watch(strategy, (s) => {
  if (s === "quality") {
    props.params.qualityMode = "quality";
    props.params.maxSizeMb = undefined;
    props.params.videoBitrate = undefined;
    if (props.params.crf === undefined)
      props.params.crf = qualityMap[qualityPreset.value] || 23;
  } else if (s === "bitrate") {
    props.params.qualityMode = "bitrate";
    props.params.maxSizeMb = undefined;
    props.params.crf = undefined;
    if (!props.params.videoBitrate) props.params.videoBitrate = "4000k";
  } else {
    props.params.qualityMode = "size";
    props.params.crf = undefined;
    props.params.videoBitrate = undefined;
    if (!props.params.maxSizeMb) props.params.maxSizeMb = 50;
  }
});

// 监听自定义参数字符串，保留引号内的滤镜表达式
watch(customArgsStr, (val) => {
  if (!val.trim()) {
    props.params.customArgs = undefined;
  } else {
    props.params.customArgs = parseCommandLine(val);
  }
});

// 监听模式变化，自动设置一些默认值
watch(
  () => props.params.mode,
  (mode) => {
    if (mode !== "custom") {
      lastQuickMode.value = mode;
    } else {
      props.params.container = undefined;
    }

    if (mode === "convert") {
      props.params.videoEncoder = "copy";
      props.params.audioEncoder = "copy";
    } else if (mode === "extract_audio") {
      props.params.videoEncoder = undefined;
      if (!props.params.audioEncoder || props.params.audioEncoder === "none") {
        props.params.audioEncoder = "aac";
      }
    } else if (mode === "video") {
      // 切换到视频模式时保留当前编码设置，避免应用预设后被异步 watch 覆盖。
      if (!props.params.audioEncoder) {
        props.params.audioEncoder = "aac";
      }
    }
  }
);

// 监听音频编码器变化，如果是 copy，清除比特率
watch(
  () => props.params.audioEncoder,
  (enc) => {
    if (
      props.params.sampleRate &&
      !sampleRates.value.includes(Number(props.params.sampleRate))
    )
      props.params.sampleRate = undefined;
    if (enc === "copy" || enc === "none") {
      props.params.audioBitrate = undefined;
      props.params.sampleRate = undefined;
      props.params.audioChannels = undefined;
    } else if (!usesAudioBitrate(enc)) {
      props.params.audioBitrate = undefined;
    } else if (!props.params.audioBitrate) {
      props.params.audioBitrate = "128k";
    }
  }
);

// 监听视频编码器变化，清理流拷贝/禁用流下的重编码字段，并换算 preset
watch(
  () => props.params.videoEncoder,
  (encoder, previous) => {
    if (encoder === "copy" || encoder === "none") {
      props.params.crf = undefined;
      props.params.videoBitrate = undefined;
      props.params.maxSizeMb = undefined;
      props.params.scale = undefined;
      props.params.fps = undefined;
      props.params.pixelFormat = undefined;
      props.params.qualityMode = undefined;
    } else if (!props.isProfessional) {
      props.params.qualityMode = "quality";
      props.params.crf = qualityMap[qualityPreset.value];
    }

    const prevNvenc = !!previous && previous.includes("nvenc");
    const nextNvenc = !!encoder && encoder.includes("nvenc");
    if (prevNvenc !== nextNvenc && props.params.preset) {
      props.params.preset = nextNvenc
        ? resolveEncoderPreset(encoder as string, props.params.preset)
        : toX264Preset(props.params.preset);
    }
  }
);
</script>

<style scoped>
.params-form {
  padding: 4px;
}

.mode-select {
  margin-bottom: 16px;
}

.container-select :deep(.el-select) {
  width: 100%;
}

.mode-group {
  width: 100%;
  display: flex;
}

.mode-group :deep(.el-radio-button) {
  flex: 1;
}

.mode-group :deep(.el-radio-button__inner) {
  width: 100%;
}

.form-row {
  display: flex;
  gap: 16px;
}

.flex-1 {
  min-width: 0;
  flex: 1;
}

.advanced-options {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.switch-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: 14px;
  color: var(--text-color);
  padding: 8px 0;
}

.help-text {
  font-size: 12px;
  color: var(--text-color-light);
  line-height: 1.4;
  margin-top: 4px;
}

:deep(.el-divider--horizontal) {
  margin: 24px 0 16px 0;
}

:deep(.el-form-item__label) {
  font-weight: 600;
  padding-bottom: 4px !important;
}
</style>
