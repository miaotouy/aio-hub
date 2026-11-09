// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type {
  FetchResult,
  JinaFetchOptions,
  RawFetchPayload,
  WebDistilleryConfig,
} from "./types";
import { DistilleryError } from "./errors";
import { stripMarkdownLinks, extractTitleFromMarkdown } from "./markdown";

export function cloudPageUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new DistilleryError("INVALID_URL", "请输入有效的网页地址");
  }
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.href.length > 8192
  )
    throw new DistilleryError(
      "INVALID_URL",
      "请使用有效的 HTTP 或 HTTPS 网页地址"
    );
  return url.href;
}
export function jinaRequest(
  options: JinaFetchOptions,
  config: WebDistilleryConfig
) {
  const url = cloudPageUrl(options.url);
  const timeout = options.timeout ?? config.network.timeout;
  if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 120000)
    throw new DistilleryError(
      "INVALID_TIMEOUT",
      "网页请求超时应在 1～120000 毫秒以内"
    );
  const format = options.format ?? config.defaultFormat;
  if (!["markdown", "text", "html", "json"].includes(format))
    throw new DistilleryError(
      "UNSUPPORTED_FORMAT",
      "Jina Reader 暂不支持所选输出格式"
    );
  const headers: Record<string, string> = {
    Accept: "text/plain, */*",
    "X-Respond-With": format,
    "X-Return-Format": format,
    "X-Timeout": String(Math.round(timeout / 1000)),
  };
  const apiKey = options.apiKey || config.jina.apiKey;
  if (apiKey) headers.Authorization = `Bearer ${apiKey.trim()}`;
  const engine = options.engine ?? config.jina.engine;
  if (!["default", "readerlm-v2"].includes(engine))
    throw new DistilleryError(
      "INVALID_ENGINE",
      "请选择可用的 Jina Reader 引擎"
    );
  if (engine !== "default") headers["X-Engine"] = engine;
  if (options.withGeneratedAlt ?? config.jina.withGeneratedAlt)
    headers["X-With-Generated-Alt"] = "true";
  for (const [name, value] of [
    ["X-Target-Selector", options.targetSelector || config.jina.targetSelector],
    [
      "X-Wait-For-Selector",
      options.waitForSelector || config.jina.waitForSelector,
    ],
    ["X-Remove-Selector", options.removeSelector || config.jina.removeSelector],
  ])
    if (value) headers[name!] = value;
  return { url: `https://r.jina.ai/${url}`, timeout, headers };
}
export function createJinaPage(
  options: JinaFetchOptions,
  config: WebDistilleryConfig,
  payload: RawFetchPayload,
  fetchedAt = new Date().toISOString()
): FetchResult {
  if (payload.statusCode >= 400)
    throw new DistilleryError(
      "HTTP_ERROR",
      `Jina Reader 响应异常: HTTP ${payload.statusCode}`,
      payload.statusCode,
      payload.statusCode === 429 || payload.statusCode >= 500
    );
  if (!payload.html.trim())
    throw new DistilleryError("EMPTY_CONTENT", "Jina Reader 未返回正文");
  const content =
    (options.cleanMode ?? config.defaultCleanMode)
      ? stripMarkdownLinks(payload.html)
      : payload.html;
  return {
    url: options.url,
    title: extractTitleFromMarkdown(content) || options.url,
    content,
    contentLength: content.length,
    format: options.format ?? config.defaultFormat,
    quality: null,
    mode: "jina",
    fetchedAt,
  };
}
export function createDeepSeekPage(
  page: { url: string; title: string; content: string },
  cleanMode = false,
  fetchedAt = new Date().toISOString()
): FetchResult {
  const content = cleanMode ? stripMarkdownLinks(page.content) : page.content;
  return {
    url: page.url,
    title: page.title || page.url,
    content,
    contentLength: content.length,
    format: "markdown",
    quality: null,
    mode: "deepseek",
    fetchedAt,
  };
}
