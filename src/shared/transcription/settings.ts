// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { DEFAULT_TRANSCRIPTION_CONFIG } from "./defaults";
import type { TranscriptionConfig } from "./types";
export type { TranscriptionConfig };
export const createDefaultTranscriptionConfig = (): TranscriptionConfig =>
  structuredClone(DEFAULT_TRANSCRIPTION_CONFIG);
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const modalities = ["image", "audio", "video", "document"];
function optionalFields(prefix: string): Record<string, string> {
  return prefix === ""
    ? { additionalPrompt: "string", ffmpegPath: "string" }
    : modalities.includes(prefix)
      ? {
          additionalPrompt: "string",
          enableRepetitionDetection: "boolean",
          enableRefusalDetection: "boolean",
        }
      : {};
}
/** Project current fields while the owner retains unknown legacy/future fields on disk. */
export function normalizeTranscriptionSettings(
  raw: unknown,
  full = false
): TranscriptionConfig {
  const invalid = (): never => {
    throw Error("转写设置字段无效，请检查后重试");
  };
  function fields(
    defaults: Record<string, unknown>,
    input: unknown,
    prefix = ""
  ): Record<string, unknown> {
    if (!object(input)) return invalid();
    const optional = optionalFields(prefix);
    if (
      full &&
      (Object.keys(input).some(
        (key) =>
          !Object.prototype.hasOwnProperty.call(defaults, key) &&
          !Object.prototype.hasOwnProperty.call(optional, key)
      ) ||
        Object.keys(defaults).some((key) => input[key] === undefined))
    )
      invalid();
    const entries: Array<[string, unknown]> = [];
    for (const [key, fallback] of Object.entries(defaults)) {
      const value = input[key] === undefined ? fallback : input[key];
      const name = prefix ? prefix + "." + key : key;
      if (typeof fallback === "string") {
        if (typeof value !== "string" || value.length > 1024 * 1024) invalid();
        entries.push([key, value]);
      } else if (typeof fallback === "boolean") {
        if (typeof value !== "boolean") invalid();
        entries.push([key, value]);
      } else if (typeof fallback === "number") {
        if (typeof value !== "number" || !Number.isFinite(value)) invalid();
        entries.push([key, value]);
      } else if (Array.isArray(fallback)) {
        if (
          !Array.isArray(value) ||
          value.length > 4096 ||
          value.some((v) => typeof v !== "string" || v.length > 32768)
        )
          return invalid();
        // Elements are validated strings; copying also accepts reactive editor arrays.
        entries.push([key, [...value]]);
      } else
        entries.push([
          key,
          fields(fallback as Record<string, unknown>, value, name),
        ]);
    }
    for (const [key, kind] of Object.entries(optional)) {
      if (input[key] === undefined) continue;
      if (
        typeof input[key] !== kind ||
        (typeof input[key] === "string" && input[key].length > 1024 * 1024)
      )
        invalid();
      entries.push([key, input[key]]);
    }
    return Object.fromEntries(entries);
  }
  const config = fields(
    createDefaultTranscriptionConfig() as unknown as Record<string, unknown>,
    raw
  ) as unknown as TranscriptionConfig;
  const range = (value: number, min: number, max: number, integer = true) => {
    if (value < min || value > max || (integer && !Number.isSafeInteger(value)))
      invalid();
  };
  for (const item of [
    config,
    config.image,
    config.audio,
    config.video,
    config.document,
  ]) {
    range(item.temperature, 0, 2, false);
    range(item.maxTokens, 1, 2097152);
  }
  range(config.maxConcurrentTasks, 1, 8);
  range(config.executionDelay, 0, 60000);
  range(config.maxRetries, 0, 100);
  range(config.timeout, 1, 86400);
  range(config.repetitionConfig!.consecutiveThreshold!, 1, 100000);
  range(config.repetitionConfig!.globalThreshold!, 1, 100000);
  range(config.imageSlicerConfig.aspectRatioThreshold, 1, 1000, false);
  range(config.imageSlicerConfig.blankThreshold, 0, 1, false);
  range(config.imageSlicerConfig.minBlankHeight, 1, 100000);
  range(config.imageSlicerConfig.minCutHeight, 1, 100000);
  range(config.imageSlicerConfig.cutLineOffset, 0, 1, false);
  for (const item of [config.image, config.document]) {
    if (
      !["default", "tesseract", "native", "cloud", "plugin"].includes(
        item.ocrEngineType!
      )
    )
      invalid();
    range(item.ocrBatchSize!, 1, 100);
  }
  if (
    !["vlm", "ocr"].includes(config.image.mode) ||
    !["llm", "ocr"].includes(config.document.mode)
  )
    invalid();
  range(config.audio.maxDirectSizeMB, 1, 10240, false);
  range(config.video.maxDirectSizeMB, 1, 10240, false);
  range(config.video.maxFps, 1, 240, false);
  range(config.video.maxResolution, 1, 16384);
  return config;
}
export interface TranscriptionSettingsSnapshot {
  config: TranscriptionConfig;
  revision: string;
}
export interface TranscriptionSettingsSave {
  operationId: string;
  expectedRevision: string;
  config: TranscriptionConfig;
}

/** Replace every known field, including removed optional values, retaining future fields. */
export function mergeTranscriptionSettings(
  prior: Record<string, unknown>,
  config: TranscriptionConfig
): Record<string, unknown> {
  function merge(
    defaults: Record<string, unknown>,
    old: Record<string, unknown>,
    next: Record<string, unknown>,
    prefix = ""
  ): Record<string, unknown> {
    const optional = optionalFields(prefix);
    const future = Object.entries(old).filter(
      ([key]) =>
        !Object.prototype.hasOwnProperty.call(defaults, key) &&
        !Object.prototype.hasOwnProperty.call(optional, key)
    );
    return Object.fromEntries([
      ...future,
      ...Object.entries(next).map(([key, value]): [string, unknown] => {
        const fallback = defaults[key];
        return [
          key,
          object(fallback) && object(value)
            ? merge(
                fallback,
                object(old[key]) ? old[key] : {},
                value,
                prefix ? prefix + "." + key : key
              )
            : value,
        ];
      }),
    ]);
  }
  return merge(
    createDefaultTranscriptionConfig() as unknown as Record<string, unknown>,
    prior,
    config as unknown as Record<string, unknown>
  );
}
