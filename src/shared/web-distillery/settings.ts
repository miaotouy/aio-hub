// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { WebDistilleryConfig } from "./types";
import { getFetchEngine } from "./catalog";
export const createDefaultWebDistilleryConfig = (): WebDistilleryConfig => ({
  lastUrl: "",
  defaultMode: "fast",
  defaultFormat: "markdown",
  defaultCleanMode: false,
  jina: {
    apiKey: "",
    engine: "default",
    withGeneratedAlt: false,
    targetSelector: "",
    waitForSelector: "",
    removeSelector: "",
  },
  deepseek: { profileId: "" },
  network: { timeout: 15000, maxAutoScrolls: 3, scrollDelay: 800 },
  extractionRules: { include: [], exclude: [] },
});
const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
/** Project known fields; persistence retains future fields in their original document. */
export function normalizeDistillerySettings(
  raw: unknown,
  full = false
): WebDistilleryConfig {
  const invalid = (): never => {
    throw new Error("网页偏好设置格式无效，请检查后重试");
  };
  if (!object(raw)) invalid();
  function fields(
    defaults: Record<string, unknown>,
    input: unknown
  ): Record<string, unknown> {
    if (!object(input)) return invalid();
    if (
      full &&
      (Object.keys(input).some((k) => !(k in defaults)) ||
        Object.keys(defaults).some((k) => input[k] === undefined))
    )
      invalid();
    const result: Record<string, unknown> = {};
    for (const [key, fallback] of Object.entries(defaults)) {
      const v = input[key] === undefined ? fallback : input[key];
      if (typeof fallback === "string") {
        if (typeof v !== "string" || v.length > 32768) invalid();
        result[key] = v;
      } else if (typeof fallback === "boolean") {
        if (typeof v !== "boolean") invalid();
        result[key] = v;
      } else if (typeof fallback === "number") {
        if (!Number.isSafeInteger(v)) invalid();
        result[key] = v;
      } else if (Array.isArray(fallback)) {
        if (
          !Array.isArray(v) ||
          v.length > 1000 ||
          v.some((item) => typeof item !== "string" || item.length > 2048)
        )
          invalid();
        result[key] = structuredClone(v);
      } else result[key] = fields(fallback as Record<string, unknown>, v);
    }
    return result;
  }
  const value = fields(
    createDefaultWebDistilleryConfig() as unknown as Record<string, unknown>,
    raw
  ) as unknown as WebDistilleryConfig;
  if (
    !getFetchEngine(value.defaultMode) ||
    !["markdown", "text", "html", "json"].includes(value.defaultFormat) ||
    !["default", "readerlm-v2"].includes(value.jina.engine) ||
    value.lastUrl.length > 8192 ||
    value.deepseek.profileId.length > 512 ||
    value.network.timeout < 1 ||
    value.network.timeout > 120000 ||
    value.network.maxAutoScrolls < 0 ||
    value.network.maxAutoScrolls > 100 ||
    value.network.scrollDelay < 0 ||
    value.network.scrollDelay > 10000
  )
    invalid();
  return value;
}
export interface DistillerySettingsSnapshot {
  config: WebDistilleryConfig;
  revision: string;
}
export interface DistillerySettingsSave {
  operationId: string;
  expectedRevision: string;
  config: WebDistilleryConfig;
}
export const DISTILLERY_SETTINGS_METHODS = [
  "distillerySettings.read",
  "distillerySettings.save",
] as const;
export interface DistillerySettingsRpc {
  "distillerySettings.read": {
    params: null;
    result: DistillerySettingsSnapshot;
  };
  "distillerySettings.save": {
    params: DistillerySettingsSave;
    result: { revision: string };
  };
}
