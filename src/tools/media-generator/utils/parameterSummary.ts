// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { imageBackgroundRule } from "@/shared/image-transparency";
import type { MediaTaskType } from "../types";
import type { MediaGenParamRules } from "@/types/model-metadata";

export interface ParameterSummaryInput {
  mediaType: MediaTaskType;
  params: Record<string, any>;
  defaults: Record<string, any>;
  rules?: MediaGenParamRules;
  provider?: string;
  sizeMode?: string;
  sizeValidationError?: string | null;
  speechVoice?: string;
  speechFormat?: string;
  speechSpeed?: number;
}

/** Describes the visible controls; hidden provider fields never add badges. */
export function summarizeMediaParameters(input: ParameterSummaryInput) {
  const { mediaType, params: p, defaults: d, rules: r } = input;
  const primary: string[] = [];
  const extras: string[] = [];
  const changed = (
    key: string,
    label: string,
    supported = true,
    fallback?: unknown
  ) => {
    const value = p[key];
    if (
      supported &&
      value !== undefined &&
      value !== null &&
      value !== "" &&
      value !== (d[key] ?? fallback)
    )
      extras.push(label);
  };
  const size = () => {
    const value = p.size || d.size || "1024x1024";
    primary.push(
      input.sizeMode === "aspectRatio"
        ? [
            p.aspectRatio,
            r?.aspectRatioMode?.resolutions?.length ? p.resolution : undefined,
          ]
            .filter(Boolean)
            .join(" · ")
        : value === "auto"
          ? "自动尺寸"
          : String(value).replace(/x/gi, "×")
    );
  };

  if (mediaType === "image" || mediaType === "video") {
    size();
    changed("style", "风格", r?.style?.supported === true);
    changed(
      "negativePrompt",
      "负向提示词",
      r?.negativePrompt?.supported !== false,
      ""
    );
    changed("seed", "种子", r?.seed?.supported !== false, -1);
    changed("steps", "迭代步数", r?.steps?.supported === true, 20);
    changed("cfgScale", "引导系数", r?.guidanceScale?.supported === true, 7);
    if (mediaType === "image") {
      if (r?.quality?.supported && p.quality) {
        const rawLabel =
          r.quality.options.find((o) => o.value === p.quality)?.label ||
          String(p.quality);
        const compactLabel = rawLabel
          .replace(/\s*[（(][^）)]*[）)]\s*/g, "")
          .trim();
        primary.push(compactLabel || rawLabel);
      }
      if (r?.batchSize?.supported !== false && p.n > 1)
        primary.push(`${p.n}张`);
      changed(
        "background",
        "背景",
        imageBackgroundRule(r)?.supported !== false,
        "opaque"
      );
      changed(
        "inputFidelity",
        "输入保真度",
        r?.inputFidelity?.supported === true,
        "low"
      );
      changed("moderation", "审核", r?.moderation?.supported === true);
      changed("outputFormat", "输出格式", r?.outputFormat?.supported !== false);
      changed(
        "outputCompression",
        "输出压缩",
        r?.outputCompression?.supported === true,
        0
      );
      changed(
        "partialImages",
        "流式预览",
        r?.partialImages?.supported === true,
        0
      );
    } else {
      if (r?.duration?.supported !== false)
        primary.push(`${p.durationSeconds ?? p.duration ?? 5}s`);
      if (r?.generateAudio?.supported && p.generateAudio) primary.push("有声");
      changed(
        "movementAmplitude",
        "运动幅度",
        r?.movementAmplitude?.supported === true,
        "auto"
      );
      for (const [key, label] of [
        ["promptEnhancement", "提示词增强"],
        ["cameraFixed", "固定镜头"],
        ["watermark", "水印"],
      ] as const) {
        changed(key, label, r?.[key]?.supported === true, false);
      }
    }
  } else if (mediaType === "speech") {
    primary.push(
      input.speechVoice || "默认音色",
      (input.speechFormat || "mp3").toUpperCase()
    );
    if (input.speechSpeed !== undefined && input.speechSpeed !== 1)
      primary.push(`${input.speechSpeed}x`);
    changed("instructions", "朗读指令", true, "");
  } else if (input.provider === "minimax-music") {
    const mode = p.minimax_music_mode || "song";
    primary.push(
      (
        { song: "歌曲", instrumental: "纯音乐", cover: "翻唱" } as Record<
          string,
          string
        >
      )[mode] || mode
    );
    if (mode !== "instrumental") {
      primary.push(
        p.lyrics_source === "manual"
          ? "手填歌词"
          : p.lyrics_source === "generate"
            ? "先生成歌词"
            : mode === "cover"
              ? "提取歌词"
              : "自动歌词"
      );
      changed("lyrics", "歌词", p.lyrics_source !== "optimizer", "");
      changed(
        "lyrics_generation_prompt",
        "歌词指令",
        p.lyrics_source === "generate",
        ""
      );
    }
    if (mode === "cover")
      primary.push(p.cover_workflow === "two_step" ? "两步" : "一步");
    for (const [key, fallback, label] of [
      ["sample_rate", 44100, "采样率"],
      ["bitrate", 256000, "码率"],
      ["format", "mp3", "音频格式"],
    ] as const) {
      if (
        p.audio_setting?.[key] !== undefined &&
        p.audio_setting[key] !== (d.audio_setting?.[key] ?? fallback)
      )
        extras.push(label);
    }
    changed("output_format", "HEX 输出", true, "url");
  } else if (input.provider === "suno-newapi") {
    primary.push(
      p.suno_mode === "custom" ? "自定义" : "灵感",
      p.mv || "chirp-v4"
    );
    if (p.make_instrumental) primary.push("纯音乐");
    changed("tags", "风格标签", p.suno_mode === "custom", "");
    changed("title", "标题", p.suno_mode === "custom", "");
  } else {
    primary.push(p.quality === "hd" ? "高音质" : "标准音质");
  }
  const text = primary.filter(Boolean).join(" · ");
  return {
    text,
    extraCount: extras.length,
    hasError: !!input.sizeValidationError,
    tooltip: [
      text,
      extras.length ? `已调整：${extras.join("、")}` : "",
      input.sizeValidationError,
    ]
      .filter(Boolean)
      .join("\n"),
  };
}
