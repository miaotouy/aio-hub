// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { getDeepSeekStableBaseUrl } from "@aiohub/llm-core";

export const DEEPSEEK_SEARCH_MAX_CHARS = 10_000;

export interface DeepSeekSearchOptions {
  query: string;
  count?: number;
  originalQuestion?: string;
  localization?: string;
  needContent?: boolean;
  timeout?: number;
  signal?: AbortSignal;
}

export interface WebSearchItem {
  title: string;
  url: string;
  snippet: string;
  summary: string;
  content: string;
  siteName: string | null;
  siteIcon: string | null;
  date: string | null;
  rerankScore: number | null;
  authority: number;
}

export class DeepSeekToolsError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status?: number,
    public readonly retryable = false
  ) {
    super(message);
    this.name = "DeepSeekToolsError";
  }
}

function validHttpUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new DeepSeekToolsError(
      "INVALID_URL",
      "请填写有效的 HTTP 或 HTTPS 地址"
    );
  }
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password
  ) {
    throw new DeepSeekToolsError(
      "INVALID_URL",
      "请填写有效的 HTTP 或 HTTPS 地址"
    );
  }
  return url;
}

export function deepSeekSearchText(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim() || value.includes("\0")) {
    throw new DeepSeekToolsError("INVALID_QUERY", `请填写有效的${label}`);
  }
  const length = [...value].length;
  if (length > DEEPSEEK_SEARCH_MAX_CHARS) {
    throw new DeepSeekToolsError(
      "INVALID_QUERY",
      `${label}共 ${length} 个字符，请缩短至 ${DEEPSEEK_SEARCH_MAX_CHARS} 个字符以内`
    );
  }
  return value;
}

export function buildDeepSeekToolUrl(
  baseUrl: string,
  operation: "search" | "fetch"
): string {
  const base = validHttpUrl(getDeepSeekStableBaseUrl(baseUrl));
  if (base.search || base.hash)
    throw new DeepSeekToolsError(
      "INVALID_URL",
      "DeepSeek 渠道基础地址应使用 API 服务地址"
    );
  const path = base.pathname.replace(/\/+$/, "");
  base.pathname = `${path}${path.endsWith("/v1") ? "" : "/v1"}/tools/${operation}`;
  return base.href;
}

export type DeepSeekToolRequest = (
  operation: "search" | "fetch",
  body: Record<string, unknown>,
  options: { timeout?: number; signal?: AbortSignal }
) => Promise<Record<string, unknown>>;

export function deepSeekToolHttpError(
  operation: "search" | "fetch",
  status: number
) {
  const messages: Record<number, string> = {
    400: "请求参数无效，请检查搜索词或网页地址",
    401: "DeepSeek 鉴权失败，请检查所选渠道的 API Key",
    402: "DeepSeek 账号余额不足，请充值后重试",
    403: "目标网页被 DeepSeek 安全策略拒绝",
    404:
      operation === "fetch"
        ? "抓取接口或目标网页未找到，请确认渠道支持 /v1/tools/fetch，并检查网页地址"
        : "渠道未找到搜索接口 /v1/tools/search（HTTP 404），请在配置渠道中检查 API 地址，并确认服务支持网页搜索",
    408: "DeepSeek 请求超时，请稍后重试",
    413: "请求内容过大，请缩短搜索词或目标地址",
    429: "DeepSeek 请求过于频繁，请稍后重试",
    504: "DeepSeek 下游服务超时，请稍后重试",
  };
  const retryable = status === 408 || status === 429 || status >= 500;
  return new DeepSeekToolsError(
    `HTTP_${status}`,
    messages[status] ??
      `DeepSeek 服务请求失败（HTTP ${status}）${retryable ? "，请稍后重试" : "，请检查渠道与请求参数"}`,
    status,
    retryable
  );
}

export async function searchDeepSeekTool(
  request: DeepSeekToolRequest,
  options: DeepSeekSearchOptions
): Promise<{ results: WebSearchItem[] }> {
  deepSeekSearchText(options.query, "搜索词");
  if (options.originalQuestion !== undefined)
    deepSeekSearchText(options.originalQuestion, "原始问题");
  const count = options.count ?? 10;
  if (!Number.isInteger(count) || count < 1 || count > 50)
    throw new DeepSeekToolsError(
      "INVALID_COUNT",
      "搜索结果数量应为 1～50 的整数"
    );
  const data = await request(
    "search",
    {
      query: options.query,
      count,
      need_content: options.needContent ?? false,
      ...(options.originalQuestion === undefined
        ? {}
        : { ori_question: options.originalQuestion }),
      ...(options.localization === undefined
        ? {}
        : { localization: options.localization }),
    },
    options
  );
  if (!Array.isArray(data.results))
    throw new DeepSeekToolsError(
      "INVALID_RESPONSE",
      "DeepSeek 搜索响应缺少结果列表"
    );
  const results = data.results.map((raw: unknown): WebSearchItem => {
    if (!raw || typeof raw !== "object")
      throw new DeepSeekToolsError(
        "INVALID_RESPONSE",
        "DeepSeek 搜索结果格式异常"
      );
    const item = raw as Record<string, unknown>;
    if (typeof item.url !== "string" || typeof item.title !== "string")
      throw new DeepSeekToolsError(
        "INVALID_RESPONSE",
        "DeepSeek 搜索结果缺少标题或来源地址"
      );
    let url: string;
    try {
      url = validHttpUrl(item.url).href;
    } catch {
      throw new DeepSeekToolsError(
        "INVALID_RESPONSE",
        "DeepSeek 搜索结果包含无效来源地址"
      );
    }
    const text = (value: unknown) => (typeof value === "string" ? value : "");
    return {
      title: item.title,
      url,
      snippet: text(item.snippet),
      summary: text(item.summary),
      content: text(item.content),
      siteName: typeof item.site_name === "string" ? item.site_name : null,
      siteIcon:
        typeof item.site_icon === "string" &&
        /^https?:\/\//i.test(item.site_icon)
          ? item.site_icon
          : null,
      date:
        typeof item.date === "string" && Number.isFinite(Date.parse(item.date))
          ? item.date
          : null,
      rerankScore:
        typeof item.rerank_score === "number" &&
        Number.isFinite(item.rerank_score)
          ? item.rerank_score
          : null,
      authority:
        Number.isInteger(item.authority) &&
        Number(item.authority) >= -1 &&
        Number(item.authority) <= 4
          ? Number(item.authority)
          : -1,
    };
  });
  return { results };
}

export async function fetchDeepSeekTool(
  request: DeepSeekToolRequest,
  options: { url: string; timeout?: number; signal?: AbortSignal }
): Promise<{ title: string; content: string }> {
  const url = validHttpUrl(options.url).href;
  if ([...url].length > 8192)
    throw new DeepSeekToolsError(
      "INVALID_URL",
      "网页地址长度应在 8192 字符以内"
    );
  const data = await request("fetch", { url }, options);
  if (typeof data.content !== "string" || !data.content.trim())
    throw new DeepSeekToolsError(
      "EMPTY_CONTENT",
      "DeepSeek 未返回可用的网页正文，请尝试其他引擎"
    );
  return {
    title: typeof data.title === "string" ? data.title : "",
    content: data.content,
  };
}
