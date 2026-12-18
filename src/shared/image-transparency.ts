// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import type { MediaGenParamRules } from "../types/model-metadata";

/** Older model snapshots only declare the wire-level background choices. */
export function imageTransparency(rules?: MediaGenParamRules) {
  const format = rules?.outputFormat;
  if (
    format?.supported &&
    format.options?.length &&
    !format.options.some((o) => o.value === "png" || o.value === "webp")
  )
    return "unsupported";
  if (rules?.transparency) return rules.transparency;
  const bg = rules?.background;
  return bg?.supported && bg.options?.some((o) => o.value === "transparent")
    ? "parameter"
    : "unknown";
}

/** Keep the parameter UI, agent catalog and request sanitizer on the same choices. */
export function imageBackgroundRule(
  rules?: MediaGenParamRules
): MediaGenParamRules["background"] {
  const bg = rules?.background;
  const mode = imageTransparency(rules);
  if (mode === "unknown") return bg;
  if (mode === "native") return { supported: false };
  const options = bg?.supported ? (bg.options ?? []) : [];
  if (mode === "parameter") {
    if (options.some((o) => o.value === "transparent")) return bg;
    return {
      supported: true,
      options: [
        ...(options.length ? options : [{ label: "不透明", value: "opaque" }]),
        { label: "透明", value: "transparent" },
      ],
    };
  }
  const remaining = options.filter((o) => o.value !== "transparent");
  return remaining.length
    ? { supported: true, options: remaining }
    : { supported: false };
}

/** Normalize a request copy only. A JPEG background cannot carry alpha. */
export function applyAlphaFormat(
  params: Record<string, unknown>,
  rules: MediaGenParamRules
) {
  const format = rules.outputFormat;
  if (!format?.supported) return;
  const choices = format.options?.map((o) => o.value);
  const current = params.outputFormat ?? params.output_format ?? format.default;
  const prefer = current === "webp" ? ["webp", "png"] : ["png", "webp"];
  const next = prefer.find(
    (value) => !choices?.length || choices.includes(value)
  );
  if (!next) return;
  params.outputFormat = next;
  if ("output_format" in params) params.output_format = next;
  if (next === "png") {
    delete params.outputCompression;
    delete params.output_compression;
  }
}
