// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { buildExecutionPlan } from "../../../shared/ffmpeg/execution-plan";
import {
  getOutputDimensions,
  resolveScaleFilter,
} from "../../../shared/ffmpeg/resolution";
import type { FFmpegParams } from "../../../shared/ffmpeg/types";
import {
  buildEstimateSamples,
  estimateFromBitrate,
  estimateFromSamples,
} from "../utils/outputEstimate";

const params: FFmpegParams = {
  mode: "video",
  inputPath: "in.mp4",
  outputPath: "out.mp4",
  ffmpegPath: "ffmpeg",
  hwaccel: false,
  videoEncoder: "libx264",
  audioEncoder: "aac",
  audioBitrate: "64k",
};

describe("输出体积预估", () => {
  it("按执行码率汇总音视频体积，无音轨时排除音频预算", () => {
    const plan = buildExecutionPlan(
      { ...params, qualityMode: "bitrate", videoBitrate: "1.5M" },
      { durationSec: 100 }
    );
    expect(estimateFromBitrate(plan, { hasAudio: true })).toBeCloseTo(19745500);
    expect(estimateFromBitrate(plan, { hasAudio: false })).toBeCloseTo(
      18937500
    );
    const audio = buildExecutionPlan(
      {
        ...params,
        mode: "extract_audio",
        outputPath: "out.m4a",
        copyCover: true,
      },
      { durationSec: 100 }
    );
    expect(estimateFromBitrate(audio, { hasAudio: true })).toBeCloseTo(808000);
  });
  it("CRF 与未知音轨码率等待采样，流拷贝按裁剪比例计算", () => {
    expect(
      estimateFromBitrate(buildExecutionPlan(params, { durationSec: 100 }), {
        hasAudio: true,
      })
    ).toBeUndefined();
    const copy = buildExecutionPlan(
      { ...params, trimStart: 10, trimEnd: 30, trimMode: "fast" },
      { durationSec: 100 }
    );
    expect(
      estimateFromBitrate(copy, {
        hasAudio: true,
        size: 10000000,
        duration: 100,
      })
    ).toBe(2000000);
    const unknownAudio = buildExecutionPlan(
      {
        ...params,
        qualityMode: "bitrate",
        videoBitrate: "1M",
        audioEncoder: "copy",
      },
      { durationSec: 100 }
    );
    expect(
      estimateFromBitrate(unknownAudio, { hasAudio: true })
    ).toBeUndefined();
  });
  it("取样落在裁剪区间内，保留原来的编码与滤镜", () => {
    const plan = buildExecutionPlan(
      {
        ...params,
        scale: "scale=854:-2",
        trimStart: 20,
        trimEnd: 60,
        trimMode: "precise",
      },
      { durationSec: 100 }
    );
    const samples = buildEstimateSamples(plan, ["a.mp4", "b.mp4", "c.mp4"]);
    expect(
      samples.map((sample) => sample.inputArgs[sample.inputArgs.length - 1])
    ).toEqual(["00:00:23.600", "00:00:38.000", "00:00:52.400"]);
    for (const sample of samples) {
      expect(sample.totalDuration).toBe(4);
      expect(sample.outputArgs).toContain(resolveScaleFilter("scale=854:-2"));
      expect(sample.args).toContain("-crf");
      expect(sample.args[sample.args.length - 1]).toBe(sample.outputPath);
    }
    const short = buildEstimateSamples({ ...plan, totalDuration: 2 }, [
      "a.mp4",
    ]);
    expect(short).toHaveLength(1);
    expect(short[0].totalDuration).toBe(2);
    expect(short[0].inputArgs[short[0].inputArgs.length - 1]).toBe(
      "00:00:20.000"
    );
  });
  it("用实测采样时长加权推算完整体积", () => {
    expect(
      estimateFromSamples(
        [
          { size: 1000000, duration: 4 },
          { size: 500000, duration: 2 },
        ],
        60
      )
    ).toBe(15000000);
    expect(() => estimateFromSamples([], 60)).toThrow();
  });
});

describe("分辨率预设", () => {
  it.each([
    [720, 1280, "480 × 854"],
    [1920, 1080, "854 × 480"],
    [320, 240, "320 × 240"],
    [1000, 1000, "480 × 480"],
  ])(
    "%s × %s 的 480p 输出保持方向与比例且只缩小",
    (width, height, expected) => {
      expect(getOutputDimensions(width, height, "scale=854:-2")).toBe(expected);
    }
  );
});
