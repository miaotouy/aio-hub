// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { FFmpegExecutionPlan } from "../../../shared/ffmpeg/execution-plan";
import { formatTrimTime, parseTrimTime } from "../../../shared/ffmpeg/trim";
import type { MediaMetadata } from "../types";

export function parseBitrate(value?: string): number | undefined {
  const match = value?.trim().match(/^(\d+(?:\.\d+)?)\s*([kmg])?$/i);
  if (!match) return undefined;
  const rate =
    Number(match[1]) *
    ({ k: 1000, m: 1000000, g: 1000000000 }[match[2]?.toLowerCase() ?? ""] ??
      1);
  return rate > 0 && Number.isFinite(rate) ? rate : undefined;
}

const argValue = (args: string[], flag: string) => {
  const index = args.lastIndexOf(flag);
  return index < 0 ? undefined : args[index + 1];
};

/** 只对执行计划已明确给出的码率、完整流拷贝进行即时计算。 */
export function estimateFromBitrate(
  plan: FFmpegExecutionPlan,
  source: MediaMetadata
): number | undefined {
  const duration = plan.totalDuration;
  if (!duration || duration <= 0) return undefined;
  const args = plan.outputArgs;
  const audioOnly =
    args.includes("-vn") || argValue(args, "-disposition:v") === "attached_pic";
  const copyAll =
    argValue(args, "-c") === "copy" ||
    (argValue(args, "-c:v") === "copy" &&
      (!source.hasAudio || argValue(args, "-c:a") === "copy"));
  if (
    copyAll &&
    !audioOnly &&
    !args.includes("-an") &&
    source.size &&
    source.duration
  ) {
    return (source.size * duration) / source.duration;
  }
  const videoRate = audioOnly ? 0 : parseBitrate(argValue(args, "-b:v"));
  const audioRate =
    !source.hasAudio || args.includes("-an")
      ? 0
      : parseBitrate(argValue(args, "-b:a"));
  if (videoRate === undefined || audioRate === undefined) return undefined;
  // 小幅预留封装开销；编码器实际平均码率仍可能浮动。
  return (((videoRate + audioRate) * duration) / 8) * 1.01;
}

/** 在当前裁剪范围内均匀取样，短视频直接编码整个范围。 */
export function buildEstimateSamples(
  plan: FFmpegExecutionPlan,
  paths: string[]
): FFmpegExecutionPlan[] {
  const duration = plan.totalDuration;
  if (!duration || !Number.isFinite(duration) || duration <= 0) return [];
  const start = parseTrimTime(argValue(plan.inputArgs, "-ss") ?? "0") ?? 0;
  const sampleDuration = Math.min(4, duration);
  const positions = duration <= 12 ? [0] : [0.1, 0.5, 0.9];
  const strip = (args: string[], flag: string) =>
    args.filter((_, index) => args[index] !== flag && args[index - 1] !== flag);
  return positions.map((position, index) => {
    const length = duration <= 12 ? duration : sampleDuration;
    const inputArgs = [
      ...strip(plan.inputArgs, "-ss"),
      "-ss",
      formatTrimTime(start + (duration - length) * position),
    ];
    const outputArgs = [
      ...strip(plan.outputArgs, "-t"),
      "-t",
      formatTrimTime(length),
    ];
    const outputPath = paths[index];
    return {
      ...plan,
      inputArgs,
      outputArgs,
      outputPath,
      totalDuration: length,
      args: [
        ...plan.globalArgs,
        ...inputArgs,
        "-i",
        plan.inputPath,
        ...outputArgs,
        outputPath,
      ],
    };
  });
}

export function estimateFromSamples(
  samples: { size: number; duration: number }[],
  duration: number
): number {
  const bytes = samples.reduce((sum, sample) => sum + sample.size, 0);
  const seconds = samples.reduce((sum, sample) => sum + sample.duration, 0);
  if (!bytes || !seconds || !Number.isFinite(bytes / seconds) || duration <= 0)
    throw new Error("采样未取得有效体积和时长，请重试");
  return (bytes / seconds) * duration;
}
