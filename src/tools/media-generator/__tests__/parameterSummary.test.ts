// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import {
  summarizeMediaParameters,
  type ParameterSummaryInput,
} from "../utils/parameterSummary";
import { createDefaultMediaTypeConfig } from "../utils/mediaParameterDefaults";
import { useMediaGenParamRules } from "../composables/useMediaGenParamRules";

function summary(overrides: Partial<ParameterSummaryInput> = {}) {
  const defaults = createDefaultMediaTypeConfig(overrides.mediaType).params;
  return summarizeMediaParameters({
    mediaType: "image",
    defaults,
    params: { ...defaults },
    ...overrides,
  });
}

describe("生成规格摘要", () => {
  it("自动尺寸与固定宽高使用不同摘要", () => {
    expect(summary({ params: { size: "auto" } }).text).toBe("自动尺寸");
    expect(summary({ params: { size: "1536x1024" } }).text).toBe("1536×1024");
  });

  it("使用模型默认值作为变动基准，支持比例、质量和批量", () => {
    const rules = {
      aspectRatioMode: {
        ratios: [{ label: "横屏", value: "16:9" }],
        resolutions: [{ label: "2K", value: "2k" }],
        defaultRatio: "16:9",
        defaultResolution: "2k",
      },
      quality: {
        supported: true as const,
        options: [{ label: "高质量 (High)", value: "high" }],
        default: "high",
      },
      steps: { supported: true, default: 30 },
      guidanceScale: { supported: true, default: 5 },
      background: {
        supported: true,
        options: [{ label: "自动", value: "auto" }],
      },
      outputFormat: { supported: true, default: "png" },
      outputCompression: { supported: true, default: 90 },
      partialImages: { supported: true, default: 2 },
    };
    const defaults = useMediaGenParamRules().sanitizeParams(
      createDefaultMediaTypeConfig().params,
      rules,
      { fillDefaults: true }
    );
    const result = summary({
      rules,
      defaults,
      params: { ...defaults, n: 3 },
      sizeMode: "aspectRatio",
    });
    expect(result.text).toBe("16:9 · 2k · 高质量 · 3张");
    expect(result.extraCount).toBe(0);
    expect(
      summary({
        rules,
        defaults,
        params: {
          ...defaults,
          steps: 40,
          outputCompression: 70,
          negativePrompt: "模糊",
        },
      }).extraCount
    ).toBe(3);
  });

  it("只统计当前可调参数，尺寸错误进入提示", () => {
    const result = summary({
      params: {
        size: "8192x1024",
        seed: 0,
        style: "natural",
        steps: 40,
        negativePrompt: "模糊",
      },
      rules: {
        seed: { supported: false },
        style: { supported: false },
        negativePrompt: { supported: false },
        steps: { supported: false },
      },
      sizeValidationError: "宽度不能超过 4096px",
    });
    expect(result.text).toBe("8192×1024");
    expect(result.extraCount).toBe(0);
    expect(result.hasError).toBe(true);
    expect(result.tooltip).toContain("宽度不能超过 4096px");
    expect(summary({ params: { size: "1024x1024", seed: 0 } }).extraCount).toBe(
      1
    );
  });

  it("视频展示时长和音轨，布尔项与模型默认值比较", () => {
    const result = summary({
      mediaType: "video",
      params: {
        size: "1920x1080",
        durationSeconds: 8,
        generateAudio: true,
        watermark: true,
        cameraFixed: false,
      },
      defaults: { watermark: true, cameraFixed: true },
      rules: {
        generateAudio: { supported: true },
        watermark: { supported: true, default: true },
        cameraFixed: { supported: true, default: true },
      },
    });
    expect(result.text).toBe("1920×1080 · 8s · 有声");
    expect(result.extraCount).toBe(1);
  });

  it("语音展示服务端音色、格式和语速，只计朗读指令", () => {
    const result = summary({
      mediaType: "speech",
      speechVoice: "",
      speechFormat: "wav",
      speechSpeed: 1.25,
      params: { instructions: "轻声", seed: 10 },
    });
    expect(result.text).toBe("默认音色 · WAV · 1.25x");
    expect(result.extraCount).toBe(1);
  });

  it("MiniMax 按歌曲、纯音乐、翻唱的可见字段统计", () => {
    expect(
      summary({ mediaType: "music", provider: "minimax-music" }).text
    ).toBe("歌曲 · 自动歌词");
    const cover = summary({
      mediaType: "music",
      provider: "minimax-music",
      params: {
        minimax_music_mode: "cover",
        lyrics_source: "manual",
        cover_workflow: "two_step",
        lyrics: "歌词",
        output_format: "hex",
        audio_setting: { sample_rate: 24000, bitrate: 256000, format: "mp3" },
      },
    });
    expect(cover.text).toBe("翻唱 · 手填歌词 · 两步");
    expect(cover.extraCount).toBe(3);
    expect(
      summary({
        mediaType: "music",
        provider: "minimax-music",
        params: {
          minimax_music_mode: "instrumental",
          lyrics: "旧歌词",
          lyrics_generation_prompt: "旧指令",
          lyrics_source: "generate",
        },
      }).extraCount
    ).toBe(0);
  });

  it("Suno 区分灵感与自定义，通用音乐展示音质", () => {
    const params = {
      suno_mode: "custom",
      mv: "chirp-v4",
      make_instrumental: true,
      tags: "jazz",
      title: "夜晚",
    };
    expect(
      summary({ mediaType: "music", provider: "suno-newapi", params }).text
    ).toBe("自定义 · chirp-v4 · 纯音乐");
    expect(
      summary({ mediaType: "music", provider: "suno-newapi", params })
        .extraCount
    ).toBe(2);
    expect(
      summary({
        mediaType: "music",
        provider: "suno-newapi",
        params: { ...params, suno_mode: "simple" },
      }).extraCount
    ).toBe(0);
    expect(
      summary({ mediaType: "music", params: { quality: "hd" } }).text
    ).toBe("高音质");
  });
});
