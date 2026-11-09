// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { FetchFormat } from "./types";
import type { FetchEngineId } from "./catalog";
import { getFetchEngine } from "./catalog";
import { cloudPageUrl } from "./cloud";
import {
  htmlExtractionRequest,
  HTML_EXTRACTION_INPUT_BYTES,
} from "./extraction";
import { DistilleryError } from "./errors";
export interface DistilleryFetchOptions {
  url: string;
  engine?: FetchEngineId;
  format?: FetchFormat;
  cleanMode?: boolean;
  timeout?: number;
  allowBrowserFallback?: boolean;
  headers?: Record<string, string>;
  cookieProfile?: string;
  extractSelectors?: string[];
  excludeSelectors?: string[];
  waitFor?: string;
  waitTimeout?: number;
  jinaEngine?: "default" | "readerlm-v2";
  withGeneratedAlt?: boolean;
  targetSelector?: string;
  waitForSelector?: string;
  removeSelector?: string;
}
export function distilleryObject(
  value: unknown,
  fields: string[]
): Record<string, unknown> {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value)) ||
    Object.keys(value).some((k) => !fields.includes(k))
  )
    throw new DistilleryError(
      "INVALID_ARGUMENTS",
      "网页任务参数无效，请检查输入后重试"
    );
  return value as Record<string, unknown>;
}
export function distilleryText(value: unknown, max = 8192): string {
  if (typeof value !== "string" || value.length > max || value.includes("\0"))
    throw new DistilleryError(
      "INVALID_ARGUMENTS",
      "网页任务文本过长或格式无效"
    );
  return value;
}
export function distilleryFetchOptions(value: unknown): DistilleryFetchOptions {
  const v = distilleryObject(value, [
    "url",
    "engine",
    "format",
    "cleanMode",
    "timeout",
    "allowBrowserFallback",
    "headers",
    "cookieProfile",
    "extractSelectors",
    "excludeSelectors",
    "waitFor",
    "waitTimeout",
    "jinaEngine",
    "withGeneratedAlt",
    "targetSelector",
    "waitForSelector",
    "removeSelector",
  ]);
  const url = cloudPageUrl(distilleryText(v.url));
  const extraction = htmlExtractionRequest({
    html: "",
    url,
    format: v.format,
    cleanMode: v.cleanMode,
    extractSelectors: v.extractSelectors,
    excludeSelectors: v.excludeSelectors,
  });
  const result: DistilleryFetchOptions = { url };
  for (const key of [
    "format",
    "cleanMode",
    "extractSelectors",
    "excludeSelectors",
  ] as const)
    if (extraction[key] !== undefined)
      Object.assign(result, { [key]: extraction[key] });
  if (v.engine !== undefined) {
    if (typeof v.engine !== "string" || !getFetchEngine(v.engine))
      throw new DistilleryError("INVALID_ENGINE", "请选择可用的提取引擎");
    result.engine = v.engine as FetchEngineId;
  }
  for (const key of ["allowBrowserFallback", "withGeneratedAlt"] as const) {
    if (v[key] !== undefined) {
      if (typeof v[key] !== "boolean")
        throw new DistilleryError("INVALID_ARGUMENTS", "网页任务开关参数无效");
      result[key] = v[key];
    }
  }
  for (const [key, min, max] of [
    ["timeout", 1, 120000],
    ["waitTimeout", 0, 60000],
  ] as const) {
    const n = v[key];
    if (n !== undefined) {
      if (
        typeof n !== "number" ||
        !Number.isSafeInteger(n) ||
        n < min ||
        n > max
      )
        throw new DistilleryError(
          "INVALID_TIMEOUT",
          "网页任务超时参数无效，请调整后重试"
        );
      result[key] = n;
    }
  }
  for (const key of [
    "cookieProfile",
    "waitFor",
    "targetSelector",
    "waitForSelector",
    "removeSelector",
  ] as const)
    if (v[key] !== undefined)
      result[key] = distilleryText(
        v[key],
        key === "cookieProfile" ? 128 : 2048
      );
  if (v.jinaEngine !== undefined) {
    if (v.jinaEngine !== "default" && v.jinaEngine !== "readerlm-v2")
      throw new DistilleryError(
        "INVALID_ENGINE",
        "请选择可用的 Jina Reader 引擎"
      );
    result.jinaEngine = v.jinaEngine;
  }
  if (v.headers !== undefined) {
    const headers = distilleryObject(
      v.headers,
      v.headers && typeof v.headers === "object" ? Object.keys(v.headers) : []
    );
    if (Object.keys(headers).length > 64)
      throw new DistilleryError(
        "INVALID_ARGUMENTS",
        "网页请求头过多，请精简后重试"
      );
    result.headers = Object.fromEntries(
      Object.entries(headers).map(([key, value]) => [
        distilleryText(key, 128),
        distilleryText(value, 8192),
      ])
    );
  }
  return result;
}
export function distilleryLocalContent(value: unknown) {
  const v = distilleryObject(value, [
    "content",
    "fileName",
    "format",
    "cleanMode",
  ]);
  const fileName = distilleryText(v.fileName, 512);
  if (!fileName.trim())
    throw new DistilleryError("INVALID_ARGUMENTS", "请输入内容文件名");
  const request = htmlExtractionRequest({
    html: distilleryText(v.content, HTML_EXTRACTION_INPUT_BYTES),
    url: `file:///${encodeURIComponent(fileName)}`,
    format: v.format,
    cleanMode: v.cleanMode,
  });
  return { request, fileName };
}
